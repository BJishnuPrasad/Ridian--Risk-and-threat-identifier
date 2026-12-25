import { CONTROLS, OPERATIONS } from '../financial/financialThreatKnowledgeBase';
import type {
  ChangedFile, ChangedSymbol, DependencyImpact, FinancialAnalysis, ReviewFinding, RequirementAnalysis, RiskAssessment,
  RiskFactor, RiskFactorKey, RiskLevel, Severity, TestAnalysis,
} from '../shared/types';
import { isTestFile } from './python/graph';

/**
 * The risk score is arithmetic on facts gathered earlier. No model output is used as a score.
 * AI findings can only affect the requirement, security and financial factors, through their validated severity.
 * One weakness counts in one factor: when a requirement or security finding is about the same control as
 * a financial finding, only the financial factor scores it.
 */

export const WEIGHTS: Record<RiskFactorKey, { label: string; weight: number }> = {
  complexity: { label: 'Code complexity', weight: 12 },
  criticality: { label: 'File criticality', weight: 15 },
  dependency: { label: 'Dependency impact', weight: 15 },
  requirement: { label: 'Requirement mismatches', weight: 15 },
  tests: { label: 'Test adequacy', weight: 12 },
  security: { label: 'General security', weight: 11 },
  financial: { label: 'Financial threat exposure', weight: 20 },
};

export function riskLevel(score: number): RiskLevel {
  if (score >= 80) return 'critical';
  if (score >= 60) return 'high';
  if (score >= 30) return 'medium';
  return 'low';
}

const SEVERITY_POINTS: Record<Severity, number> = { critical: 100, high: 85, medium: 55, low: 25, info: 0 };
const KIND_FACTOR = { defect: 1, concern: 0.9, suggestion: 0.25 } as const;

const CRITICALITY: { pattern: RegExp; score: number; label: string }[] = [
  { pattern: /auth|login|password|session|token|permission|crypto|secret|oauth|otp|identity/i, score: 95, label: 'authentication or access control' },
  { pattern: /payment|billing|refund|invoice|ledger|transaction|transfer|payout|checkout|(?:^|[/_])(?:upi|qr|vpa|beneficiary)/i, score: 95, label: 'payments' },
  { pattern: /migration|schema|models?(?:\.py$|\/)|database/i, score: 75, label: 'stored data' },
  { pattern: /(?:^|\/)(?:api|routes?|views?|endpoints?|handlers?)|_(?:api|routes?|views?)\.py$/i, score: 65, label: 'a public interface' },
  { pattern: /config|settings|\.env|dockerfile|pipelines?\.ya?ml|terraform|\.tf$/i, score: 60, label: 'configuration or deployment' },
];
const HARMLESS = /\.(?:md|rst|txt|png|jpe?g|svg|gif)$|(?:^|\/)docs?\/|^LICENSE/i;

