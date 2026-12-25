import { type MouseEvent, useMemo, useState } from 'react';
import { api, openLink } from '../api';
import { useLoad } from '../hooks';
import { type Go, type Row, type Workspace, issueNote, joinReports, mainPoint, needsFix, pullPath } from '../pulls';
import { Badge, ErrorNote, Filters, Icon, Loading, Message, Note, PageHead, Panel, Score, Strip, formatDate, levelName } from '../ui';

type Filter = 'all' | 'fix' | 'medium' | 'low' | 'new';

function Preview({ row, go }: { row: Row; go: Go }) {
  const { report: summary } = row;
  const { data: report, error, reload } = useLoad(summary ? () => api.report(summary.id) : null, [summary?.id]);
  const threats = report?.financial.threats.filter((threat) => threat.status !== 'found').slice(0, 3) ?? [];
  return (
    <Panel className="preview">
      <div className="muted small">{row.repoSlug} #{row.prNumber}{issueNote(row.title, summary?.jiraIssueId) && `, ${summary!.jiraIssueId}`}</div>
      <h2>{row.title}</h2>
      {!summary && (
        <>
          <p>Ridian has not analysed this pull request yet.</p>
          <p className="muted">Opened by {row.author}, updated {formatDate(row.updatedAt)}.</p>
          <div className="actions"><button type="button" className="button primary" onClick={() => go(pullPath(row.repoSlug, row.prNumber))}>Review</button></div>
        </>
      )}
      {summary && (
        <>
          <div className="big"><strong>{summary.riskScore}</strong><Badge level={summary.riskLevel}>{levelName(summary.riskLevel)} risk</Badge></div>
          {error && <ErrorNote error={error} onRetry={reload} />}
          {!report && !error && <Loading label="Loading the report" />}
          {report && (
            <>
              <p className="clamp">{report.summary}</p>
              {report.recommendations.length > 0 && <><h3>Recommended actions</h3><ol className="steps">{report.recommendations.slice(0, 3).map((item) => <li key={item}>{item}</li>)}</ol></>}
              {threats.length > 0 && <><h3>Financial threats</h3><ul className="pairs">{threats.map((threat) => <li key={threat.threatId}><span>{threat.name}</span><Badge level={threat.severity} /></li>)}</ul></>}
            </>
          )}
          {row.updatedAt > summary.createdAt && <p className="muted small">Updated in Bitbucket since this analysis.</p>}
          <div className="actions">
            <button type="button" className="button primary" onClick={() => go(`/report/${summary.id}`)}>Open report</button>
            {report && <button type="button" className="button" onClick={() => openLink(report.pullRequest.url)}>Bitbucket<Icon name="external" /></button>}
          </div>
        </>
      )}
    </Panel>
  );
}

export function HomePage({ workspace, go, onNew }: { workspace: Workspace; go: Go; onNew: () => void }) {
  const { pulls, reports, connection } = workspace;
  const [filter, setFilter] = useState<Filter>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const rows = useMemo(() => joinReports(pulls.data?.items ?? [], reports.data ?? [], connection.workspace)
    .sort((a, b) => (b.report?.riskScore ?? -1) - (a.report?.riskScore ?? -1)), [pulls.data, reports.data, connection.workspace]);
  const error = pulls.error ?? reports.error;
  if (error) return <><PageHead title="Home" /><ErrorNote error={error} onRetry={pulls.error ? pulls.reload : reports.reload} /></>;
  if (!pulls.data || !reports.data) return <Loading label="Loading pull requests" />;
  if (!rows.length) return <Message title="No open pull requests" actions={<><button type="button" className="button primary" onClick={onNew}>New review</button><button type="button" className="button" onClick={() => go('/history')}>Open history</button></>}><p>When someone opens a pull request in {connection.workspace}, it appears here.</p></Message>;

  const tests: Record<Filter, (row: Row) => boolean> = {
    all: () => true, fix: needsFix, medium: (row) => row.report?.riskLevel === 'medium', low: (row) => row.report?.riskLevel === 'low', new: (row) => !row.report,
  };
  const size = (key: Filter) => rows.filter(tests[key]).length;
  const analysed = rows.filter((row) => row.report);
  const shown = rows.filter(tests[filter]);
  const active = shown.find((row) => row.key === selected) ?? shown[0];
  const read = pulls.data.repositories.slice(0, pulls.data.readCount).length - pulls.data.failed.length;
  const pick = (event: MouseEvent, row: Row) => {
    // On a narrow window the preview is out of sight, so the row opens the full page.
    if (matchMedia('(max-width: 1080px)').matches) return go(row.report ? `/report/${row.report.id}` : pullPath(row.repoSlug, row.prNumber));
    event.stopPropagation();
    setSelected(row.key);
  };
  const names: [Filter, string][] = [['all', 'All'], ['fix', 'Needs a fix'], ['medium', 'Medium'], ['low', 'Low'], ['new', 'Not analysed']];
  return (
    <>
      <PageHead title="Home" />
      <Strip items={[
        ['Open', rows.length, `in ${read === 1 ? '1 repository' : `${read} repositories`}`],
        ['Need a fix', size('fix'), 'high or critical'],
        ['Touch payments or sign-in', rows.filter((row) => row.report?.financial.relevant).length],
        analysed.length ? ['Average score', Math.round(analysed.reduce((sum, row) => sum + row.report!.riskScore, 0) / analysed.length), 'of 100'] : ['Average score', '–', 'nothing analysed yet'],
      ]} />
      <Coverage workspace={workspace} />
      <div className="home">
        <Panel flush title="Open pull requests" aside={<Filters label="Risk" value={filter} onChange={setFilter} items={names.filter(([key]) => key === 'all' || size(key)).map(([key, name]) => ({ key, name, count: size(key) }))} />}>
          <div className="table-wrap"><table>
            <thead><tr><th scope="col">Pull request</th><th scope="col">Main point</th><th scope="col">Risk</th></tr></thead>
            <tbody>{shown.map((row) => (
              <tr key={row.key} className={`pick ${active?.key === row.key ? 'on' : ''}`} onClick={(event) => pick(event, row)}>
                <th scope="row"><button type="button" className="title" aria-pressed={active?.key === row.key} onClick={(event) => pick(event, row)}>{row.title}</button><small>{row.repoSlug} #{row.prNumber}{issueNote(row.title, row.report?.jiraIssueId) && `, ${row.report!.jiraIssueId}`}</small></th>
                <td className="muted">{row.report ? mainPoint(row.report) : `Updated ${formatDate(row.updatedAt)}`}</td>
                <td>{row.report ? <Score level={row.report.riskLevel} score={row.report.riskScore} /> : <span className="muted">Not analysed</span>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </Panel>
        {active && <Preview key={active.key} row={active} go={go} />}
      </div>
    </>
  );
}

/** Says which repositories are missing from the list, so a partial list never looks complete. */
export function Coverage({ workspace: { pulls: { data } } }: { workspace: Pick<Workspace, 'pulls'> }) {
  if (!data) return null;
  return (
    <>
      {data.failed.length > 0 && <Note level="medium">Ridian could not read {data.failed.join(', ')}. Check that the token owner has access.</Note>}
      {data.readCount > 1 && data.readCount < data.repositories.length && <Note>Showing the {data.readCount} most recently updated of {data.repositories.length} repositories. Choose one under Pull requests to see the others.</Note>}
    </>
  );
}
