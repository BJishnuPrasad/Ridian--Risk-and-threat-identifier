import { randomUUID } from 'node:crypto';
import { Queue } from '@forge/events';
import Resolver from '@forge/resolver';
import { parseUnifiedDiff, toChangedFile } from '../analysis/diff';
import { assertPrNumber, assertSlug } from '../clients/bitbucket';
import { collectPullRequests } from '../clients/pullRequests';
import { initialStages, issueKeysOf } from '../pipeline/run';
import { connectedBitbucket, jiraAsUser } from '../platform';
import { RidianError, attempt } from '../shared/errors';
import { redactRequirement } from '../storage/redact';
import type { AnalysisJob, ConnectionStatus, PullRequestPreview, PullRequestState } from '../shared/types';
import { deleteReport, isReportId, listSummaries, readJob, readReport, writeJob } from '../storage/reports';
import { readSettings, readToken } from '../storage/settings';
import { defineSettings } from './admin';

export interface AnalysisEvent {
  jobId: string;
  repoSlug: string;
  prNumber: number;
}

const queue = new Queue({ key: 'analysis-queue' });
const resolver = new Resolver();
defineSettings(resolver);

const STATES: PullRequestState[] = ['OPEN', 'MERGED', 'DECLINED'];

const requireId = (value: unknown): string => {
  if (isReportId(value)) return value;
  throw new RidianError('INVALID_INPUT', 'That analysis ID is not valid.');
};

resolver.define('getConnection', () => attempt('getConnection', async (): Promise<ConnectionStatus> => {
  const [settings, token, isAdmin] = await Promise.all([readSettings(), readToken(), jiraAsUser().isAdmin().catch(() => false)]);
  return { configured: Boolean(settings && token), workspace: settings?.workspace ?? null, aiEnabled: settings?.aiEnabled ?? true, isAdmin };
}));

resolver.define('listPullRequests', ({ payload }) => attempt('listPullRequests', async () => {
  const state = STATES.find((item) => item === payload?.state) ?? 'OPEN';
  return collectPullRequests(await connectedBitbucket(), payload?.repoSlug ? assertSlug(payload.repoSlug) : null, state);
}));

resolver.define('previewPullRequest', ({ payload }) => attempt('previewPullRequest', async (): Promise<PullRequestPreview> => {
  const slug = assertSlug(payload?.repoSlug);
  const number = assertPrNumber(payload?.prNumber);
  const bitbucket = await connectedBitbucket();
  const [pullRequest, diff, commitCount] = await Promise.all([
    bitbucket.getPullRequest(slug, number),
    bitbucket.getDiff(slug, number),
    bitbucket.getCommitCount(slug, number),
  ]);
  const { requirement, note } = await jiraAsUser().findRequirement(issueKeysOf(pullRequest));
  pullRequest.jiraIssueId = requirement?.key ?? null;
  return { pullRequest, changedFiles: parseUnifiedDiff(diff).map(toChangedFile), commitCount, requirement, requirementNote: note };
}));

resolver.define('startAnalysis', ({ payload }) => attempt('startAnalysis', async (): Promise<AnalysisJob> => {
  const repoSlug = assertSlug(payload?.repoSlug);
  const prNumber = assertPrNumber(payload?.prNumber);
  const bitbucket = await connectedBitbucket();
  const job: AnalysisJob = {
    id: randomUUID(), workspace: bitbucket.workspace, repoSlug, prNumber,
    status: 'queued', stages: initialStages(), reportId: null, error: null, updatedAt: new Date().toISOString(),
  };
  await writeJob(job);
  const body: AnalysisEvent = { jobId: job.id, repoSlug, prNumber };
  await queue.push({ body: { ...body }, concurrency: { key: 'ridian-analysis', limit: 4 } });
  return job;
}));

resolver.define('getJob', ({ payload }) => attempt('getJob', async () => {
  const job = await readJob(requireId(payload?.jobId));
  if (!job) throw new RidianError('JOB_NOT_FOUND', 'That analysis could not be found.');
  return job;
}));

resolver.define('getReport', ({ payload }) => attempt('getReport', async () => {
  const report = await readReport(requireId(payload?.reportId));
  if (!report) throw new RidianError('REPORT_NOT_FOUND', 'That report could not be found.', 'It may have been deleted by an admin.');
  if (report.requirement && !(await jiraAsUser().canView(report.requirement.key))) return redactRequirement(report);
  return report;
}));

resolver.define('listReports', () => attempt('listReports', () => listSummaries()));

resolver.define('deleteReport', ({ payload }) => attempt('deleteReport', async () => {
  if (!(await jiraAsUser().isAdmin())) throw new RidianError('ADMIN_ONLY', 'Only Jira admins can delete saved analyses.');
  await deleteReport(requireId(payload?.reportId));
  return true;
}));

export const handler = resolver.getDefinitions();
