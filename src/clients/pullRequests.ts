import { RidianError } from '../shared/errors';
import type { PullRequestList, PullRequestState, PullRequestSummary } from '../shared/types';
import type { BitbucketClient } from './bitbucket';
import { mapLimit } from './http';

/** Bitbucket lists pull requests one repository at a time, so a large workspace is only read in part. */
export const MAX_REPOSITORIES = 12;

/** Pull requests of one repository, or of the most recently updated ones when no repository is chosen. */
export async function collectPullRequests(bitbucket: Pick<BitbucketClient, 'listRepositories' | 'listPullRequests'>, slug: string | null, state: PullRequestState): Promise<PullRequestList> {
  const repositories = await bitbucket.listRepositories();
  const wanted = slug ? [slug] : repositories.slice(0, MAX_REPOSITORIES).map((repo) => repo.slug);
  const failed: string[] = [];
  let reason: unknown;
  const lists = await mapLimit(wanted, 6, async (name): Promise<PullRequestSummary[]> => {
    try {
      return await bitbucket.listPullRequests(name, state);
    } catch (error) {
      // An expired token or a rate limit affects every repository, so it is reported at once.
      if (error instanceof RidianError && ['BITBUCKET_AUTH', 'BITBUCKET_RATE_LIMIT'].includes(error.code)) throw error;
      failed.push(name);
      reason = error;
      return [];
    }
  });
  if (wanted.length && failed.length === wanted.length) throw reason;
  return { items: lists.flat().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), repositories, readCount: wanted.length, failed };
}
