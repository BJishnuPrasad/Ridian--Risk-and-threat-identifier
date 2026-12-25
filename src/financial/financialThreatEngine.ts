import type { ChangeSet, DraftFinding } from '../analysis/changes';
import type { CodeGraph } from '../analysis/python/graph';
import type { ExecutedTest } from '../analysis/tests';
import type {
  ControlEvidence, ControlId, ControlStatus, Evidence, FinancialAnalysis, FinancialThreatFinding, Severity, ThreatAssessment, ThreatId,
} from '../shared/types';
import { CONTROLS, THREATS, threatById } from './financialThreatKnowledgeBase';
import { type Operation, findOperations, readControl } from './fraudScenarioAnalyzer';
import { recommendTests } from './securityTestGenerator';

/** What the AI review adds. Quotes were already checked against the source before they get here. */
export interface AiFinancialInput {
  findings: (DraftFinding & { threatId: ThreatId; controlId: ControlId })[];
  /** Places where the AI thinks a control is enforced in a way the rules do not recognise. */
  controls: { controlId: ControlId; reason: string; evidence: Evidence }[];
}

const WORST: ControlStatus[] = ['weakened', 'missing', 'partial', 'found'];
const SEVERITY: Severity[] = ['critical', 'high', 'medium', 'low', 'info'];
const lower = (severity: Severity): Severity => SEVERITY[Math.min(3, SEVERITY.indexOf(severity) + 1)]!;
const last = (name: string) => name.split('.').pop()!;

export function withoutFinancial(status: 'not_relevant' | 'unavailable', note: string): FinancialAnalysis {
  return { status, note, operations: [], threats: [], controls: [], findings: [], tests: [] };
}

export function relevantThreats(operations: Operation[]) {
  return THREATS.filter((threat) => operations.some((item) => threat.financialOperations.includes(item.operation)));
}

