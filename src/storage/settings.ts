import kvs from '@forge/kvs';
import { RidianError } from '../shared/errors';

export interface StoredSettings {
  workspace: string;
  allowedRepos: string[];
  aiEnabled: boolean;
  model: string;
}

const SETTINGS = 'settings';
const TOKEN = 'bitbucket-token';

export async function readSettings(): Promise<StoredSettings | null> {
  return (await kvs.get<StoredSettings>(SETTINGS)) ?? null;
}

export async function writeSettings(settings: StoredSettings): Promise<void> {
  await kvs.set(SETTINGS, settings);
}

/** Forge encrypts secrets at rest. The token is only read by backend functions and is never returned. */
export async function readToken(): Promise<string | null> {
  return ((await kvs.getSecret(TOKEN)) as string | undefined) ?? null;
}

export async function writeToken(token: string): Promise<void> {
  await kvs.setSecret(TOKEN, token);
}

export async function removeToken(): Promise<void> {
  await kvs.deleteSecret(TOKEN);
}

export async function requireConnection(): Promise<{ settings: StoredSettings; token: string }> {
  const [settings, token] = await Promise.all([readSettings(), readToken()]);
  if (!settings || !token) {
    throw new RidianError('NOT_CONFIGURED', 'Bitbucket is not connected yet.', 'A Jira admin can connect it under Jira settings, Apps, Ridian settings.');
  }
  return { settings, token };
}
