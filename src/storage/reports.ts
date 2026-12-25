import kvs, { WhereConditions } from '@forge/kvs';
import type { AnalysisJob, AnalysisReport, ReportSummary } from '../shared/types';

/** Forge KVS rejects values over 240 KiB, so reports are kept under this. */
const MAX_REPORT_BYTES = 220_000;
const ID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/;
const JOB_STALE_MS = 16 * 60_000;

export const isReportId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);

const reportKey = (id: string) => `report:${id}`;
const jobKey = (id: string) => `job:${id}`;
/** Keys are listed in ascending order, so time is inverted to read the newest reports first. */
const summaryKey = (report: { id: string; createdAt: string }) =>
  `summary:${String(9_999_999_999_999 - Date.parse(report.createdAt)).padStart(13, '0')}:${report.id}`;
const sizeOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

/** Drops the least useful detail first. What was dropped is stated in the report. */
export function fitReport(report: AnalysisReport): AnalysisReport {
  if (sizeOf(report) <= MAX_REPORT_BYTES) return report;
  const trimmed: AnalysisReport = {
    ...report,
    limitations: [...report.limitations, 'This report was too large to store in full, so some lists were shortened.'],
    pullRequest: { ...report.pullRequest, description: report.pullRequest.description.slice(0, 1500) },
    requirement: report.requirement && { ...report.requirement, description: report.requirement.description.slice(0, 2500) },
    changedFiles: report.changedFiles.slice(0, 80),
    changedSymbols: report.changedSymbols.slice(0, 60),
    dependencies: { ...report.dependencies, edges: report.dependencies.edges.slice(0, 120) },
    tests: { ...report.tests, testFiles: report.tests.testFiles.slice(0, 40), coverage: report.tests.coverage.slice(0, 40), missing: report.tests.missing.slice(0, 40) },
  };
  while (sizeOf(trimmed) > MAX_REPORT_BYTES && trimmed.findings.length > 10) trimmed.findings = trimmed.findings.slice(0, -5);
  return trimmed;
}

export function summarise(report: AnalysisReport): ReportSummary {
  const { financial } = report;
  // Summaries are shown without a Jira access check, so nothing the AI wrote goes in here.
  const rules = financial.findings.filter((finding) => finding.source === 'static');
  return {
    id: report.id,
    createdAt: report.createdAt,
    workspace: report.pullRequest.workspace,
    repositorySlug: report.pullRequest.repositorySlug,
    repositoryName: report.pullRequest.repositoryName,
    prNumber: report.pullRequest.prNumber,
    prTitle: report.pullRequest.title,
    jiraIssueId: report.pullRequest.jiraIssueId,
    riskScore: report.riskScore,
    riskLevel: report.riskLevel,
    findingCount: report.findings.length,
    // Requirement findings can repeat text from the Jira issue, so they stay out as well.
    headline: report.findings.find((finding) => finding.source === 'static' && finding.category !== 'requirement')?.title ?? null,
    status: report.ai.status === 'completed' ? 'analysed' : 'analysed_without_ai',
    financial: {
      relevant: financial.status === 'analysed',
      weaknesses: financial.findings.length,
      severity: financial.findings[0]?.severity ?? null,
      headline: rules[0]?.title ?? null,
      contribution: report.risk.factors.find((factor) => factor.key === 'financial')?.contribution ?? 0,
    },
  };
}

export async function saveReport(report: AnalysisReport): Promise<void> {
  const fitted = fitReport(report);
  await kvs.set(reportKey(fitted.id), fitted);
  // Written second, so the list never points at a report that does not exist.
  await kvs.set(summaryKey(fitted), summarise(fitted));
}

export async function readReport(id: string): Promise<AnalysisReport | null> {
  return (await kvs.get<AnalysisReport>(reportKey(id))) ?? null;
}

export async function listSummaries(max = 300): Promise<ReportSummary[]> {
  const out: ReportSummary[] = [];
  let cursor: string | undefined;
  do {
    let query = kvs.query().where('key', WhereConditions.beginsWith('summary:')).limit(100);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany<ReportSummary>();
    out.push(...page.results.map((item) => item.value));
    cursor = page.nextCursor;
  } while (cursor && out.length < max);
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, max);
}

export async function deleteReport(id: string): Promise<void> {
  const report = await readReport(id);
  if (!report) return;
  await kvs.delete(summaryKey(report));
  await kvs.delete(reportKey(id));
  await kvs.delete(jobKey(id));
}

export async function writeJob(job: AnalysisJob): Promise<void> {
  await kvs.set(jobKey(job.id), { ...job, updatedAt: new Date().toISOString() });
}

export async function readJob(id: string): Promise<AnalysisJob | null> {
  const job = await kvs.get<AnalysisJob>(jobKey(id));
  if (!job) return null;
  const active = job.status === 'queued' || job.status === 'running';
  if (active && Date.now() - Date.parse(job.updatedAt) > JOB_STALE_MS) {
    return {
      ...job, status: 'failed',
      error: { code: 'JOB_STALLED', message: 'The analysis stopped before it finished.', hint: 'Run it again. Very large repositories can go over the time limit.', retryable: true },
    };
  }
  return job;
}
