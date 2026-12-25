import type { ChangedSymbol, MissingScenario, SymbolTestCoverage, TestAnalysis } from '../shared/types';
import type { DraftFinding } from './changes';
import { type CodeGraph, isTestFile, reachableFrom } from './python/graph';
import type { FunctionFact } from './python/parser';

export interface BuildStatus {
  name: string;
  state: string;
  url: string | null;
}

export interface ExecutedTest {
  name: string;
  qualifiedName: string;
  outcome: 'passed' | 'failed' | 'skipped';
}

export interface CiEvidence {
  /** Null when CI information could not be read at all. */
  builds: BuildStatus[] | null;
  /** Null when no per-test report was published. */
  tests: ExecutedTest[] | null;
  note?: string;
}

const words = (name: string) =>
  name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const shortName = (symbol: string) => symbol.split('.').pop()!;
const isTestFunction = (fn: FunctionFact) => fn.name.startsWith('test');

function executionOf(ci: CiEvidence): TestAnalysis['execution'] {
  const builds = ci.builds ?? [];
  const published = ci.tests?.length ? ` ${ci.tests.length} individual test results were published.` : ' No per-test report was published.';
  if (!builds.length && !ci.tests?.length) {
    return {
      status: 'unavailable',
      note: ci.note ?? 'No CI build is attached to this commit, so Ridian cannot say whether any test ran.',
      builds,
    };
  }
  const state = (pattern: RegExp) => builds.some((build) => pattern.test(build.state));
  if (state(/FAILED|STOPPED|ERROR/i) || ci.tests?.some((test) => test.outcome === 'failed')) {
    return { status: 'failed', note: `CI reports a failure on this commit.${published}`, builds };
  }
  if (state(/INPROGRESS|PENDING/i)) {
    return { status: 'in_progress', note: 'CI is still running on this commit.', builds };
  }
  return { status: 'passed', note: `CI passed on this commit.${published}`, builds };
}

