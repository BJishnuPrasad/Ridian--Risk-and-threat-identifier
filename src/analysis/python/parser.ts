import { parser } from '@lezer/python';
import type { SyntaxNode } from '@lezer/common';

/**
 * Reads Python source into a small set of facts using a real Python grammar.
 *
 * Forge functions run on Node.js, so CPython's `ast` module is not available here. The same facts
 * are extracted with `ast` in tests/python, and the two are compared so this stays honest.
 */

export interface ImportFact {
  /** Dotted module name without leading dots. Empty for `from . import x`. */
  module: string;
  /** Number of leading dots. */
  level: number;
  /** Null for `import module`. '*' for star imports. */
  name: string | null;
  alias: string | null;
  line: number;
}

export interface CallFact {
  /** Dotted callee, such as `authentication.reset_password`. Unnameable receivers become `?`. */
  callee: string;
  line: number;
  positional: number;
  keywords: string[];
  /** Keyword arguments passed as a literal True, such as `confirmed=True`. */
  trueKeywords: string[];
  hasSplat: boolean;
}

/** A condition that decides what the function does next. */
export interface GuardFact {
  text: string;
  line: number;
}

export interface FunctionFact {
  /** `method` or `Class.method` or `outer.inner`. */
  qualname: string;
  name: string;
  className: string | null;
  startLine: number;
  endLine: number;
  complexity: number;
  calls: CallFact[];
  raises: string[];
  /** Parameters that have no default, without self or cls. */
  required: string[];
  positionalMax: number;
  params: string[];
  hasVarArgs: boolean;
  hasKwArgs: boolean;
  decorators: string[];
  /** Names and attributes read in the body. */
  names: string[];
  assertions: number;
  /** Conditions of if, elif, while and assert. */
  guards: GuardFact[];
}

export interface ClassFact {
  name: string;
  bases: string[];
  startLine: number;
  endLine: number;
}

export interface ModuleFacts {
  imports: ImportFact[];
  functions: FunctionFact[];
  classes: ClassFact[];
  moduleCalls: CallFact[];
  moduleNames: string[];
  syntaxErrors: number;
}

