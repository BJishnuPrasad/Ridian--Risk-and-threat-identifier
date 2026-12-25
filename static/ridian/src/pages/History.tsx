import { useMemo, useState } from 'react';
import type { AppError, ReportSummary, RiskLevel } from '../../../../src/shared/types';
import { api } from '../api';
import { asError } from '../hooks';
import { type Go, LEVELS, type Workspace } from '../pulls';
import { Dialog, ErrorNote, Filters, Icon, Loading, Message, PageHead, Panel, Score, SearchField, formatDate, levelName } from '../ui';

function DeleteDialog({ report, onClose, onDone }: { report: ReportSummary; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.remove(report.id);
      onDone();
    } catch (reason) {
      setError(asError(reason));
      setBusy(false);
    }
  };
  return (
    <Dialog label="Delete this analysis?" className="confirm" onClose={onClose}>
      <div className="dialog-main">
        <h2>Delete this analysis?</h2>
        <p>The report for <strong>{report.prTitle}</strong> will be removed for everyone on this Jira site. This cannot be undone.</p>
        {error && <ErrorNote error={error} />}
      </div>
      <div className="dialog-foot"><button type="button" className="button" autoFocus onClick={onClose}>Keep it</button><button type="button" className="button danger" disabled={busy} onClick={remove}>{busy ? 'Deleting' : 'Delete for everyone'}</button></div>
    </Dialog>
  );
}

export function HistoryPage({ workspace: { reports, connection }, go, onNew }: { workspace: Workspace; go: Go; onNew: () => void }) {
  const { data, error, reload } = reports;
  const [text, setText] = useState('');
  const [level, setLevel] = useState<RiskLevel | 'all'>('all');
  const [sort, setSort] = useState<'date' | 'risk'>('date');
  const [removing, setRemoving] = useState<ReportSummary | null>(null);
  const rows = useMemo(() => {
    const wanted = text.trim().toLowerCase();
    return (data ?? [])
      .filter((row) => level === 'all' || row.riskLevel === level)
      .filter((row) => `#${row.prNumber} ${row.prTitle} ${row.repositoryName} ${row.jiraIssueId ?? ''}`.toLowerCase().includes(wanted))
      .sort((a, b) => (sort === 'risk' ? b.riskScore - a.riskScore : 0) || b.createdAt.localeCompare(a.createdAt));
  }, [data, text, level, sort]);
  if (error) return <><PageHead title="History" /><ErrorNote error={error} onRetry={reload} /></>;
  if (!data) return <Loading label="Loading the history" />;
  if (!data.length) return <Message title="Nothing has been analysed yet" actions={<button type="button" className="button primary" onClick={onNew}>New review</button>}><p>Every report is kept here, so you can come back to it.</p></Message>;
  return (
    <>
      <PageHead title="History" />
      <Panel flush>
        <div className="tools">
          <Filters label="Risk" value={level} onChange={setLevel} items={[{ key: 'all', name: 'All', count: data.length }, ...LEVELS.map((key) => ({ key, name: levelName(key), count: data.filter((row) => row.riskLevel === key).length }))]} />
          <div className="actions">
            <SearchField value={text} onChange={setText} placeholder="Title, repository or issue" />
            <select aria-label="Order" value={sort} onChange={(event) => setSort(event.target.value as 'date' | 'risk')}><option value="date">Newest first</option><option value="risk">Riskiest first</option></select>
          </div>
        </div>
        {!rows.length ? <div className="blank">Nothing matches. <button type="button" className="link" onClick={() => { setText(''); setLevel('all'); }}>Clear the filters</button></div> : (
          <div className="table-wrap"><table>
            <thead><tr><th scope="col">Pull request</th><th scope="col">Repository</th><th scope="col">Analysed</th><th scope="col">Findings</th><th scope="col">Risk</th>{connection.isAdmin && <th scope="col"><span className="hidden">Actions</span></th>}</tr></thead>
            <tbody>{rows.map((row) => (
              <tr key={row.id}>
                <th scope="row"><button type="button" className="title" onClick={() => go(`/report/${row.id}`)}>{row.prTitle}</button><small>{row.jiraIssueId ?? 'No Jira issue'}{row.status === 'analysed' ? '' : ', without AI'}</small></th>
                <td className="muted">{row.repositoryName} #{row.prNumber}</td>
                <td className="muted nowrap">{formatDate(row.createdAt)}</td>
                <td>{row.findingCount || <span className="muted">None</span>}</td>
                <td><Score level={row.riskLevel} score={row.riskScore} /></td>
                {connection.isAdmin && <td className="end"><button type="button" className="button square bare" aria-label={`Delete the analysis of ${row.prTitle}`} onClick={() => setRemoving(row)}><Icon name="bin" /></button></td>}
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Panel>
      {removing && <DeleteDialog report={removing} onClose={() => setRemoving(null)} onDone={() => { setRemoving(null); reload(); }} />}
    </>
  );
}
