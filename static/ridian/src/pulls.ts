import type { ConnectionStatus, PullRequestList, ReportSummary, RiskLevel } from '../../../src/shared/types';
import type { Loadable } from './hooks';

export type Go = (path: string) => void;

/** One pull request with its newest report, if it has one. */
export interface Row {
  key: string;
  repoSlug: string;
  prNumber: number;
  title: string;
  author: string;
  updatedAt: string;
  report: ReportSummary | null;
}

export interface Workspace {
  connection: ConnectionStatus;
  pulls: Loadable<PullRequestList>;
  reports: Loadable<ReportSummary[]>;
}

export const LEVELS: RiskLevel[] = ['critical', 'high', 'medium', 'low'];
export const pullPath = (repoSlug: string, prNumber: number) => `/pull/${encodeURIComponent(repoSlug)}/${prNumber}`;
export const needsFix = (row: Row) => row.report?.riskLevel === 'critical' || row.report?.riskLevel === 'high';

/** The most serious finding, in one line. */
export function mainPoint(report: ReportSummary): string {
  return report.headline ?? (report.findingCount ? 'Open the report for details' : 'Nothing found');
}

export function joinReports(pulls: PullRequestList['items'], reports: ReportSummary[], workspace: string | null): Row[] {
  const newest = new Map<string, ReportSummary>();
  for (const report of reports) {
    const key = `${report.repositorySlug}#${report.prNumber}`;
    if (report.workspace === workspace && !newest.has(key)) newest.set(key, report);
  }
  return pulls.map((item) => {
    const key = `${item.repoSlug}#${item.prNumber}`;
    return { key, repoSlug: item.repoSlug, prNumber: item.prNumber, title: item.title, author: item.author, updatedAt: item.updatedAt, report: newest.get(key) ?? null };
  });
}

/** The issue key, unless the title already shows it. */
export const issueNote = (title: string, key: string | null | undefined) => (key && !title.includes(key) ? key : null);

export type LinkResult = { repoSlug: string; prNumber: number } | { problem: string } | null;

/** Reads a Bitbucket pull request address. Returns null for text that is not a link. */
export function readLink(text: string, workspace: string | null): LinkResult {
  const value = text.trim();
  if (!/^(https?:\/\/)?(www\.)?bitbucket\.org\//i.test(value)) return /^https?:\/\//i.test(value) ? { problem: 'That is not a Bitbucket Cloud address.' } : null;
  const match = /bitbucket\.org\/([\w-]+)\/([\w.-]+)\/pull-requests\/(\d{1,9})(?:[/?#]|$)/i.exec(value);
  if (!match) return { problem: 'That address does not point to a pull request.' };
  if (match[1]!.toLowerCase() !== workspace?.toLowerCase()) return { problem: `That pull request is in ${match[1]}. Ridian is connected to ${workspace}.` };
  return { repoSlug: match[2]!, prNumber: Number(match[3]) };
}