export function analyseFinancialThreats(
  reportId: string,
  graph: CodeGraph,
  changes: ChangeSet,
  executed: ExecutedTest[] | null,
  ai: AiFinancialInput = { findings: [], controls: [] },
  /** False when some files could not be read, so a missing check may simply be out of sight. */
  complete = true,
): FinancialAnalysis {
  const operations = findOperations(graph, changes);
  if (!operations.length) {
    return withoutFinancial('not_relevant', 'This PR does not change a payment, a sign-in or another financial operation, so no threat checks ran.');
  }
  const threats = relevantThreats(operations);
  const wanted = [...new Set(threats.flatMap((threat) => threat.controls))];

  const readings = wanted.flatMap((controlId) => {
    const control = CONTROLS[controlId];
    const scope = operations.filter((item) => control.appliesTo.includes(item.operation));
    if (!scope.length) return [];
    const each = scope.map((operation) => ({ operation, reading: readControl(graph, changes, operation, controlId) }));
    each.sort((a, b) => WORST.indexOf(a.reading.status) - WORST.indexOf(b.reading.status));
    const { operation, reading } = each[0]!;
    let { status, note } = reading;
    let evidence = reading.evidence;
    // The AI may point at a check the rules missed. That lowers a gap to "look here", and never hides a removal.
    const pointer = ai.controls.find((item) => item.controlId === controlId);
    const fromAi = Boolean(pointer) && (status === 'missing' || status === 'weakened');
    if (pointer && fromAi) {
      if (status === 'missing') status = 'partial';
      note = `${status === 'weakened' ? reading.note : 'The rules found no check.'} The AI review points at this code: ${pointer.reason}`;
      evidence = status === 'weakened' ? [...evidence, pointer.evidence] : [pointer.evidence];
    }
    const affected = each.filter((item) => item.reading.status === reading.status).map((item) => item.operation);
    return [{ controlId, control, operation, affected, each, evidence: { controlId, name: control.name, requirement: control.requirement, status, note, evidence, fromAi } satisfies ControlEvidence }];
  });
  const existing = readings.filter((item) => item.evidence.status === 'found').map((item) => item.control.name);

  const findings: FinancialThreatFinding[] = [];
  for (const { controlId, control, operation, affected, evidence } of readings) {
    if (evidence.status === 'found') continue;
    const related = threats.filter((threat) => threat.controls.includes(controlId) && affected.some((item) => threat.financialOperations.includes(item.operation)));
    const threat = related[0] ?? threats.find((item) => item.controls.includes(controlId))!;
    const forced = evidence.evidence.some((item) => item.note === 'Approval is hardcoded');
    const gone = evidence.status === 'weakened';
    const confirmed = forced || (gone && complete && !evidence.fromAi);
    const name = last(operation.function);
    findings.push({
      id: `${reportId}-fin-${controlId}`, analysisReportId: reportId, financialThreatId: threat.id, relatedThreatIds: related.map((item) => item.id).filter((id) => id !== threat.id),
      controlId, source: evidence.fromAi ? 'ai' : 'static',
      kind: confirmed ? 'defect' : 'concern',
      severity: forced ? 'critical' : gone ? control.severity : evidence.status === 'missing' ? control.severity : lower(control.severity),
      title: forced ? `${name} approves the payment for the user`
        : gone ? `${name} no longer has ${control.phrase}`
          : evidence.status === 'missing' ? `No sign of ${control.phrase} in ${name}` : `${control.phrase[0]!.toUpperCase()}${control.phrase.slice(1)} is not certain in ${name}`,
      affectedFile: operation.file, affectedFunction: operation.function, lineNumber: operation.line,
      findingDescription: `${evidence.note}${affected.length > 1 ? ` The same applies to ${affected.slice(1, 4).map((item) => last(item.function)).join(', ')}.` : ''}`,
      securityRequirement: control.requirement, abuseScenario: threat.abuseScenario,
      codeEvidence: evidence.evidence, existingControls: existing, potentialMissingControls: [control.name],
      recommendedAction: control.recommendation,
      confidence: confirmed ? 0.92 : gone ? 0.8 : evidence.status === 'missing' ? 0.65 : 0.45,
    });
  }

  const relevant = new Set(threats.map((threat) => threat.id));
  for (const [index, item] of ai.findings.entries()) {
    // One weakness is reported once. The rules win, because their evidence can be recomputed.
    if (!relevant.has(item.threatId) || findings.some((known) => known.controlId === item.controlId)) continue;
    const at = operations.find((operation) => operation.file === item.filePath) ?? operations[0]!;
    findings.push({
      id: `${reportId}-fin-ai-${index + 1}`, analysisReportId: reportId, financialThreatId: item.threatId, relatedThreatIds: [], controlId: item.controlId,
      source: 'ai', kind: item.kind, severity: item.severity, title: item.title, affectedFile: item.filePath ?? at.file, affectedFunction: at.function,
      lineNumber: item.lineNumber, findingDescription: item.description, securityRequirement: CONTROLS[item.controlId].requirement,
      abuseScenario: threatById(item.threatId)!.abuseScenario, codeEvidence: item.evidence, existingControls: existing,
      potentialMissingControls: [CONTROLS[item.controlId].name], recommendedAction: item.recommendation, confidence: item.confidence,
    });
  }
  findings.sort((a, b) => SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity) || b.confidence - a.confidence);

  const assessments = threats.map((threat): ThreatAssessment => {
    // Judged only on the operations this threat applies to.
    const mine = readings.filter((item) => threat.controls.includes(item.controlId)).flatMap((item) => {
      const worst = item.each.find(({ operation }) => threat.financialOperations.includes(operation.operation));
      if (!worst) return [];
      return [worst.reading.status === item.evidence.status || item.evidence.fromAi ? item : { ...item, evidence: { ...item.evidence, status: worst.reading.status } }];
    });
    const status = WORST.find((value) => mine.some((item) => item.evidence.status === value)) ?? 'found';
    const names = mine.filter((item) => item.evidence.status === status).map((item) => item.control.name);
    const text = `${names[0] ?? ''}${names.length > 1 ? ` and ${names.length - 1} more` : ''}`;
    const extra = findings.filter((item) => item.source === 'ai' && item.financialThreatId === threat.id);
    const severities = [...extra, ...findings.filter((item) => mine.some((reading) => reading.controlId === item.controlId && reading.evidence.status !== 'found'))].map((item) => item.severity);
    return {
      threatId: threat.id, name: threat.threatName, category: threat.threatCategory, description: threat.description, abuseScenario: threat.abuseScenario,
      status: extra.length && status === 'found' ? 'partial' : status,
      result: extra.length && status === 'found' ? extra[0]!.title : {
        weakened: `Removed or bypassed: ${text}`, missing: `Needs verification: ${text}`, partial: `Not enough evidence: ${text}`, found: 'No issue found in the code that was read',
      }[status],
      severity: SEVERITY.find((level) => severities.includes(level)) ?? 'info',
      controlIds: mine.map((item) => item.controlId),
      fromAi: extra.length > 0 && status === 'found',
    };
  }).sort((a, b) => SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity));

  const tests = recommendTests(graph, readings.map((item) => ({ evidence: item.evidence, operations: item.affected })), findings, executed);
  return {
    status: 'analysed', operations, threats: assessments, controls: readings.map((item) => item.evidence), findings, tests,
    note: `Checked ${readings.length} controls against ${operations.length} financial ${operations.length === 1 ? 'operation' : 'operations'}.`,
  };
}

/** The same findings in the shape the rest of the report uses. */
export function toDrafts(analysis: FinancialAnalysis): DraftFinding[] {
  return analysis.findings.map((item) => ({
    category: 'financial', kind: item.kind, source: item.source, severity: item.severity, title: item.title,
    description: `${item.findingDescription} ${item.abuseScenario}`, filePath: item.affectedFile, lineNumber: item.lineNumber,
    recommendation: item.recommendedAction, confidence: item.confidence, evidence: item.codeEvidence, financialFindingId: item.id,
  }));
}
