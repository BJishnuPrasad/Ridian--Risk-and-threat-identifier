import { invoke, router } from '@forge/bridge';
import type {
  AdminSettings, AnalysisJob, AnalysisReport, AppError, ConnectionStatus, PullRequestList,
  PullRequestPreview, PullRequestState, ReportSummary, Result,
} from '../../../src/shared/types';

export class ApiError extends Error {
  constructor(readonly detail: AppError) {
    super(detail.message);
  }
}

async function call<T>(name: string, payload?: Record<string, unknown>): Promise<T> {
  let result: Result<T>;
  try {
    result = (await invoke(name, payload)) as Result<T>;
  } catch {
    throw new ApiError({ code: 'NO_REPLY', message: 'Ridian did not answer.', hint: 'Check your connection, then try again.', retryable: true });
  }
  if (!result.ok) throw new ApiError(result.error);
  return result.data;
}

export const api = {
  connection: () => call<ConnectionStatus>('getConnection'),
  pullRequests: (repoSlug: string | null, state: PullRequestState) => call<PullRequestList>('listPullRequests', { repoSlug, state }),
  preview: (repoSlug: string, prNumber: number) => call<PullRequestPreview>('previewPullRequest', { repoSlug, prNumber }),
  start: (repoSlug: string, prNumber: number) => call<AnalysisJob>('startAnalysis', { repoSlug, prNumber }),
  job: (jobId: string) => call<AnalysisJob>('getJob', { jobId }),
  report: (reportId: string) => call<AnalysisReport>('getReport', { reportId }),
  reports: () => call<ReportSummary[]>('listReports'),
  remove: (reportId: string) => call<boolean>('deleteReport', { reportId }),
  settings: () => call<AdminSettings>('getSettings'),
  saveSettings: (payload: { workspace: string; token: string; allowedRepos: string[]; aiEnabled: boolean; model: string }) =>
    call<{ settings: AdminSettings; repositoryCount: number }>('saveSettings', payload),
  disconnect: () => call<AdminSettings>('disconnect'),
};

/** Opens a Jira path or an https address in a new tab. */
export function openLink(url: string): void {
  if (url.startsWith('/browse/') || url.startsWith('https://')) void router.open(url);
}
