import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { NewReview } from './components/NewReview';
import { SearchBox } from './components/SearchBox';
import { useLoad, useRoute } from './hooks';
import { currentLook, switchLook } from './look';
import { HistoryPage } from './pages/History';
import { HomePage } from './pages/Home';
import { PullPage } from './pages/Pull';
import { PullsPage } from './pages/Pulls';
import { SettingsPage } from './pages/Settings';
import type { Workspace } from './pulls';
import { ReportPage } from './report/Report';
import { ErrorNote, Icon, type IconName, Loading, Message } from './ui';

const NAV: { key: string; label: string; icon: IconName }[] = [
  { key: 'home', label: 'Home', icon: 'home' },
  { key: 'pulls', label: 'Pull requests', icon: 'pull' },
  { key: 'history', label: 'History', icon: 'history' },
  { key: 'settings', label: 'Settings', icon: 'settings' },
];
const PAGES = ['home', 'pulls', 'pull', 'report', 'history', 'settings'];
const REFRESH_MS = 60_000;

function Mark() {
  return <svg viewBox="0 0 28 28" aria-hidden="true"><rect x=".75" y=".75" width="26.500" height="26.500" rx="7" strokeWidth="1.500" /><path d="M6.500 20L12 8.500l3.600 6.700L18 11.500l3.500 8.500" strokeWidth="2" /></svg>;
}

function LookButton() {
  const [look, setLook] = useState(currentLook);
  const other = look === 'dark' ? 'light' : 'dark';
  return <button type="button" className="button square" aria-label={`Switch to the ${other} theme`} title={`Switch to the ${other} theme`} onClick={() => setLook(switchLook())}><Icon name={other === 'dark' ? 'moon' : 'sun'} /></button>;
}

export function App() {
  const [route, go] = useRoute();
  const connection = useLoad(api.connection, [], true);
  const ready = connection.data?.configured === true;
  const page = PAGES.includes(route[0] ?? '') ? route[0]! : 'home';
  const pulls = useLoad(ready ? () => api.pullRequests(null, 'OPEN') : null, [ready, connection.data?.workspace], true);
  // Read again on each page change, so a finished analysis shows up at once.
  const reports = useLoad(ready ? api.reports : null, [ready, route.join('/')], true);
  const [open, setOpen] = useState<'search' | 'new' | null>(null);

  const read = useRef(Date.now());
  const { reload } = pulls;
  useEffect(() => {
    if (!ready || !['home', 'pulls'].includes(page) || Date.now() - read.current < REFRESH_MS) return;
    read.current = Date.now();
    reload();
  }, [page, ready, reload]);

  useEffect(() => {
    if (!ready) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen('search');
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [ready]);

  const workspace: Workspace | null = connection.data ? { connection: connection.data, pulls, reports } : null;
  const isAdmin = connection.data?.isAdmin === true;
  const current = page === 'pull' || page === 'report' ? 'pulls' : page;
  const link = (path: string) => ({ href: `#${path}`, onClick: (event: { preventDefault(): void }) => { event.preventDefault(); go(path); } });

  return (
    <div className="shell">
      <aside className="side">
        <a className="brand" {...link('/')}><Mark />Ridian</a>
        <nav aria-label="Ridian">
          {NAV.filter((item) => item.key !== 'settings' || isAdmin).map((item) => (
            <a key={item.key} aria-current={current === item.key ? 'page' : undefined} {...link(item.key === 'home' ? '/' : `/${item.key}`)}>
              <Icon name={item.icon} />{item.label}{item.key === 'pulls' && ready && pulls.data ? <small>{pulls.data.items.length}<span className="hidden"> open</span></small> : null}
            </a>
          ))}
        </nav>
        {connection.data && <div className="place"><strong>{ready ? connection.data.workspace : 'No workspace'}</strong><small>{ready ? 'Bitbucket, read only' : 'Not connected'}</small></div>}
      </aside>
      <main className="main">
        <div className="top">
          <button type="button" className="find" disabled={!ready} onClick={() => setOpen('search')}><Icon name="search" /><span>Search or paste a pull request link</span><kbd>{/Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd></button>
          <div className="actions"><LookButton /><button type="button" className="button primary" disabled={!ready} onClick={() => setOpen('new')}><Icon name="plus" />New review</button></div>
        </div>
        <div className="page">
          {connection.loading && !connection.data && <Loading label="Connecting" />}
          {connection.error && <ErrorNote error={connection.error} onRetry={connection.reload} />}
          {workspace && page === 'settings' && (isAdmin ? <SettingsPage onSaved={connection.reload} /> : <Message title="Settings are for Jira admins"><p>Ask a Jira admin if something about the Bitbucket connection needs to change.</p></Message>)}
          {workspace && !ready && page !== 'settings' && (
            <Message
              title="Connect Bitbucket to get started"
              actions={<>{isAdmin && <button type="button" className="button primary" onClick={() => go('/settings')}>Open settings</button>}<button type="button" className="button" onClick={connection.reload}>Check again</button></>}
            >
              <p>Ridian needs your workspace ID and a read-only token. {isAdmin ? 'You can add them, because you are a Jira admin.' : 'Only a Jira admin can add them.'}</p>
              <ol className="steps"><li>Create a read-only token in your Atlassian account</li><li>Save it in Ridian settings, where Forge encrypts it</li><li>Pick a pull request to review</li></ol>
            </Message>
          )}
          {workspace && ready && (
            <>
              {page === 'home' && <HomePage workspace={workspace} go={go} onNew={() => setOpen('new')} />}
              {page === 'pulls' && <PullsPage workspace={workspace} go={go} />}
              {page === 'pull' && <PullPage key={route.slice(1).join('/')} repo={route[1] ?? ''} pr={Number(route[2])} jobId={route[3] ?? null} aiEnabled={workspace.connection.aiEnabled} go={go} />}
              {page === 'report' && <ReportPage reportId={route[1] ?? ''} tab={route[2]} go={go} />}
              {page === 'history' && <HistoryPage workspace={workspace} go={go} onNew={() => setOpen('new')} />}
            </>
          )}
        </div>
      </main>
      {workspace && ready && open === 'new' && <NewReview workspace={workspace} go={go} onClose={() => setOpen(null)} />}
      {workspace && ready && open === 'search' && <SearchBox workspace={workspace} go={go} onClose={() => setOpen(null)} />}
    </div>
  );
}
