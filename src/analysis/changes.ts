import type { ChangedSymbol, ReviewFinding } from '../shared/types';
import { type FileDiff, reverseApply } from './diff';
import { type CodeGraph, isPython, isTestFile, resolveModule } from './python/graph';
import { type FunctionFact, normalisedCode, parsePython } from './python/parser';

export type DraftFinding = Omit<ReviewFinding, 'id' | 'analysisReportId'>;

export interface ChangeSet {
  symbols: ChangedSymbol[];
  /** Function facts as they were before the PR, keyed by `file:qualname`. */
  before: Map<string, FunctionFact>;
  /** Files whose earlier version could not be rebuilt from the diff. */
  withoutBase: string[];
}

const slice = (source: string, fn: { startLine: number; endLine: number }) => {
  const lines = source.split('\n').slice(fn.startLine - 1, fn.endLine);
  const indent = /^\s*/.exec(lines[0] ?? '')![0].length;
  return lines.map((line) => line.slice(Math.min(indent, /^\s*/.exec(line)![0].length))).join('\n');
};

/** Works out which functions and classes really changed, ignoring comments and reformatting. */
export function findChangedSymbols(diffs: FileDiff[], contents: Map<string, string>): ChangeSet {
  const symbols: ChangedSymbol[] = [];
  const before = new Map<string, FunctionFact>();
  const withoutBase: string[] = [];

  for (const diff of diffs) {
    if (!isPython(diff.path) || diff.binary) continue;
    const head = diff.status === 'removed' ? '' : contents.get(diff.path);
    if (head === undefined) continue;
    const headFacts = parsePython(head);
    const base = reverseApply(diff.status === 'removed' ? null : head, diff);
    const baseFacts = base === null ? null : parsePython(base);
    if (base === null) withoutBase.push(diff.path);

    const baseFns = new Map(baseFacts?.functions.map((fn) => [fn.qualname, fn]));
    for (const [name, fn] of baseFns) before.set(`${diff.path}:${name}`, fn);

    const touched = new Set(
      diff.hunks.flatMap((hunk) => {
        const out: number[] = [];
        let next = hunk.newStart;
        for (const line of hunk.lines) {
          if (line.type === 'add') out.push(line.newLine!);
          if (line.type === 'del') out.push(next);
          if (line.newLine !== null) next = line.newLine + 1;
        }
        return out;
      }),
    );

    for (const fn of headFacts.functions) {
      const old = baseFns.get(fn.qualname);
      let change: ChangedSymbol['change'] | null = null;
      if (baseFacts) {
        if (!old) change = 'added';
        else if (normalisedCode(slice(head, fn)) !== normalisedCode(slice(base!, old))) change = 'modified';
      } else {
        for (const line of touched) if (line >= fn.startLine && line <= fn.endLine) change = 'modified';
      }
      if (!change) continue;
      symbols.push({
        file: diff.path,
        name: fn.qualname,
        kind: 'function',
        change,
        startLine: fn.startLine,
        endLine: fn.endLine,
        complexity: fn.complexity,
        previousComplexity: old?.complexity ?? null,
      });
    }

    const headFns = new Set(headFacts.functions.map((fn) => fn.qualname));
    for (const [name, fn] of baseFns) {
      if (headFns.has(name)) continue;
      symbols.push({
        file: diff.path,
        name,
        kind: 'function',
        change: 'removed',
        startLine: fn.startLine,
        endLine: fn.endLine,
        complexity: 0,
        previousComplexity: fn.complexity,
      });
    }

    if (baseFacts) {
      const baseClasses = new Map(baseFacts.classes.map((cls) => [cls.name, cls]));
      const headClasses = new Set(headFacts.classes.map((cls) => cls.name));
      for (const cls of headFacts.classes) {
        const old = baseClasses.get(cls.name);
        const change = !old
          ? 'added'
          : normalisedCode(slice(head, cls)) !== normalisedCode(slice(base!, old))
            ? 'modified'
            : null;
        if (change) {
          symbols.push({
            file: diff.path, name: cls.name, kind: 'class', change,
            startLine: cls.startLine, endLine: cls.endLine, complexity: 0, previousComplexity: null,
          });
        }
      }
      for (const [name, cls] of baseClasses) {
        if (!headClasses.has(name)) {
          symbols.push({
            file: diff.path, name, kind: 'class', change: 'removed',
            startLine: cls.startLine, endLine: cls.endLine, complexity: 0, previousComplexity: null,
          });
        }
      }
    }
  }
  return { symbols, before, withoutBase };
}

/**
 * Finds call sites that this PR breaks: calls to functions that are gone, and calls that no longer
 * match a changed signature. These are read straight from the code, so they are reported as defects.
 */