/** Matches tests to changed functions, and says what kind of evidence supports each match. */
export function analyseTests(
  graph: CodeGraph,
  symbols: ChangedSymbol[],
  ci: CiEvidence,
): TestAnalysis {
  const testFiles = [...graph.modules.keys()].filter(isTestFile).sort();
  const execution = executionOf(ci);
  const targets = symbols.filter(
    (symbol) => symbol.kind === 'function' && symbol.change !== 'removed' && !isTestFile(symbol.file),
  );
  if (!targets.length) {
    return {
      status: 'not_applicable',
      note: 'This PR does not change the behaviour of any Python function outside the tests.',
      testFiles, coverage: [], missing: [], execution,
    };
  }

  const tests = testFiles.flatMap((file) =>
    graph.modules.get(file)!.functions.filter(isTestFunction).map((fn) => ({ file, fn })),
  );
  const reach = tests.map(({ file, fn }) => ({
    file,
    fn,
    direct: reachableFrom(graph, [{ file, symbol: fn.qualname }], 1),
    deep: reachableFrom(graph, [{ file, symbol: fn.qualname }], 4),
  }));

  const resultOf = (file: string, fn: FunctionFact): SymbolTestCoverage['tests'][number]['result'] => {
    const module = file.replace(/\.py$/, '').split('/').pop()!;
    // Parametrised cases are reported as test_name[case].
    const matches = (ci.tests ?? []).filter((test) => {
      const base = test.name.replace(/\[.*$/, '');
      if (base !== fn.name) return false;
      const qualified = test.qualifiedName;
      return !qualified || qualified === test.name || qualified.split(/[.:/]+/).includes(module);
    });
    if (!matches.length) return 'unavailable';
    if (matches.some((test) => test.outcome === 'failed')) return 'failed';
    return matches.every((test) => test.outcome === 'skipped') ? 'skipped' : 'passed';
  };

  const missing: MissingScenario[] = [];
  const coverage = targets.map((symbol): SymbolTestCoverage => {
    const key = `${symbol.file}:${symbol.name}`;
    const bare = shortName(symbol.name);
    const symbolWords = words(bare);
    const linked: SymbolTestCoverage['tests'] = [];
    for (const test of reach) {
      let link: 'direct' | 'indirect' | 'name' | null = null;
      if (test.direct.has(key)) link = 'direct';
      else if (test.deep.has(key)) link = 'indirect';
      else {
        const testWords = words(test.fn.name);
        if (symbolWords.length > 1 && symbolWords.every((word) => testWords.includes(word))) link = 'name';
      }
      if (link) linked.push({ name: test.fn.qualname, file: test.file, line: test.fn.startLine, link, result: resultOf(test.file, test.fn) });
    }
    linked.sort((a, b) => ['direct', 'indirect', 'name'].indexOf(a.link) - ['direct', 'indirect', 'name'].indexOf(b.link));

    const real = linked.filter((test) => test.link !== 'name');
    const module = symbol.file.replace(/\.py$/, '').split('/').pop()!;
    const fileExists = testFiles.some((file) => {
      const facts = graph.modules.get(file)!;
      return file.includes(module) || facts.imports.some((item) => item.module.split('.').pop() === module);
    });
    let level: SymbolTestCoverage['level'] = 'none';
    if (real.some((test) => test.result === 'failed')) level = 'executed_failed';
    else if (real.some((test) => test.result === 'passed')) level = 'executed_passed';
    else if (real.length) level = 'associated';
    else if (fileExists || linked.length) level = 'file_detected';

    const facts = graph.modules.get(symbol.file)?.functions.find((fn) => fn.qualname === symbol.name);
    const clean = bare.replace(/^_+/, '');
    if (!real.length) {
      missing.push({
        suggestedTest: `test_${clean}`,
        symbol: symbol.name,
        source: 'static',
        reason: `This PR ${symbol.change === 'added' ? 'adds' : 'changes'} ${symbol.name}, and no test calls it.`,
      });
    }
    const linkedFns = real.map((test) => graph.modules.get(test.file)!.functions.find((fn) => fn.qualname === test.name)!);
    for (const error of new Set(facts?.raises ?? [])) {
      const name = error.split('.').pop()!;
      if (linkedFns.some((fn) => fn.names.includes(name))) continue;
      missing.push({
        suggestedTest: `test_${clean}_raises_${words(name).join('_')}`,
        symbol: symbol.name,
        source: 'static',
        reason: `${symbol.name} can raise ${name}, and no linked test mentions that error.`,
      });
    }
    return { symbol: symbol.name, file: symbol.file, level, tests: linked.slice(0, 8) };
  });

  const covered = coverage.filter((item) => !['none', 'file_detected'].includes(item.level)).length;
  const status = covered === 0 ? 'insufficient' : covered < coverage.length || missing.length ? 'partial' : 'adequate';
  return {
    status,
    note: `${covered} of ${coverage.length} changed ${coverage.length === 1 ? 'function is' : 'functions are'} called by a test.`,
    testFiles, coverage, missing, execution,
  };
}

export function testFindings(analysis: TestAnalysis, symbols: ChangedSymbol[]): DraftFinding[] {
  const findings: DraftFinding[] = [];
  for (const item of analysis.coverage) {
    const symbol = symbols.find((candidate) => candidate.file === item.file && candidate.name === item.symbol);
    if (item.level === 'executed_failed') {
      const failed = item.tests.filter((test) => test.result === 'failed');
      findings.push({
        category: 'tests', kind: 'defect', source: 'static', severity: 'high',
        title: `A test for ${item.symbol} is failing in CI`,
        description: `${failed.map((test) => test.name).join(', ')} failed on this commit.`,
        filePath: failed[0]!.file, lineNumber: failed[0]!.line,
        recommendation: 'Fix the failure before reviewing further.',
        confidence: 0.98,
        evidence: failed.map((test) => ({ file: test.file, line: test.line, snippet: test.name, note: 'Reported as failed by CI' })),
      });
    } else if (item.level === 'none' || item.level === 'file_detected') {
      findings.push({
        category: 'tests', kind: 'concern', source: 'static',
        severity: (symbol?.complexity ?? 0) >= 6 ? 'high' : 'medium',
        title: `No test calls ${item.symbol}`,
        description:
          item.level === 'file_detected'
            ? `A test file for this module exists, but none of its tests reach ${item.symbol}.`
            : `No test file in the repository reaches ${item.symbol}.`,
        filePath: item.file, lineNumber: symbol?.startLine ?? null,
        recommendation: `Add a test that calls ${item.symbol} and checks the changed behaviour.`,
        confidence: 0.85,
        evidence: [{
          file: item.file, line: symbol?.startLine ?? null, snippet: item.symbol,
          note: `Checked ${analysis.testFiles.length} test ${analysis.testFiles.length === 1 ? 'file' : 'files'} for calls, following helpers up to four levels.`,
        }],
      });
    }
  }
  if (analysis.execution.status === 'failed' && !findings.some((finding) => finding.kind === 'defect')) {
    const failed = analysis.execution.builds.filter((build) => /FAILED|STOPPED|ERROR/i.test(build.state));
    findings.push({
      category: 'tests', kind: 'defect', source: 'static', severity: 'high',
      title: 'CI is failing on this commit',
      description: `${failed.map((build) => build.name).join(', ') || 'A test'} reported a failure.`,
      filePath: null, lineNumber: null,
      recommendation: 'Open the build and fix the failure before merging.',
      confidence: 0.98,
      evidence: failed.map((build) => ({ file: null, line: null, snippet: `${build.name}: ${build.state}` })),
    });
  }
  return findings;
}