class Lines {
  private readonly starts: number[] = [0];
  constructor(source: string) {
    for (let i = 0; i < source.length; i++) if (source[i] === '\n') this.starts.push(i + 1);
  }
  at(offset: number): number {
    let low = 0;
    let high = this.starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (this.starts[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  }
}

function children(node: SyntaxNode): SyntaxNode[] {
  const out: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) out.push(child);
  return out;
}

export function parsePython(source: string): ModuleFacts {
  const tree = parser.parse(source);
  const lines = new Lines(source);
  const text = (node: SyntaxNode) => source.slice(node.from, node.to);
  const lastLine = (node: SyntaxNode) => {
    let end = node.to;
    while (end > node.from && /\s/.test(source[end - 1]!)) end--;
    return lines.at(Math.max(node.from, end - 1));
  };

  const facts: ModuleFacts = {
    imports: [],
    functions: [],
    classes: [],
    moduleCalls: [],
    moduleNames: [],
    syntaxErrors: 0,
  };
  const moduleNames = new Set<string>();

  interface Scope {
    fn: FunctionFact | null;
    names: Set<string>;
    path: string[];
    className: string | null;
  }

  const dotted = (node: SyntaxNode): string => {
    if (node.name === 'VariableName') return text(node);
    if (node.name === 'MemberExpression') {
      const target = node.firstChild;
      const property = node.lastChild;
      // Subscripts are MemberExpressions too, and have no property name.
      if (!target || property?.name !== 'PropertyName') return '?';
      return `${dotted(target)}.${text(property)}`;
    }
    if (node.name === 'ParenthesizedExpression') {
      const inner = node.firstChild?.nextSibling;
      return inner ? dotted(inner) : '?';
    }
    if (node.name === 'CallExpression' && node.firstChild) {
      // super().save() keeps its meaning; other call results are unknown receivers
      return text(node.firstChild) === 'super' ? 'super' : '?';
    }
    return '?';
  };

  /** Splits an ArgList or ParamList on its top-level commas. */
  const segments = (list: SyntaxNode): SyntaxNode[][] => {
    const out: SyntaxNode[][] = [[]];
    for (const child of children(list)) {
      if (child.name === '(' || child.name === ')' || child.name === 'Comment') continue;
      if (child.name === ',') out.push([]);
      else out[out.length - 1]!.push(child);
    }
    return out.filter((segment) => segment.length > 0);
  };

  const readArgs = (args: SyntaxNode | null): Omit<CallFact, 'callee' | 'line'> => {
    const out = { positional: 0, keywords: [] as string[], trueKeywords: [] as string[], hasSplat: false };
    // In `f(x for a, b in y)` the commas belong to one generator argument.
    if (args?.getChild('for')) return { ...out, positional: 1 };
    for (const segment of args ? segments(args) : []) {
      const first = segment[0]!;
      if (first.name === '*' || first.name === '**') out.hasSplat = true;
      else if (segment[1]?.name === 'AssignOp' && text(segment[1]) === '=') {
        out.keywords.push(text(first));
        if (segment.length === 3 && text(segment[2]!) === 'True') out.trueKeywords.push(text(first));
      }
      else out.positional++;
    }
    return out;
  };

  const readCall = (node: SyntaxNode): CallFact | null => {
    const callee = node.firstChild;
    if (!callee) return null;
    return { callee: dotted(callee), line: lines.at(node.from), ...readArgs(node.getChild('ArgList')) };
  };

  const readParams = (fn: FunctionFact, list: SyntaxNode, isMethod: boolean, isStatic: boolean) => {
    // The grammar omits a node for the positional-only "/", so an empty segment is skipped safely.
    let keywordOnly = false;
    let index = 0;
    for (const segment of segments(list)) {
      const first = segment[0]!;
      if (first.name === '**') {
        fn.hasKwArgs = true;
        continue;
      }
      if (first.name === '*') {
        if (segment.length > 1) fn.hasVarArgs = true;
        keywordOnly = true;
        continue;
      }
      if (first.name !== 'VariableName') continue;
      const name = text(first);
      const skip = index === 0 && isMethod && !isStatic;
      index++;
      if (skip) continue;
      fn.params.push(name);
      if (!keywordOnly) fn.positionalMax++;
      if (!segment.some((part) => part.name === 'AssignOp')) fn.required.push(name);
    }
  };

  const readImport = (node: SyntaxNode) => {
    const parts = children(node).filter((part) => part.name !== '(' && part.name !== ')' && part.name !== 'Comment');
    const line = lines.at(node.from);
    if (parts[0]?.name === 'from') {
      let i = 1;
      let level = 0;
      const module: string[] = [];
      for (; i < parts.length && parts[i]!.name !== 'import'; i++) {
        const part = parts[i]!;
        if (part.name === '.' || part.name === 'Ellipsis') {
          if (module.length === 0) level += part.to - part.from;
        } else if (part.name === 'VariableName') module.push(text(part));
      }
      i++;
      for (; i < parts.length; i++) {
        const part = parts[i]!;
        if (part.name === '*') {
          facts.imports.push({ module: module.join('.'), level, name: '*', alias: null, line });
        } else if (part.name === 'VariableName') {
          let alias: string | null = null;
          if (parts[i + 1]?.name === 'as' && parts[i + 2]) {
            alias = text(parts[i + 2]!);
            i += 2;
          }
          facts.imports.push({ module: module.join('.'), level, name: text(part), alias, line });
        }
      }
      return;
    }
    let module: string[] = [];
    let alias: string | null = null;
    const flush = () => {
      if (module.length) facts.imports.push({ module: module.join('.'), level: 0, name: null, alias, line });
      module = [];
      alias = null;
    };
    for (let i = 1; i < parts.length; i++) {
      const part = parts[i]!;
      if (part.name === ',') flush();
      else if (part.name === 'as' && parts[i + 1]) alias = text(parts[++i]!);
      else if (part.name === 'VariableName') module.push(text(part));
    }
    flush();
  };

  const visitChildren = (node: SyntaxNode, scope: Scope) => {
    for (let child = node.firstChild; child; child = child.nextSibling) visit(child, scope, []);
  };

  const bump = (scope: Scope, by = 1) => {
    if (scope.fn) scope.fn.complexity += by;
  };

  const guard = (node: SyntaxNode, scope: Scope) => {
    for (const child of children(node)) {
      if (!['if', 'elif', 'while', 'assert'].includes(child.name)) continue;
      const condition = child.nextSibling;
      if (condition && scope.fn) {
        scope.fn.guards.push({ text: text(condition).replace(/\s+/g, ' ').slice(0, 200), line: lines.at(condition.from) });
      }
    }
  };

  function visit(node: SyntaxNode, scope: Scope, decorators: SyntaxNode[]): void {
    if (node.type.isError) {
      facts.syntaxErrors++;
      return;
    }
    switch (node.name) {
      case 'ImportStatement':
        readImport(node);
        return;

      case 'DecoratedStatement': {
        const found = node.getChildren('Decorator');
        for (const decorator of found) {
          const args = decorator.getChild('ArgList');
          if (args) {
            // The grammar spells `@a.b(1)` out inside the Decorator instead of using a CallExpression.
            const names = decorator.getChildren('VariableName').map(text);
            const call: CallFact = { callee: names.join('.'), line: lines.at(decorator.from), ...readArgs(args) };
            (scope.fn ? scope.fn.calls : facts.moduleCalls).push(call);
          }
          visitChildren(decorator, scope);
        }
        const target = node.getChild('FunctionDefinition') ?? node.getChild('ClassDefinition');
        if (target) visit(target, scope, found);
        return;
      }

      case 'ClassDefinition': {
        const nameNode = node.getChild('VariableName');
        if (!nameNode) return;
        const name = text(nameNode);
        const bases: string[] = [];
        const args = node.getChild('ArgList');
        if (args) {
          for (const segment of segments(args)) {
            if (segment[1]?.name === 'AssignOp') continue;
            const base = dotted(segment[0]!);
            if (base !== '?') bases.push(base);
          }
          visitChildren(args, scope);
        }
        const path = [...scope.path, name];
        facts.classes.push({
          name: path.join('.'),
          bases,
          startLine: lines.at(node.from),
          endLine: lastLine(node),
        });
        const body = node.getChild('Body');
        if (body) visitChildren(body, { ...scope, path, className: path.join('.') });
        return;
      }

      case 'FunctionDefinition': {
        const nameNode = node.getChild('VariableName');
        if (!nameNode) return;
        const name = text(nameNode);
        const path = [...scope.path, name];
        const decoratorNames = decorators.map((decorator) => {
          return decorator.getChildren('VariableName').map(text).join('.');
        });
        const fn: FunctionFact = {
          qualname: path.join('.'),
          name,
          className: scope.className,
          startLine: lines.at(node.from),
          endLine: lastLine(node),
          complexity: 1,
          calls: [],
          raises: [],
          required: [],
          positionalMax: 0,
          params: [],
          hasVarArgs: false,
          hasKwArgs: false,
          decorators: decoratorNames,
          names: [],
          assertions: 0,
          guards: [],
        };
        const list = node.getChild('ParamList');
        if (list) {
          readParams(fn, list, scope.className !== null, decoratorNames.includes('staticmethod'));
          // Default values run in the enclosing scope.
          for (const segment of segments(list)) {
            const at = segment.findIndex((part) => part.name === 'AssignOp');
            if (at >= 0) for (const part of segment.slice(at + 1)) visit(part, scope, []);
          }
        }
        facts.functions.push(fn);
        const inner: Scope = { fn, names: new Set(), path, className: null };
        const body = node.getChild('Body');
        if (body) visitChildren(body, inner);
        fn.names = [...inner.names].sort();
        return;
      }

      case 'CallExpression': {
        const call = readCall(node);
        if (call) (scope.fn ? scope.fn.calls : facts.moduleCalls).push(call);
        break;
      }

      case 'RaiseStatement': {
        const value = children(node)[1];
        if (value && scope.fn) {
          const target = value.name === 'CallExpression' ? value.firstChild! : value;
          const name = dotted(target);
          if (name !== '?') scope.fn.raises.push(name);
        }
        break;
      }

      case 'IfStatement':
        guard(node, scope);
        bump(scope, children(node).filter((child) => child.name === 'if' || child.name === 'elif').length);
        break;
      case 'WhileStatement':
        guard(node, scope);
        bump(scope);
        break;
      case 'ForStatement':
      case 'ConditionalExpression':
      case 'MatchClause':
        bump(scope);
        break;
      case 'TryStatement':
        bump(scope, node.getChildren('except').length);
        break;
      case 'ArrayComprehensionExpression':
      case 'SetComprehensionExpression':
      case 'DictionaryComprehensionExpression':
      case 'ComprehensionExpression':
        bump(scope, node.getChildren('for').length + node.getChildren('if').length);
        break;
      case 'BinaryExpression':
        bump(scope, node.getChildren('and').length + node.getChildren('or').length);
        break;
      case 'AssertStatement':
        if (scope.fn) scope.fn.assertions++;
        guard(node, scope);
        break;
      case 'VariableName':
      case 'PropertyName':
        (scope.fn ? scope.names : moduleNames).add(text(node));
        return;
    }
    // `f(key=value)` labels are not references to a variable called "key".
    if (node.name === 'ArgList') {
      for (const segment of segments(node)) {
        const labelled = segment[1]?.name === 'AssignOp' && text(segment[1]) === '=';
        for (const part of labelled ? segment.slice(2) : segment) visit(part, scope, []);
      }
      bump(scope, node.getChildren('for').length + node.getChildren('if').length);
      return;
    }
    visitChildren(node, scope);
  }

  visitChildren(tree.topNode, { fn: null, names: new Set(), path: [], className: null });
  facts.moduleNames = [...moduleNames].sort();
  return facts;
}

/** Code with comments and layout removed, for telling a real edit from a reformat. */
export function normalisedCode(source: string): string {
  const parts: string[] = [];
  parser.parse(source).iterate({
    enter(node) {
      if (node.name === 'Comment') return false;
      if (!node.node.firstChild) parts.push(source.slice(node.from, node.to).trim());
      return undefined;
    },
  });
  return parts.filter(Boolean).join(' ');
}
