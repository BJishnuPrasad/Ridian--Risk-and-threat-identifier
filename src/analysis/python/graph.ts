import type { Dependency, EdgeKind } from '../../shared/types';
import type { CallFact, FunctionFact, ModuleFacts } from './parser';

/** A call whose target was worked out, plus how sure we are. */
export interface ResolvedCall {
  fromFile: string;
  /** Null for calls made at module level. */
  fromFunction: string | null;
  toFile: string;
  /** Function or class qualname in `toFile`. */
  toSymbol: string;
  call: CallFact;
  kind: Exclude<EdgeKind, 'import'>;
}

export interface CodeGraph {
  modules: Map<string, ModuleFacts>;
  calls: ResolvedCall[];
  edges: Dependency[];
}

type Binding =
  | { type: 'module'; file: string }
  | { type: 'symbol'; file: string; symbol: string };

const SOURCE_ROOTS = ['', 'src/', 'app/', 'lib/', 'python/'];

/** Method names too common to say anything about which class is meant. */
const COMMON_METHODS = new Set([
  'get', 'set', 'add', 'update', 'delete', 'remove', 'save', 'create', 'close', 'open', 'read', 'write',
  'run', 'start', 'stop', 'commit', 'rollback', 'append', 'pop', 'items', 'keys', 'values', 'format',
  'join', 'split', 'strip', 'execute', 'query', 'filter', 'all', 'first', 'send', 'log', 'info', 'error',
  'debug', 'warning', 'copy', 'clear', 'insert', 'find', 'count', 'index', 'sort', 'load', 'dump', 'validate',
]);

export function isPython(path: string): boolean {
  return path.endsWith('.py');
}

export function isTestFile(path: string): boolean {
  const name = path.split('/').pop() ?? '';
  return isPython(path) && (/^test_.*\.py$/.test(name) || /_test\.py$/.test(name) || name === 'conftest.py');
}

/** Finds the file a dotted module name refers to, or null when it lives outside the repository. */
export function resolveModule(
  files: ReadonlySet<string>,
  fromFile: string,
  module: string,
  level: number,
): string | null {
  const path = module.replace(/\./g, '/');
  const candidates = (base: string) =>
    path ? [`${base}${path}.py`, `${base}${path}/__init__.py`] : [`${base}__init__.py`];
  const here = fromFile.includes('/') ? fromFile.slice(0, fromFile.lastIndexOf('/') + 1) : '';

  if (level > 0) {
    const segments = here.split('/').filter(Boolean);
    if (level - 1 > segments.length) return null;
    const base = segments.slice(0, segments.length - (level - 1)).map((part) => `${part}/`).join('');
    return candidates(base).find((candidate) => files.has(candidate)) ?? null;
  }
  // Scripts resolve siblings first, then packages resolve from a source root.
  for (const base of [here, ...SOURCE_ROOTS]) {
    const match = candidates(base).find((candidate) => files.has(candidate));
    if (match) return match;
  }
  return null;
}

