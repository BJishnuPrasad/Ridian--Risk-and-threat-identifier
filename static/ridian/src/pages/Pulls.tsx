import { useMemo, useState } from 'react';
import type { PullRequestState } from '../../../../src/shared/types';
import { api } from '../api';
import { useLoad } from '../hooks';
import { type Go, type Workspace, issueNote, joinReports, pullPath } from '../pulls';
import { ErrorNote, Filters, Loading, PageHead, Panel, Score, SearchField, formatDate } from '../ui';
import { Coverage } from './Home';

const STATES: { key: PullRequestState; name: string }[] = [{ key: 'OPEN', name: 'Open' }, { key: 'MERGED', name: 'Merged' }, { key: 'DECLINED', name: 'Declined' }];

export function PullsPage({ workspace, go }: { workspace: Workspace; go: Go }) {
  const [state, setState] = useState<PullRequestState>('OPEN');
  const [repo, setRepo] = useState('');
  const [text, setText] = useState('');
  // The open list for the whole workspace is already loaded.
  const shared = state === 'OPEN' && !repo;
  const own = useLoad(shared ? null : () => api.pullRequests(repo || null, state), [shared, repo, state]);
  const { data, error, reload } = shared ? workspace.pulls : own;
  const { reports, connection } = workspace;
  const rows = useMemo(() => {
    const wanted = text.trim().toLowerCase();
    return joinReports(data?.items ?? [], reports.data ?? [], connection.workspace)
      .filter((row) => `${row.title} ${row.repoSlug} #${row.prNumber} ${row.report?.jiraIssueId ?? ''} ${row.author}`.toLowerCase().includes(wanted));
  }, [data, reports.data, connection.workspace, text]);
  return (
    <>
      <PageHead title="Pull requests" />
      {data && <Coverage workspace={{ pulls: { data, error: null, loading: false, reload } }} />}
      <Panel flush>
        <div className="tools">
          <Filters label="State" value={state} onChange={setState} items={STATES.map((item) => ({ ...item, count: item.key === state && data ? data.items.length : undefined }))} />
          <div className="actions">
            <SearchField value={text} onChange={setText} placeholder="Title, issue or author" />
            <select aria-label="Repository" value={repo} onChange={(event) => setRepo(event.target.value)}>
              <option value="">All repositories</option>
              {(workspace.pulls.data ?? data)?.repositories.map((item) => <option key={item.slug} value={item.slug}>{item.name}</option>)}
            </select>
          </div>
        </div>
        {error && <ErrorNote error={error} onRetry={reload} />}
        {!data && !error && <Loading label="Loading pull requests" />}
        {data && !rows.length && <p className="blank">{text ? 'Nothing matches. Try another word.' : `There are no ${state.toLowerCase()} pull requests here.`}</p>}
        {rows.length > 0 && (
          <div className="table-wrap"><table>
            <thead><tr><th scope="col">Pull request</th><th scope="col">Repository</th><th scope="col">Updated</th><th scope="col">Risk</th><th scope="col"><span className="hidden">Actions</span></th></tr></thead>
            <tbody>{rows.map((row) => (
              <tr key={row.key}>
                <th scope="row"><button type="button" className="title" onClick={() => go(pullPath(row.repoSlug, row.prNumber))}>{row.title}</button><small>{issueNote(row.title, row.report?.jiraIssueId) && `${row.report!.jiraIssueId}, `}{row.author}</small></th>
                <td className="muted">{row.repoSlug} #{row.prNumber}</td>
                <td className="muted nowrap">{formatDate(row.updatedAt)}</td>
                <td>{row.report ? <Score level={row.report.riskLevel} score={row.report.riskScore} /> : <span className="muted">Not analysed</span>}</td>
                <td className="end"><button type="button" className="link" aria-label={`${row.report ? 'Report for' : 'Review'} ${row.title}`} onClick={() => go(row.report ? `/report/${row.report.id}` : pullPath(row.repoSlug, row.prNumber))}>{row.report ? 'Report' : 'Review'}</button></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Panel>
    </>
  );
}
