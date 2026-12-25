import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import type { AppError } from '../../../../src/shared/types';
import { api } from '../api';
import { asError, useLoad } from '../hooks';
import { Badge, ErrorNote, Loading, Note, PageHead, Panel, count } from '../ui';

const Group = ({ title, text, children }: { title: string; text: string; children: ReactNode }) => <div className="setting"><div><h2>{title}</h2><p className="muted">{text}</p></div><div>{children}</div></div>;

export function SettingsPage({ onSaved }: { onSaved?: () => void }) {
  const { data, error, reload } = useLoad(api.settings, []);
  const [form, setForm] = useState({ workspace: '', token: '', repos: '', aiEnabled: true, model: 'auto' });
  const [connected, setConnected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<AppError | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  useEffect(() => {
    if (!data) return;
    setForm({ workspace: data.workspace, token: '', repos: data.allowedRepos.join('\n'), aiEnabled: data.aiEnabled, model: data.model });
    setConnected(data.tokenSaved ? data.workspace : null);
  }, [data]);

  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setFailure(null);
    setSaved(null);
    try {
      setSaved(await work());
      onSaved?.();
    } catch (reason) {
      setFailure(asError(reason));
    }
    setBusy(false);
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const reply = await api.saveSettings({ ...form, allowedRepos: form.repos.split(/[\s,]+/).filter(Boolean) });
      setForm((old) => ({ ...old, token: '' }));
      setConnected(reply.settings.tokenSaved ? reply.settings.workspace : null);
      return `Settings saved. Ridian can read ${count(reply.repositoryCount, 'repository', 'repositories')}.`;
    });
  };
  const disconnect = () => run(async () => {
    const next = await api.disconnect();
    setConnected(next.tokenSaved ? next.workspace : null);
    return 'The token was removed. Saved reports are still available.';
  });
  if (error) return <><PageHead title="Settings" /><ErrorNote error={error} onRetry={reload} /></>;
  if (!data) return <Loading label="Loading settings" />;
  return (
    <form className="settings" onSubmit={save}>
      <PageHead crumb="Jira admins only" title="Settings">
        {connected && <button type="button" className="button" disabled={busy} onClick={disconnect}>Remove token</button>}
        <button type="submit" className="button primary" disabled={busy}>{busy ? 'Checking the connection' : 'Test and save'}</button>
      </PageHead>
      {failure && <ErrorNote error={failure} />}
      {saved && <Note level="low">{saved}</Note>}
      <Panel>
        <Group title="Bitbucket" text="Ridian only reads. It cannot change a repository.">
          {connected ? <Badge level="low">Connected to {connected}</Badge> : <Badge level="info">Not connected</Badge>}
          <label>Workspace ID<input required value={form.workspace} autoComplete="off" onChange={(event) => setForm({ ...form, workspace: event.target.value })} /><small>The part after bitbucket.org/ in your workspace address.</small></label>
          <label>API token<input type="password" autoComplete="new-password" required={!connected} value={form.token} placeholder={connected ? 'A token is saved. Leave empty to keep it.' : ''} onChange={(event) => setForm({ ...form, token: event.target.value })} />
            <small>Create an API token with scopes for Bitbucket, and select <code>read:repository:bitbucket</code>, <code>read:pullrequest:bitbucket</code> and <code>read:pipeline:bitbucket</code>. Forge encrypts it, and it is never sent back to the browser.</small></label>
          <label>Repositories<textarea rows={3} value={form.repos} onChange={(event) => setForm({ ...form, repos: event.target.value })} /><small>One name per line. Leave empty to allow every repository the token can read.</small></label>
        </Group>
        <Group title="AI review" text="Code from the pull request goes to a model hosted by Atlassian. The app owner pays for its use.">
          <label className="check"><input type="checkbox" checked={form.aiEnabled} onChange={(event) => setForm({ ...form, aiEnabled: event.target.checked })} />Compare changes with the Jira requirement</label>
          <label>Model<select value={form.model} disabled={!form.aiEnabled} onChange={(event) => setForm({ ...form, model: event.target.value })}><option value="auto">Automatic, the most capable one available</option>{data.availableModels.map((model) => <option key={model} value={model}>{model}</option>)}</select>{!data.availableModels.length && <small>The model list could not be loaded. Automatic still works once this site has Forge LLM access.</small>}</label>
          <p className="muted small">Ridian saves short excerpts as evidence in its reports, never whole files.</p>
        </Group>
        <Group title="Access" text="Who can open reports."><p>Everyone who can open Ridian on this Jira site, even without their own Bitbucket access. Text from a Jira issue stays hidden from people who cannot open it.</p></Group>
      </Panel>
    </form>
  );
}