export function findBrokenCallers(
  graph: CodeGraph,
  changes: ChangeSet,
  contents: Map<string, string>,
): DraftFinding[] {
  const findings: DraftFinding[] = [];
  const lineOf = (file: string, line: number) => (contents.get(file) ?? '').split('\n')[line - 1]?.trim() ?? '';

  for (const symbol of changes.symbols) {
    if (symbol.change === 'removed') {
      const uses = graph.calls.filter(
        (call) => call.kind === 'call' && call.toFile === symbol.file && call.toSymbol === symbol.name,
      );
      const imports = [...graph.modules].flatMap(([file, facts]) => {
        if (uses.some((use) => use.fromFile === file)) return [];
        return facts.imports
          .filter((item) => item.name === symbol.name)
          .filter(() => graph.edges.some((edge) =>
            edge.relationshipType === 'import' && edge.sourceComponent === file &&
            edge.targetComponent === symbol.file && edge.detail.split(', ').includes(symbol.name)))
          .map((item) => ({ file, line: item.line }));
      });
      const places = [
        ...uses.map((use) => ({ file: use.fromFile, line: use.call.line })),
        ...imports,
      ];
      if (!places.length) continue;
      const first = places.find((place) => !isTestFile(place.file)) ?? places[0]!;
      findings.push({
        category: 'dependency',
        kind: 'defect',
        source: 'static',
        severity: isTestFile(first.file) ? 'medium' : 'critical',
        title: `${symbol.name} was removed but is still used`,
        description: `This PR removes ${symbol.name} from ${symbol.file}. ${places.length} ${places.length === 1 ? 'place still refers' : 'places still refer'} to it and will fail when that code runs.`,
        filePath: first.file,
        lineNumber: first.line,
        recommendation: `Update the remaining callers, or keep ${symbol.name} until they have moved.`,
        confidence: 0.97,
        evidence: places.slice(0, 5).map((place) => ({
          file: place.file,
          line: place.line,
          snippet: lineOf(place.file, place.line),
        })),
      });
      continue;
    }
    if (symbol.kind !== 'function' || symbol.change !== 'modified') continue;
    const now = graph.modules.get(symbol.file)?.functions.find((fn) => fn.qualname === symbol.name);
    const old = changes.before.get(`${symbol.file}:${symbol.name}`);
    if (!now || !old) continue;
    // Decorators can change the signature callers see.
    if (now.decorators.some((name) => !['staticmethod', 'classmethod'].includes(name))) continue;
    if (now.required.join() === old.required.join() && now.positionalMax === old.positionalMax && now.params.join() === old.params.join()) continue;

    const broken = graph.calls
      .filter((call) => call.kind === 'call' && call.toFile === symbol.file && call.toSymbol === symbol.name)
      .filter(({ call, fromFile, fromFunction }) => {
        if (call.hasSplat) return false;
        // Calling Class.method(obj, ...) passes self by hand, which would skew the count.
        if (now.className && !/^(self|cls|super)\./.test(call.callee) && fromFunction !== null && fromFile) return false;
        const positional = now.params.slice(0, call.positional);
        const missing = now.required.some((name) => !positional.includes(name) && !call.keywords.includes(name));
        const tooMany = !now.hasVarArgs && call.positional > now.positionalMax;
        const unknown = !now.hasKwArgs && call.keywords.some((name) => !now.params.includes(name));
        return missing || tooMany || unknown;
      });
    if (!broken.length) continue;
    const first = broken.find((call) => !isTestFile(call.fromFile)) ?? broken[0]!;
    findings.push({
      category: 'dependency',
      kind: 'defect',
      source: 'static',
      severity: isTestFile(first.fromFile) ? 'medium' : 'critical',
      title: `Callers do not match the new ${symbol.name} signature`,
      description: `${symbol.name} now takes (${now.params.join(', ')}). ${broken.length} ${broken.length === 1 ? 'call passes' : 'calls pass'} arguments that no longer fit, which raises a TypeError when the call runs.`,
      filePath: first.fromFile,
      lineNumber: first.call.line,
      recommendation: `Update the callers, or give the new parameters default values.`,
      confidence: 0.95,
      evidence: broken.slice(0, 5).map((call) => ({
        file: call.fromFile,
        line: call.call.line,
        snippet: lineOf(call.fromFile, call.call.line),
      })),
    });
  }
  return findings;
}

/** Finds imports of modules that this PR deletes or moves. */
export function findMissingModules(
  graph: CodeGraph,
  diffs: FileDiff[],
  contents: Map<string, string>,
): DraftFinding[] {
  const files = new Set(graph.modules.keys());
  const findings: DraftFinding[] = [];
  for (const diff of diffs) {
    const gone = diff.status === 'removed' ? diff.path : diff.status === 'renamed' ? diff.previousPath : null;
    if (!gone || !isPython(gone) || files.has(gone)) continue;
    const withOld = new Set([...files, gone]);
    const uses = [...graph.modules].flatMap(([file, facts]) =>
      facts.imports
        .filter((item) => {
          const target = (name: string, set: Set<string>) => resolveModule(set, file, name, item.level);
          const sub = item.name && item.name !== '*' ? [item.module, item.name].filter(Boolean).join('.') : null;
          return (
            (target(item.module, withOld) === gone && target(item.module, files) === null) ||
            (sub !== null && target(sub, withOld) === gone && target(sub, files) === null)
          );
        })
        .map((item) => ({ file, line: item.line })),
    );
    if (!uses.length) continue;
    const first = uses.find((use) => !isTestFile(use.file)) ?? uses[0]!;
    findings.push({
      category: 'dependency',
      kind: 'defect',
      source: 'static',
      severity: isTestFile(first.file) ? 'medium' : 'critical',
      title: `${gone} is gone but still imported`,
      description: `This PR ${diff.status === 'renamed' ? `moves ${gone} to ${diff.path}` : `deletes ${gone}`}, and ${uses.length} ${uses.length === 1 ? 'import still points' : 'imports still point'} to the old location.`,
      filePath: first.file,
      lineNumber: first.line,
      recommendation: 'Update these imports in the same PR.',
      confidence: 0.95,
      evidence: uses.slice(0, 5).map((use) => ({
        file: use.file,
        line: use.line,
        snippet: (contents.get(use.file) ?? '').split('\n')[use.line - 1]?.trim() ?? '',
      })),
    });
  }
  return findings;
}
