import type { AnalysisReport } from '../shared/types';

/** Withholds everything derived from a Jira issue the current user is not allowed to open. */
export function redactRequirement(report: AnalysisReport): AnalysisReport {
  const hidden = 'You do not have access to the linked Jira issue, so its details are hidden.';
  return {
    ...report,
    requirementRedacted: true,
    requirement: null,
    requirementNote: hidden,
    summary: hidden,
    requirementAnalysis: { ...report.requirementAnalysis, summary: hidden, criteria: [], trace: [] },
    findings: report.findings.filter((finding) => finding.source !== 'ai' && finding.category !== 'requirement'),
    recommendations: ['Ask someone who can see the linked Jira issue to go through this report with you.'],
    tests: { ...report.tests, missing: report.tests.missing.filter((item) => item.source !== 'ai') },
    financial: {
      ...report.financial,
      findings: report.financial.findings.filter((finding) => finding.source !== 'ai'),
      controls: report.financial.controls.map((control) => (control.fromAi ? { ...control, note: hidden, evidence: [] } : control)),
      threats: report.financial.threats.map((threat) => (threat.fromAi ? { ...threat, result: 'Needs verification' } : threat)),
    },
    risk: {
      ...report.risk,
      factors: report.risk.factors.map((factor) => (['requirement', 'security', 'complexity', 'financial'].includes(factor.key) ? { ...factor, reasons: [hidden] } : factor)),
    },
  };
}
