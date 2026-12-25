import { type CodeGraph, isTestFile, reachableFrom } from '../analysis/python/graph';
import type { ExecutedTest } from '../analysis/tests';
import type { ControlEvidence, FinancialThreatFinding, SecurityTestRecommendation } from '../shared/types';
import type { Operation } from './fraudScenarioAnalyzer';
import { CONTROLS, type TestTemplate } from './financialThreatKnowledgeBase';

const last = (name: string) => name.split('.').pop()!;

/** A skeleton that skips instead of passing, so an empty test can never look like evidence. */
export function skeletonFor(template: TestTemplate, operation: Operation, params: string[]): string {
  const module = operation.file.replace(/\.py$/, '').split('/').filter((part) => part !== 'src' && part !== '__init__').join('.');
  const [arrange, act, check] = template.steps;
  return [
    'import pytest', '', `from ${module} import ${operation.function.split('.')[0]}`, '', '',
    `def ${template.name}():`, `    """${template.description}"""`,
    `    # Arrange: ${arrange}`, `    # Act: ${act}`, `    #      ${last(operation.function)}(${params.join(', ')})`, `    # Assert: ${check}`,
    '    pytest.skip("Suggested by Ridian. Not written yet.")',
  ].join('\n');
}

export function recommendTests(
  graph: CodeGraph,
  controls: { evidence: ControlEvidence; operations: Operation[] }[],
  findings: FinancialThreatFinding[],
  executed: ExecutedTest[] | null,
): SecurityTestRecommendation[] {
  const tests = [...graph.modules].filter(([file]) => isTestFile(file)).flatMap(([file, facts]) =>
    facts.functions.filter((fn) => fn.name.startsWith('test')).map((fn) => ({ file, fn, reach: reachableFrom(graph, [{ file, symbol: fn.qualname }], 4) })));

  const out: SecurityTestRecommendation[] = [];
  for (const { evidence, operations } of controls) {
    const control = CONTROLS[evidence.controlId];
    const operation = operations[0]!;
    // It has to reach the operation and be named after the control. Either one alone proves little.
    const existing = tests.filter(({ fn, reach }) => control.test.test(fn.name) && operations.some((item) => reach.has(`${item.file}:${item.function}`)));
    const finding = findings.find((item) => item.controlId === evidence.controlId) ?? null;
    if (existing.length && !finding) {
      const results = existing.map(({ file, fn }) => {
        const module = last(file.replace(/\.py$/, '').replace(/\//g, '.'));
        const hits = (executed ?? []).filter((test) => test.name.replace(/\[.*$/, '') === fn.name && (!test.qualifiedName || test.qualifiedName === test.name || test.qualifiedName.split(/[.:/]+/).includes(module)));
        return hits.some((hit) => hit.outcome === 'failed') ? 'failed' : hits.some((hit) => hit.outcome === 'passed') ? 'passed' : 'implemented';
      });
      const best = results.includes('failed') ? 'failed' : results.includes('passed') ? 'passed' : 'implemented';
      const { file, fn } = existing[results.indexOf(best)]!;
      out.push({
        id: `${evidence.controlId}-existing`, financialThreatFindingId: null, testName: fn.name, testDescription: `An existing test covers this control for ${last(operation.function)}.`,
        reason: control.requirement, securityControl: control.name, controlId: evidence.controlId, priority: 'low',
        implementationStatus: best, existingTest: `${file}:${fn.startLine}`, skeleton: '',
      });
      continue;
    }
    // A control that works but has no test needs one test. A weakness needs all of them.
    const params = graph.modules.get(operation.file)?.functions.find((fn) => fn.qualname === operation.function)?.params ?? [];
    for (const template of finding ? control.tests : control.tests.slice(0, 1)) {
      const same = tests.find(({ fn }) => fn.name === template.name);
      out.push({
        id: `${evidence.controlId}-${template.name}`, financialThreatFindingId: finding?.id ?? null, testName: template.name, testDescription: template.description,
        reason: template.reason, securityControl: control.name, controlId: evidence.controlId,
        priority: !finding ? 'low' : finding.severity === 'critical' || finding.severity === 'high' ? 'high' : finding.severity === 'medium' ? 'medium' : 'low',
        implementationStatus: same ? 'implemented' : 'suggested', existingTest: same ? `${same.file}:${same.fn.startLine}` : null,
        skeleton: skeletonFor(template, operation, params),
      });
    }
  }
  const order = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => order[a.priority] - order[b.priority]).slice(0, 24);
}
