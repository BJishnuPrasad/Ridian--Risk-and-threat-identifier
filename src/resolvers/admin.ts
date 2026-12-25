import Resolver from '@forge/resolver';
import { assertSlug, assertWorkspace } from '../clients/bitbucket';
import { bitbucketWith, forgeLlm, jiraAsUser } from '../platform';
import { RidianError, attempt } from '../shared/errors';
import type { AdminSettings } from '../shared/types';
import { readSettings, readToken, removeToken, writeSettings, writeToken } from '../storage/settings';

/** Settings are hidden from other users, and every call checks again on the server. */
async function requireAdmin(): Promise<void> {
  if (!(await jiraAsUser().isAdmin())) throw new RidianError('ADMIN_ONLY', 'Only Jira admins can change Ridian settings.');
}

async function current(): Promise<AdminSettings> {
  const [settings, token, models] = await Promise.all([
    readSettings(), readToken(),
    forgeLlm.list().then((reply) => reply.models.filter((item) => item.status === 'active').map((item) => item.model)).catch(() => []),
  ]);
  return {
    workspace: settings?.workspace ?? '', tokenSaved: Boolean(token), allowedRepos: settings?.allowedRepos ?? [],
    aiEnabled: settings?.aiEnabled ?? true, model: settings?.model ?? 'auto', availableModels: models,
  };
}

/** Settings open inside Ridian and from the Jira apps page, so both resolvers offer these calls. */
export function defineSettings(resolver: Resolver): void {
  resolver.define('getSettings', () => attempt('getSettings', async () => {
    await requireAdmin();
    return current();
  }));

  resolver.define('saveSettings', ({ payload }) => attempt('saveSettings', async () => {
    await requireAdmin();
    const workspace = assertWorkspace(typeof payload?.workspace === 'string' ? payload.workspace.trim() : payload?.workspace);
    const allowedRepos: string[] = Array.isArray(payload?.allowedRepos) ? [...new Set<string>(payload.allowedRepos.map(assertSlug))] : [];
    const model = typeof payload?.model === 'string' && /^[\w.-]{1,80}$/.test(payload.model) ? payload.model : 'auto';
    const typed = typeof payload?.token === 'string' ? payload.token.trim() : '';
    if (typed && (typed.length > 2000 || /\s/.test(typed))) throw new RidianError('INVALID_INPUT', 'That API token is not valid.', 'Copy it again, without spaces or line breaks.');
    const token = typed || (await readToken());
    if (!token) throw new RidianError('INVALID_INPUT', 'Enter a Bitbucket API token.');

    // Checked before saving, so a typo never replaces a connection that works.
    const repositories = await bitbucketWith(token, workspace, allowedRepos).listRepositories();
    const missing = allowedRepos.filter((slug) => !repositories.some((repo) => repo.slug === slug));
    if (missing.length) throw new RidianError('INVALID_INPUT', `The token cannot see ${missing.join(', ')} in ${workspace}.`, 'Check the spelling. Use the name in the repository URL.');

    if (typed) await writeToken(typed);
    await writeSettings({ workspace, allowedRepos, aiEnabled: payload?.aiEnabled !== false, model });
    return { settings: await current(), repositoryCount: repositories.length };
  }));

  resolver.define('disconnect', () => attempt('disconnect', async () => {
    await requireAdmin();
    await removeToken();
    return current();
  }));
}

const resolver = new Resolver();
defineSettings(resolver);
export const handler = resolver.getDefinitions();
