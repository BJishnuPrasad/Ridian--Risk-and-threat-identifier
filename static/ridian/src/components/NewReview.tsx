import { type FormEvent, useState } from 'react';
import { type Go, type Workspace, pullPath, readLink } from '../pulls';
import { Dialog, ErrorNote, Icon, Loading } from '../ui';

export function NewReview({ workspace, go, onClose }: { workspace: Workspace; go: Go; onClose: () => void }) {
  const [link, setLink] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { pulls, connection } = workspace;
  const open = (path: string) => { onClose(); go(path); };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (link.trim()) {
      const result = readLink(link, connection.workspace);
      if (result && 'prNumber' in result) return open(pullPath(result.repoSlug, result.prNumber));
      return setProblem(result?.problem ?? 'Paste the full address of a Bitbucket pull request.');
    }
    if (chosen) return open(chosen);
    setProblem('Paste a link or pick a pull request.');
  };
  return (
    <Dialog label="New review" className="new-review" onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <div className="dialog-main">
          <h2>New review</h2>
          <label htmlFor="review-link">Pull request link</label>
          <input id="review-link" type="url" autoFocus autoComplete="off" value={link} aria-invalid={Boolean(problem)} aria-describedby={problem ? 'link-problem' : undefined} placeholder={`https://bitbucket.org/${connection.workspace}/repository/pull-requests/1`} onChange={(event) => { setLink(event.target.value); setProblem(null); setChosen(null); }} />
          {problem && <p id="link-problem" className="problem" role="alert">{problem}</p>}
          <h3>Or pick an open one</h3>
          {pulls.loading && !pulls.data && <Loading label="Loading pull requests" />}
          {pulls.error && <ErrorNote error={pulls.error} onRetry={pulls.reload} />}
          {pulls.data && !pulls.data.items.length && <p className="muted">There are no open pull requests.</p>}
          <ul className="options">
            {pulls.data?.items.slice(0, 30).map((item) => {
              const path = pullPath(item.repoSlug, item.prNumber);
              return <li key={path}><button type="button" aria-pressed={chosen === path} onClick={() => { setChosen(path); setLink(''); setProblem(null); }} onDoubleClick={() => open(path)}><Icon name="pull" /><span>{item.title}</span><small>{item.repoSlug} #{item.prNumber}</small></button></li>;
            })}
          </ul>
        </div>
        <div className="dialog-foot"><button type="button" className="button" onClick={onClose}>Cancel</button><button type="submit" className="button primary">Continue</button></div>
      </form>
    </Dialog>
  );
}
