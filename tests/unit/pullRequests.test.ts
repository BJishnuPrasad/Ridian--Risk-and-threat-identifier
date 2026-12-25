import { describe, expect, it } from 'vitest';
import { createFakeAtlassian } from '../../dev/fake-atlassian';
import { BitbucketClient } from '../../src/clients/bitbucket';
import { MAX_REPOSITORIES, collectPullRequests } from '../../src/clients/pullRequests';
import { RidianError } from '../../src/shared/errors';
import type { PullRequestSummary, RepositorySummary } from '../../src/shared/types';

const repo = (slug: string): RepositorySummary => ({ slug, name: slug, language: 'python', updatedAt: '' });
const pr = (repoSlug: string, prNumber: number, updatedAt: string): PullRequestSummary => ({ repoSlug, prNumber, title: '', author: '', status: 'OPEN', sourceBranch: 'a', destinationBranch: 'main', updatedAt });

describe('collecting pull requests', () => {
  it('reads every allowed repository, newest change first', async () => {
    const { bitbucket } = createFakeAtlassian();
    const list = await collectPullRequests(new BitbucketClient(bitbucket, 'token', 'ridian-demo'), null, 'OPEN');
    expect(list.items).toHaveLength(8);
    expect(new Set(list.items.map((item) => item.repoSlug)).size).toBe(2);
    expect(list.items.map((item) => item.updatedAt)).toEqual(list.items.map((item) => item.updatedAt).sort().reverse());
  });

  it('asks Bitbucket for one state only', async () => {
    const { bitbucket, requests } = createFakeAtlassian();
    await collectPullRequests(new BitbucketClient(bitbucket, 'token', 'ridian-demo'), 'upi-payment-demo', 'MERGED');
    const asked = requests.filter((url) => url.includes('/pullrequests?'));
    expect(asked).toHaveLength(1);
    expect(new URL(asked[0]!).searchParams.getAll('state')).toEqual(['MERGED']);
  });

  it('keeps going when one repository cannot be read, and says which', async () => {
    const list = await collectPullRequests({
      listRepositories: async () => [repo('a'), repo('b')],
      listPullRequests: async (slug) => { if (slug === 'a') throw new RidianError('BITBUCKET_FORBIDDEN', 'no'); return [pr('b', 1, '2026')]; },
    }, null, 'OPEN');
    expect(list.items).toHaveLength(1);
    expect(list.failed).toEqual(['a']);
  });

  it('fails when the token has expired or nothing could be read', async () => {
    const failing = (code: string) => collectPullRequests({
      listRepositories: async () => [repo('a'), repo('b')],
      listPullRequests: async (slug) => { if (code === 'BITBUCKET_AUTH' && slug === 'b') return []; throw new RidianError(code, 'no'); },
    }, null, 'OPEN');
    await expect(failing('BITBUCKET_AUTH')).rejects.toMatchObject({ code: 'BITBUCKET_AUTH' });
    await expect(failing('BITBUCKET_ERROR')).rejects.toMatchObject({ code: 'BITBUCKET_ERROR' });
  });

  it('limits how many repositories it reads, and reports how many it read', async () => {
    const asked: string[] = [];
    const list = await collectPullRequests({
      listRepositories: async () => Array.from({ length: 40 }, (_, index) => repo(`r${index}`)),
      listPullRequests: async (slug) => { asked.push(slug); return []; },
    }, null, 'OPEN');
    expect(asked).toHaveLength(MAX_REPOSITORIES);
    expect(list.readCount).toBe(MAX_REPOSITORIES);
    expect(list.repositories).toHaveLength(40);
  });
});