export function buildGraph(modules: Map<string, ModuleFacts>): CodeGraph {
  const files = new Set(modules.keys());
  const calls: ResolvedCall[] = [];
  const edges = new Map<string, Dependency>();

  const symbols = new Map<string, Set<string>>();
  /** Bare method name to every place that defines it, for low-confidence matches. */
  const methods = new Map<string, { file: string; symbol: string }[]>();
  for (const [file, facts] of modules) {
    symbols.set(
      file,
      new Set([...facts.functions.map((fn) => fn.qualname), ...facts.classes.map((cls) => cls.name)]),
    );
    if (isTestFile(file)) continue;
    for (const fn of facts.functions) {
      if (!fn.className) continue;
      const list = methods.get(fn.name) ?? [];
      list.push({ file, symbol: fn.qualname });
      methods.set(fn.name, list);
    }
  }

  const addEdge = (from: string, to: string, kind: EdgeKind, detail: string, line: number) => {
    if (from === to) return;
    const id = `${from}->${to}:${kind}`;
    const existing = edges.get(id);
    if (existing) {
      const parts = existing.detail.split(', ');
      if (!parts.includes(detail) && parts.length < 6) existing.detail = [...parts, detail].join(', ');
      return;
    }
    edges.set(id, {
      id,
      sourceComponent: from,
      targetComponent: to,
      relationshipType: kind,
      confidence: kind === 'import' ? 1 : kind === 'call' ? 0.95 : 0.5,
      detail,
      line,
    });
  };

  const bindingsOf = new Map<string, Map<string, Binding>>();
  const starsOf = new Map<string, string[]>();
  for (const [file, facts] of modules) {
    const bindings = new Map<string, Binding>();
    const stars: string[] = [];
    for (const item of facts.imports) {
      if (item.name === null) {
        const target = resolveModule(files, file, item.module, item.level);
        if (!target) continue;
        // `import a.b` binds the name a, but calls are written a.b.f(), so the full path is the key.
        bindings.set(item.alias ?? item.module, { type: 'module', file: target });
        addEdge(file, target, 'import', item.module, item.line);
        continue;
      }
      const parent = resolveModule(files, file, item.module, item.level);
      if (item.name === '*') {
        if (parent) {
          stars.push(parent);
          addEdge(file, parent, 'import', '*', item.line);
        }
        continue;
      }
      const local = item.alias ?? item.name;
      if (parent && symbols.get(parent)?.has(item.name)) {
        bindings.set(local, { type: 'symbol', file: parent, symbol: item.name });
        addEdge(file, parent, 'import', item.name, item.line);
        continue;
      }
      const asModule = item.module ? `${item.module}.${item.name}` : item.name;
      const submodule = resolveModule(files, file, asModule, item.level);
      if (submodule) {
        bindings.set(local, { type: 'module', file: submodule });
        addEdge(file, submodule, 'import', item.name, item.line);
      } else if (parent) {
        // A constant, or a name that no longer exists. Kept so removed symbols can be spotted.
        bindings.set(local, { type: 'symbol', file: parent, symbol: item.name });
        addEdge(file, parent, 'import', item.name, item.line);
      }
    }
    bindingsOf.set(file, bindings);
    starsOf.set(file, stars);
  }

  /** Follows re-exports such as a package __init__ that imports from a submodule. */
  const follow = (file: string, symbol: string, depth = 0): { file: string; symbol: string } => {
    if (depth > 5 || symbols.get(file)?.has(symbol)) return { file, symbol };
    const [head, ...rest] = symbol.split('.');
    const binding = bindingsOf.get(file)?.get(head!);
    if (!binding) return { file, symbol };
    if (binding.type === 'symbol') return follow(binding.file, [binding.symbol, ...rest].join('.'), depth + 1);
    return rest.length ? follow(binding.file, rest.join('.'), depth + 1) : { file, symbol };
  };

  const resolveCall = (
    file: string,
    facts: ModuleFacts,
    fn: FunctionFact | null,
    call: CallFact,
  ): { file: string; symbol: string; kind: ResolvedCall['kind'] } | null => {
    const parts = call.callee.split('.');
    const own = symbols.get(file)!;
    const bindings = bindingsOf.get(file)!;

    if ((parts[0] === 'self' || parts[0] === 'cls' || parts[0] === 'super') && parts.length === 2) {
      let className = fn?.className ?? null;
      if (!className && fn) {
        const owner = facts.classes.find((cls) => fn.qualname.startsWith(`${cls.name}.`));
        className = owner?.name ?? null;
      }
      const seen = new Set<string>();
      let at: { file: string; symbol: string } | null = className ? { file, symbol: className } : null;
      let first = true;
      while (at && !seen.has(`${at.file}:${at.symbol}`)) {
        seen.add(`${at.file}:${at.symbol}`);
        const method = `${at.symbol}.${parts[1]}`;
        if (!(first && parts[0] === 'super') && symbols.get(at.file)?.has(method)) {
          return { file: at.file, symbol: method, kind: 'call' };
        }
        first = false;
        const cls: { bases: string[] } | undefined = modules.get(at.file)?.classes.find((c) => c.name === at!.symbol);
        const base: string | undefined = cls?.bases[0];
        at = base ? follow(at.file, base) : null;
        if (at && !symbols.get(at.file)?.has(at.symbol)) at = null;
      }
    }

    // Longest imported prefix wins: `pkg.mod.fn` before `pkg`.
    for (let size = parts.length; size > 0; size--) {
      const binding = bindings.get(parts.slice(0, size).join('.'));
      if (!binding) continue;
      const rest = parts.slice(size);
      if (binding.type === 'symbol') {
        const target = follow(binding.file, [binding.symbol, ...rest].join('.'));
        return { ...target, kind: 'call' };
      }
      if (rest.length) return { ...follow(binding.file, rest.join('.')), kind: 'call' };
      return null;
    }

    if (own.has(call.callee)) return { file, symbol: call.callee, kind: 'call' };
    if (fn && parts.length === 1) {
      // Nested helpers are visible from their enclosing functions.
      const scope = fn.qualname.split('.');
      for (let size = scope.length; size > 0; size--) {
        const nested = [...scope.slice(0, size), call.callee].join('.');
        const target = facts.functions.find((candidate) => candidate.qualname === nested);
        if (target && !target.className) return { file, symbol: nested, kind: 'call' };
      }
    }
    if (parts.length === 1) {
      for (const star of starsOf.get(file) ?? []) {
        if (symbols.get(star)?.has(call.callee)) return { file: star, symbol: call.callee, kind: 'call' };
      }
      return null;
    }

    // A method on a receiver whose type is unknown. Only a unique, distinctive name is worth reporting.
    const method = parts[parts.length - 1]!;
    if (COMMON_METHODS.has(method) || method.length < 5) return null;
    const matches = methods.get(method) ?? [];
    return matches.length === 1 ? { ...matches[0]!, kind: 'inferred' } : null;
  };

  for (const [file, facts] of modules) {
    const record = (fn: FunctionFact | null, call: CallFact) => {
      const target = resolveCall(file, facts, fn, call);
      if (!target) return;
      calls.push({
        fromFile: file,
        fromFunction: fn?.qualname ?? null,
        toFile: target.file,
        toSymbol: target.symbol,
        call,
        kind: target.kind,
      });
      addEdge(file, target.file, target.kind, target.symbol, call.line);
    };
    for (const call of facts.moduleCalls) record(null, call);
    for (const fn of facts.functions) for (const call of fn.calls) record(fn, call);
  }

  return { modules, calls, edges: [...edges.values()] };
}

/** Functions that can be reached by following resolved calls out of the starting functions. */
export function reachableFrom(graph: CodeGraph, starts: { file: string; symbol: string }[], maxDepth: number) {
  const seen = new Map<string, { file: string; symbol: string }>();
  let frontier = starts;
  for (const start of starts) seen.set(`${start.file}:${start.symbol}`, start);
  for (let depth = 0; depth < maxDepth && frontier.length; depth++) {
    const next: typeof frontier = [];
    for (const at of frontier) {
      for (const call of graph.calls) {
        if (call.fromFile !== at.file || call.fromFunction !== at.symbol) continue;
        const key = `${call.toFile}:${call.toSymbol}`;
        if (seen.has(key)) continue;
        const target = { file: call.toFile, symbol: call.toSymbol };
        seen.set(key, target);
        next.push(target);
      }
    }
    frontier = next;
  }
  return seen;
}

/** Resolved calls into any of the given functions. */
export function callersOf(graph: CodeGraph, file: string, symbol: string): ResolvedCall[] {
  return graph.calls.filter((call) => call.toFile === file && call.toSymbol === symbol);
}
