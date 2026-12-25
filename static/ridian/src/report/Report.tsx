import type { ReactNode } from 'react';
import { useState } from 'react';
import type { AnalysisReport } from '../../../../src/shared/types';
import { api, openLink } from '../api';
import { useLoad } from '../hooks';
import { Crumb } from '../pages/Pull';
import { type Go, pullPath } from '../pulls';
import { ErrorNote, Icon, Loading, Message, PageHead, Score, copyText } from '../ui';
import { DependenciesTab } from './Dependencies';
import { FinancialTab } from './Financial';
import { FindingsTab } from './Findings';
import { Overview, reportAsText } from './Overview';
import { RequirementTab } from './Requirement';
import { SecurityTestsTab } from './SecurityTests';

const TABS: { key: string; label: string; size?: (report: AnalysisReport) => number; body: (report: AnalysisReport, go: Go) => ReactNode }[] = [
  { key: 'overview', label: 'Overview', body: (report, go) => <Overview report={report} go={go} /> },
  { key: 'findings', label: 'Findings', size: (report) => report.findings.length, body: (report) => <FindingsTab report={report} /> },
  { key: 'financial', label: 'Financial threats', size: (report) => report.financial.threats.filter((threat) => threat.status !== 'found').length, body: (report) => <FinancialTab report={report} /> },
  { key: 'tests', label: 'Security tests', size: (report) => report.financial.tests.filter((test) => test.implementationStatus === 'suggested' && test.priority !== 'low').length, body: (report) => <SecurityTestsTab report={report} /> },
  { key: 'dependencies', label: 'Dependencies', body: (report) => <DependenciesTab report={report} /> },
  { key: 'requirement', label: 'Requirement and tests', body: (report) => <RequirementTab report={report} /> },
];

export function ReportPage({ reportId, tab, go }: { reportId: string; tab: string | undefined; go: Go }) {
  const { data: report, error, reload } = useLoad(reportId ? () => api.report(reportId) : null, [reportId]);
  const [copied, setCopied] = useState<string | null>(null);
  if (!reportId || ['REPORT_NOT_FOUND', 'INVALID_INPUT'].includes(error?.code ?? '')) return <Message title="This report no longer exists" actions={<button type="button" className="button primary" onClick={() => go('/history')}>Open history</button>}><p>A Jira admin may have deleted it. You can analyse the pull request again.</p></Message>;
  if (error) return <><PageHead title="Report" /><ErrorNote error={error} onRetry={reload} /></>;
  if (!report) return <Loading label="Loading the report" />;
  const { pullRequest: pr } = report;
  const active = TABS.find((item) => item.key === tab) ?? TABS[0]!;
  const crumb = `${pr.repositorySlug} #${pr.prNumber}${report.requirement ? `, ${report.requirement.key}` : ''}`;
  const copy = async () => {
    setCopied((await copyText(reportAsText(report))) ? 'Copied' : 'Could not copy');
    setTimeout(() => setCopied(null), 2500);
  };
  return (
    <>
      <PageHead crumb={<Crumb go={go}>{crumb}</Crumb>} title={pr.title}>
        <Score level={report.riskLevel} score={report.riskScore} />
        <button type="button" className="button" onClick={() => openLink(pr.url)}>Bitbucket<Icon name="external" /></button>
        {active.key === 'overview' && (
          <>
            <button type="button" className="button" onClick={copy}><span aria-live="polite">{copied ?? 'Copy report'}</span></button>
            <button type="button" className="button" onClick={() => go(pullPath(pr.repositorySlug, pr.prNumber))}>Analyse again</button>
          </>
        )}
      </PageHead>
      <nav className="tabs" aria-label="Report">
        {TABS.map((item) => {
          const size = item.size?.(report);
          const path = `/report/${report.id}/${item.key}`;
          return <a key={item.key} href={`#${path}`} aria-current={item === active ? 'page' : undefined} onClick={(event) => { event.preventDefault(); go(path); }}>{item.label}{size ? <small>{size}</small> : null}</a>;
        })}
      </nav>
      {active.body(report, go)}
    </>
  );
}
