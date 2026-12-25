import { describe, expect, it } from 'vitest';
import { findBrokenCallers, findChangedSymbols, findMissingModules } from '../../src/analysis/changes';
import { analyseImpact } from '../../src/analysis/impact';
import { resolveModule } from '../../src/analysis/python/graph';
import { normalisedCode, parsePython } from '../../src/analysis/python/parser';
import { parseUnifiedDiff } from '../../src/analysis/diff';
import { graphOf, rewrite } from './helpers';

describe('parsePython', () => {
  it('reads signatures, complexity and calls', () => {
    const { functions, imports } = parsePython(`from ...pkg.mod import a as b, c
class Repo(Base):
    async def save(self, item, *rest, flag, retries=3, **extra):
        if item and flag or retries:
            raise errors.Bad("x")
        return [self.db.write(i, key=1) for i in rest if i]
`);
    expect(imports.map(({ module, level, name, alias }) => [module, level, name, alias])).toEqual([['pkg.mod', 3, 'a', 'b'], ['pkg.mod', 3, 'c', null]]);
    expect(functions[0]).toMatchObject({
      qualname: 'Repo.save', className: 'Repo', required: ['item', 'flag'], positionalMax: 1, hasVarArgs: true, hasKwArgs: true,
      complexity: 6, raises: ['errors.Bad'], startLine: 3, endLine: 6,
    });
    expect(functions[0]!.calls.map((call) => call.callee)).toEqual(['errors.Bad', 'self.db.write']);
  });
  it('survives broken code', () => expect(parsePython('def f(:\n  x = = 1\n').syntaxErrors).toBeGreaterThan(0));
  it('ignores comments and layout when comparing', () => {
    expect(normalisedCode('x = f( 1 )  # note')).toBe(normalisedCode('x = f(1)'));
    expect(normalisedCode('x = f(1)')).not.toBe(normalisedCode('x = f(2)'));
  });
});

describe('module resolution', () => {
  const files = new Set(['src/app/auth.py', 'src/app/__init__.py', 'src/app/api/routes.py', 'util.py']);
  it.each([
    ['src/app/api/routes.py', 'auth', 2, 'src/app/auth.py'],
    ['src/app/api/routes.py', 'app.auth', 0, 'src/app/auth.py'],
    ['src/app/api/routes.py', '', 2, 'src/app/__init__.py'],
    ['src/app/api/routes.py', 'util', 0, 'util.py'],
    ['util.py', 'os', 0, null],
    ['util.py', 'x', 4, null],
  ])('%s imports %s at level %i', (from, name, level, expected) => expect(resolveModule(files, from, name, level)).toBe(expected));
});

describe('dependency graph', () => {
  const files = {
    'auth.py': 'def check(u): pass\nclass Auth:\n    def revoke_sessions(self): pass\n',
    'users.py': 'from auth import check as c\ndef find(u):\n    return c(u)\n',
    'api.py': 'import users\ndef get(u):\n    return users.find(u)\n',
    'jobs.py': 'def nightly(client):\n    client.revoke_sessions()\n',
    'unrelated.py': 'def check(u): pass\ndef go(): check(1)\n',
    'test_users.py': 'from users import find\ndef test_find(): find(1)\n',
  };
  const symbols = [{ file: 'auth.py', name: 'check', kind: 'function' as const, change: 'modified' as const, startLine: 1, endLine: 1, complexity: 1, previousComplexity: 1 }];
  const impact = analyseImpact(graphOf(files), ['auth.py'], symbols, { complete: true, note: '' });
  const state = (id: string) => impact.nodes.find((node) => node.id === id)?.state;
  it('separates direct, indirect and unverified links', () => {
    expect([state('auth.py'), state('users.py'), state('api.py'), state('jobs.py')]).toEqual(['modified', 'direct', 'indirect', 'unverified']);
    expect(impact.nodes.find((node) => node.id === 'users.py')?.usesChangedSymbol).toBe(true);
    expect(impact).toMatchObject({ directCount: 1, indirectCount: 1, unverifiedCount: 1 });
  });
  it('never lists a file only because it shares the repository', () => expect(state('unrelated.py')).toBeUndefined());
  it('follows re-exports and inherited methods', () => {
    const graph = graphOf({
      'pkg/__init__.py': 'from .core import run\n', 'pkg/core.py': 'def run(): pass\nclass A:\n    def go(self): pass\n',
      'main.py': 'from pkg import run\nfrom pkg.core import A\nrun()\nclass B(A):\n    def x(self): self.go()\n',
    });
    expect(graph.calls.map((call) => `${call.toFile}:${call.toSymbol}`)).toEqual(expect.arrayContaining(['pkg/core.py:run', 'pkg/core.py:A.go']));
  });
});

describe('changed symbols', () => {
  it('ignores reformatting and moved code', () => {
    const before = 'def a():\n    return 1\n\ndef b(x):\n    return x';
    const after = '# header\ndef a():\n    return 1  # one\n\ndef b(x):\n    return x + 1';
    const { symbols } = findChangedSymbols([rewrite('m.py', before, after)], new Map([['m.py', after]]));
    expect(symbols.map((symbol) => [symbol.name, symbol.change])).toEqual([['b', 'modified']]);
  });

  const caller = 'import m\ndef go():\n    m.f(1)\n    m.f(1, 2)\n    m.f(*[1])\n';
  const broken = (before: string, after: string) => {
    const contents = new Map([['m.py', after], ['c.py', caller]]);
    const changes = findChangedSymbols([rewrite('m.py', before, after)], contents);
    return findBrokenCallers(graphOf(Object.fromEntries(contents)), changes, contents);
  };
  it('reports callers of a removed function', () => {
    const [found] = broken('def f(a, b=0): pass', 'def g(a, b=0): pass');
    expect(found).toMatchObject({ kind: 'defect', severity: 'critical', filePath: 'c.py', lineNumber: 3 });
    expect(found!.evidence).toHaveLength(3);
  });
  it('reports only the calls a new signature breaks', () => {
    const [found] = broken('def f(a, b=0): pass', 'def f(a, b): pass');
    expect(found!.evidence.map((item) => item.line)).toEqual([3]);
  });
  it('says nothing when callers still fit', () => expect(broken('def f(a, b=0): pass', 'def f(a, b=0, c=1): pass')).toEqual([]));
  it('reports imports of a moved module', () => {
    const diffs = parseUnifiedDiff('diff --git a/m.py b/n.py\nrename from m.py\nrename to n.py');
    const contents = new Map([['n.py', 'def f(): pass'], ['c.py', caller]]);
    expect(findMissingModules(graphOf(Object.fromEntries(contents)), diffs, contents)[0]).toMatchObject({ filePath: 'c.py', lineNumber: 1, kind: 'defect' });
  });
});
