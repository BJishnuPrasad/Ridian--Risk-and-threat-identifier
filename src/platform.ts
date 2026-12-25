import api, { type Route, assumeTrustedRoute } from '@forge/api';
import { chat, list } from '@forge/llm';
import type { LlmGateway } from './ai/engine';
import { BitbucketClient } from './clients/bitbucket';
import { JiraClient } from './clients/jira';
import { requireConnection } from './storage/settings';

/** The only file that touches Forge network APIs. Everything else takes these as arguments. */

const json = { headers: { Accept: 'application/json' } };
// Paths are assembled in JiraClient from encoded keys and fixed strings, never from raw user input.
const jiraRoute = (path: string): Route => assumeTrustedRoute(path);

export const jiraAsUser = () => new JiraClient((path) => api.asUser().requestJira(jiraRoute(path), json));
export const jiraAsApp = () => new JiraClient((path) => api.asApp().requestJira(jiraRoute(path), json));

export const bitbucketWith = (token: string, workspace: string, allowedRepos: string[]) =>
  new BitbucketClient((url, init) => api.fetch(url, init), token, workspace, allowedRepos);

export async function connectedBitbucket(): Promise<BitbucketClient> {
  const { settings, token } = await requireConnection();
  return bitbucketWith(token, settings.workspace, settings.allowedRepos);
}

export const forgeLlm: LlmGateway = {
  list: () => list(),
  chat: (prompt) => chat(prompt),
};
