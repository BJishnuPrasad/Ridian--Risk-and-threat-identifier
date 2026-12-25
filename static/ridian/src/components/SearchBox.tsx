import { type KeyboardEvent, useMemo, useState } from 'react';
import { type Go, type Workspace, joinReports, mainPoint, pullPath, readLink } from '../pulls';
import { Dialog, Icon, type IconName } from '../ui';

interface Hit { id: string; group: string; icon: IconName; text: string; note: string; path: string }

export function SearchBox({ workspace, go, onClose }: { workspace: Workspace; go: Go; onClose: () => void }) {
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const { connection, pulls, reports } = workspace;
  const link = readLink(text, connection.workspace);
  const hits = useMemo((): Hit[] => {
    if (link && 'prNumber' in link) return [{ id: 'link', group: 'Pull request', icon: 'pull', text: `Open #${link.prNumber} in ${link.repoSlug}`, note: '', path: pullPath(link.repoSlug, link.prNumber) }];
    if (link) return [];
    const wanted = text.trim().toLowerCase();
    const has = (...parts: (string | null)[]) => parts.join(' ').toLowerCase().includes(wanted);
    const rows = joinReports(pulls.data?.items ?? [], reports.data ?? [], connection.workspace);
    const open = new Set(rows.map((row) => row.key));
    const found = rows.filter((row) => has(row.title, `${row.repoSlug} #${row.prNumber}`, row.report?.jiraIssueId ?? '')).slice(0, 6)
      .map((row): Hit => ({ id: row.key, group: 'Open pull requests', icon: 'pull', text: row.title, note: `${row.repoSlug} #${row.prNumber}`, path: row.report ? `/report/${row.report.id}` : pullPath(row.repoSlug, row.prNumber) }));
    if (wanted) {
      const saved = reports.data ?? [];
      found.push(...saved.filter((item) => !open.has(`${item.repositorySlug}#${item.prNumber}`) && has(item.prTitle, `${item.repositoryName} #${item.prNumber}`, item.jiraIssueId)).slice(0, 4)
        .map((item): Hit => ({ id: item.id, group: 'Saved reports', icon: 'history', text: item.prTitle, note: `${item.repositoryName} #${item.prNumber}`, path: `/report/${item.id}` })));
      found.push(...rows.filter((row) => row.report && row.report.findingCount > 0 && has(mainPoint(row.report))).slice(0, 4)
        .map((row): Hit => ({ id: `finding-${row.key}`, group: 'Findings', icon: 'flag', text: mainPoint(row.report!), note: `${row.repoSlug} #${row.prNumber}`, path: `/report/${row.report!.id}/findings` })));
    }
    const pages: [string, IconName, string][] = [['Home', 'home', '/'], ['Pull requests', 'pull', '/pulls'], ['History', 'history', '/history'], ...(connection.isAdmin ? [['Settings', 'settings', '/settings'] as [string, IconName, string]] : [])];
    found.push(...pages.filter(([name]) => has(name)).map(([name, icon, path]): Hit => ({ id: path, group: 'Go to', icon, text: name, note: '', path })));
    return found;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, pulls.data, reports.data, connection]);
  const index = Math.min(active, hits.length - 1);
  const choose = (hit: Hit) => { onClose(); go(hit.path); };
  const onKey = (event: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step && hits.length) {
      event.preventDefault();
      const next = (index + step + hits.length) % hits.length;
      setActive(next);
      document.getElementById(`hit-${next}`)?.scrollIntoView({ block: 'nearest' });
    }
    if (event.key === 'Enter' && hits[index]) { event.preventDefault(); choose(hits[index]); }
  };
  return (
    <Dialog label="Search" className="search" onClose={onClose}>
      <div className="search-head">
        <Icon name="search" />
        <input type="text" autoFocus role="combobox" aria-expanded="true" aria-controls="hits" aria-activedescendant={hits.length ? `hit-${index}` : undefined} aria-label="Search or paste a pull request link" placeholder="Search or paste a pull request link" value={text} onChange={(event) => { setText(event.target.value); setActive(0); }} onKeyDown={onKey} />
        <button type="button" className="key" onClick={onClose}>Esc</button>
      </div>
      <div className="hits" id="hits" role="listbox" aria-label="Results">
        {hits.map((hit, position) => (
          <div key={hit.id} role="presentation">
            {hits[position - 1]?.group !== hit.group && <h3 role="presentation">{hit.group}</h3>}
            <div id={`hit-${position}`} role="option" aria-selected={position === index} className="hit" onMouseMove={() => setActive(position)} onClick={() => choose(hit)}><Icon name={hit.icon} /><span>{hit.text}</span><small>{hit.note}</small></div>
          </div>
        ))}
        {!hits.length && <p className="muted" role="status">{link && 'problem' in link ? link.problem : 'Nothing matches. Try another word.'}</p>}
      </div>
    </Dialog>
  );
}