const clamp = (value: number) => Math.round(Math.max(0, Math.min(100, value)));
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function fileCriticality(path: string): { score: number; label: string } {
  if (HARMLESS.test(path)) return { score: 0, label: 'documentation or assets' };
  if (isTestFile(path) || /(?:^|\/)tests?\//.test(path)) return { score: 5, label: 'tests' };
  return CRITICALITY.find((entry) => entry.pattern.test(path)) ?? { score: 35, label: 'application code' };
}

/** The worst finding sets the level, and further ones add a little. */
function scoreFindings(findings: ReviewFinding[]): number {
  const points = findings
    .map((finding) => SEVERITY_POINTS[finding.severity] * KIND_FACTOR[finding.kind] * (0.5 + finding.confidence / 2))
    .sort((a, b) => b - a);
  return clamp((points[0] ?? 0) + points.slice(1).reduce((sum, value) => sum + value * 0.15, 0));
}

export interface RiskInput {
  files: ChangedFile[];
  symbols: ChangedSymbol[];
  impact: DependencyImpact;
  requirement: RequirementAnalysis;
  tests: TestAnalysis;
  findings: ReviewFinding[];
  financial: FinancialAnalysis;
}

type Assessed = { score: number | null; reasons: string[] };

function assessComplexity({ files, symbols, impact }: RiskInput): Assessed {
  const churn = files.reduce((sum, file) => sum + file.linesAdded + file.linesRemoved, 0);
  const fns = symbols.filter((symbol) => symbol.kind === 'function' && symbol.change !== 'removed' && !isTestFile(symbol.file));
  const reasons = [`${count(churn, 'line')} changed in ${count(files.length, 'file')}`];
  const size = Math.min(35, churn / 10);
  if (!fns.length) {
    if (impact.status === 'unavailable') reasons.push('Only change size was measured, because there is no Python code to parse');
    return { score: clamp(size), reasons };
  }
  const worst = fns.reduce((a, b) => (b.complexity > a.complexity ? b : a));
  const growth = fns.reduce((sum, fn) => sum + Math.max(0, fn.complexity - (fn.previousComplexity ?? 1)), 0);
  reasons.push(`Most complex changed function is ${worst.name}, with ${count(worst.complexity, 'path')} through it`);
  if (growth) reasons.push(`Changed functions gained ${count(growth, 'branch', 'branches')}`);
  return { score: clamp(size + Math.min(45, (worst.complexity - 1) * 5) + Math.min(20, growth * 4)), reasons };
}

function assessCriticality({ files }: RiskInput): Assessed {
  if (!files.length) return { score: null, reasons: ['No changed files to assess'] };
  const rated = files.map((file) => ({ file, ...fileCriticality(file.path) })).sort((a, b) => b.score - a.score);
  const top = rated[0]!;
  return {
    score: top.score,
    reasons: rated.filter((item) => item.score === top.score).slice(0, 3).map((item) => `${item.file.path} looks like ${item.label}`),
  };
}

function assessDependency({ impact, findings }: RiskInput): Assessed {
  if (impact.status === 'unavailable') return { score: null, reasons: [impact.note] };
  const users = impact.nodes.filter((node) => node.usesChangedSymbol && !node.isTest && node.state !== 'modified');
  const broken = findings.filter((finding) => finding.category === 'dependency' && finding.kind === 'defect');
  const reasons: string[] = [];
  if (broken.length) reasons.push(`${count(broken.length, 'reference')} broken by this change`);
  if (users.length) reasons.push(`${users.map((node) => node.label).slice(0, 4).join(', ')} ${users.length === 1 ? 'calls' : 'call'} changed code`);
  if (impact.directCount) reasons.push(`${count(impact.directCount, 'direct dependent')}`);
  if (impact.indirectCount) reasons.push(`${count(impact.indirectCount, 'indirect dependent')}`);
  if (impact.unverifiedCount) reasons.push(`${count(impact.unverifiedCount, 'unverified link')}, not counted`);
  if (!reasons.length) reasons.push('No other module refers to the changed files');
  const raw = users.length * 25 + impact.directCount * 12 + impact.indirectCount * 8;
  return { score: clamp(broken.length ? Math.max(90, raw) : raw), reasons };
}

/** Requirement and security findings that describe a weakness the financial factor already scores. */
export function countedAsFinancial({ findings, financial }: Pick<RiskInput, 'findings' | 'financial'>): Set<string> {
  const files = new Set(financial.operations.map((item) => item.file));
  const controls = financial.findings.map((item) => CONTROLS[item.controlId]);
  return new Set(findings.filter((finding) => {
    if (finding.category !== 'requirement' && finding.category !== 'security') return false;
    if (finding.filePath && !files.has(finding.filePath)) return false;
    const text = [finding.title, finding.description, ...finding.evidence.map((item) => item.snippet)].join('\n');
    return controls.some((control) => control.call.test(text) || control.mention.test(text));
  }).map((finding) => finding.id));
}

const COUNTED_ELSEWHERE = 'Already counted under financial threat exposure';

function assessRequirement(input: RiskInput): Assessed {
  const { requirement, findings } = input;
  if (requirement.status === 'unavailable') return { score: null, reasons: [requirement.summary] };
  const elsewhere = countedAsFinancial(input);
  const all = findings.filter((finding) => finding.category === 'requirement');
  const relevant = all.filter((finding) => !elsewhere.has(finding.id));
  if (all.length && !relevant.length) return { score: 0, reasons: all.slice(0, 3).map((finding) => `${COUNTED_ELSEWHERE}: ${finding.title}`) };
  if (relevant.length) return { score: scoreFindings(relevant), reasons: relevant.slice(0, 3).map((finding) => finding.title) };
  if (requirement.basis !== 'ai' || requirement.status === 'insufficient_evidence') {
    return { score: null, reasons: ['There was not enough evidence to compare the change with the requirement'] };
  }
  return { score: 0, reasons: ['No mismatch found between the change and the requirement'] };
}

function assessTests({ tests }: RiskInput): Assessed {
  if (tests.status === 'unavailable') return { score: null, reasons: [tests.note] };
  if (tests.status === 'not_applicable') return { score: tests.execution.status === 'failed' ? 80 : 0, reasons: [tests.note] };
  const points = { none: 100, file_detected: 90, associated: 40, executed_passed: 10, executed_failed: 100 };
  const base = tests.coverage.reduce((sum, item) => sum + points[item.level], 0) / tests.coverage.length;
  const gaps = tests.missing.filter((item) => item.source === 'static').length;
  const reasons = [tests.note];
  if (gaps) reasons.push(`${count(gaps, 'untested scenario')} found by static analysis`);
  reasons.push(tests.execution.note);
  const score = base + Math.min(20, gaps * 5);
  return { score: clamp(tests.execution.status === 'failed' ? Math.max(85, score) : score), reasons };
}

/** The operation adds a little by itself. The weaknesses found on it make up the rest. */
function assessFinancial({ financial, findings }: RiskInput): Assessed {
  if (financial.status === 'unavailable') return { score: null, reasons: [financial.note] };
  if (financial.status === 'not_relevant') return { score: 0, reasons: [financial.note] };
  const top = financial.operations.reduce((a, b) => (OPERATIONS[b.operation].sensitivity > OPERATIONS[a.operation].sensitivity ? b : a));
  const relevant = findings.filter((finding) => finding.category === 'financial');
  const reasons = [`${OPERATIONS[top.operation].label} is affected, in ${top.function}`];
  reasons.push(...(relevant.length ? relevant.slice(0, 3).map((finding) => finding.title) : ['Every control that was checked is in place']));
  return { score: Math.max(OPERATIONS[top.operation].sensitivity, scoreFindings(relevant)), reasons };
}

function assessSecurity(input: RiskInput): Assessed {
  const elsewhere = countedAsFinancial(input);
  const all = input.findings.filter((finding) => finding.category === 'security');
  const relevant = all.filter((finding) => !elsewhere.has(finding.id));
  if (all.length && !relevant.length) return { score: 0, reasons: all.slice(0, 3).map((finding) => `${COUNTED_ELSEWHERE}: ${finding.title}`) };
  return relevant.length
    ? { score: scoreFindings(relevant), reasons: relevant.slice(0, 3).map((finding) => finding.title) }
    : { score: 0, reasons: ['No security-sensitive pattern in the added lines'] };
}

/**
 * Factors that could not be assessed are left out and the other weights are scaled up to match, so
 * missing information never looks like safety. A confirmed critical defect sets a floor of 80, and
 * a confirmed high one a floor of 60: a small change that will crash is still a dangerous change.
 */
export function assessRisk(input: RiskInput): RiskAssessment {
  const assessed: Record<RiskFactorKey, Assessed> = {
    complexity: assessComplexity(input),
    criticality: assessCriticality(input),
    dependency: assessDependency(input),
    requirement: assessRequirement(input),
    tests: assessTests(input),
    security: assessSecurity(input),
    financial: assessFinancial(input),
  };
  const keys = Object.keys(WEIGHTS) as RiskFactorKey[];
  const total = keys.reduce((sum, key) => sum + (assessed[key].score === null ? 0 : WEIGHTS[key].weight), 0);
  const factors: RiskFactor[] = keys.map((key) => {
    const { score, reasons } = assessed[key];
    const contribution = score === null || !total ? 0 : (score * WEIGHTS[key].weight) / total;
    return { key, ...WEIGHTS[key], score, contribution: Math.round(contribution * 10) / 10, reasons };
  });
  const weighted = clamp(factors.reduce((sum, factor) => sum + (factor.score === null || !total ? 0 : (factor.score * factor.weight) / total), 0));
  const floor = floorFor(input.findings);
  const score = Math.max(weighted, floor.score);
  return { score, level: riskLevel(score), factors, assessedWeight: total / 100, weightedScore: weighted, floorReason: score > weighted ? floor.reason : null };
}

function floorFor(findings: ReviewFinding[]): { score: number; reason: string | null } {
  const defects = findings.filter((finding) => finding.kind === 'defect' && finding.source === 'static');
  const critical = defects.find((finding) => finding.severity === 'critical');
  if (critical) return { score: 80, reason: `Raised to 80 because of a confirmed critical defect: ${critical.title}` };
  const high = defects.find((finding) => finding.severity === 'high');
  return high ? { score: 60, reason: `Raised to 60 because of a confirmed high-severity defect: ${high.title}` } : { score: 0, reason: null };
}

export function recommendActions(input: RiskInput, risk: RiskAssessment, limitations: string[]): string[] {
  const { findings, tests, impact, requirement } = input;
  const actions: string[] = [];
  const defects = findings.filter((finding) => finding.kind === 'defect');
  if (defects.length) actions.push(`Fix before merging: ${defects.slice(0, 3).map((finding) => finding.title).join('; ')}.`);
  for (const finding of findings) {
    if (actions.length >= 4) break;
    if (finding.kind === 'concern' && ['critical', 'high'].includes(finding.severity)) actions.push(finding.recommendation);
  }
  if (requirement.status !== 'unavailable') {
    const trace = findings.find((finding) => finding.category === 'requirement' && finding.severity === 'medium');
    if (trace && actions.length < 5) actions.push(trace.recommendation);
  }
  const untested = tests.missing.filter((item) => item.source === 'static').map((item) => item.suggestedTest);
  if (untested.length) actions.push(`Ask for tests such as ${untested.slice(0, 3).join(', ')}.`);
  const security = input.financial.tests.filter((item) => item.implementationStatus === 'suggested' && item.priority === 'high').map((item) => item.testName);
  if (security.length) actions.push(`Ask for security tests such as ${security.slice(0, 3).join(', ')}.`);
  const callers = impact.nodes.filter((node) => node.usesChangedSymbol && !node.isTest && node.state === 'direct');
  if (callers.length) actions.push(`Check that ${callers.slice(0, 3).map((node) => node.label).join(', ')} still ${callers.length === 1 ? 'works' : 'work'} with the new behaviour.`);
  if (risk.level === 'high' || risk.level === 'critical') actions.push('Ask for a second reviewer who knows this area.');
  if (!actions.length) actions.push(limitations.length ? 'No blocking problem found. Read the limits of this analysis before approving.' : 'No blocking problem found. Review as usual.');
  return [...new Set(actions)].slice(0, 7);
}
