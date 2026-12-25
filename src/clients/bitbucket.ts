import { z } from 'zod';
import type { BuildStatus, CiEvidence, ExecutedTest } from '../analysis/tests';
import { RidianError } from '../shared/errors';
import type { PullRequest, PullRequestState, PullRequestSummary, RepositorySummary } from '../shared/types';
import { type HttpResponse, mapLimit, parseBody } from './http';

const ORIGIN = 'https://api.bitbucket.org';
const BASE = `${ORIGIN}/2.0`;
const MAX_DIFF_CHARS = 3_000_000;

export type BitbucketFetch = (
  url: string,
  init: { method: 'GET'; headers: Record<string, string>; redirect: 'manual' },
) => Promise<HttpResponse>;

const page = <T extends z.ZodType>(value: T) => z.object({ values: z.array(value).default([]), next: z.string().optional() });

const repositorySchema = z.object({
  slug: z.string(),
  name: z.string(),
  language: z.string().nullish(),
  updated_on: z.string().nullish(),
});

const endpointSchema = z.object({
  branch: z.object({ name: z.string() }),
  commit: z.object({ hash: z.string() }).nullish(),
  // Null when a fork has been deleted.
  repository: z.object({ full_name: z.string(), name: z.string().nullish(), uuid: z.string().nullish() }).nullish(),
});

const pullRequestSchema = z.object({
  id: z.number(),
  title: z.string(),
  description: z.string().nullish(),
  state: z.string(),
  author: z.object({ display_name: z.string().nullish() }).nullish(),
  source: endpointSchema,
  destination: endpointSchema,
  created_on: z.string(),
  updated_on: z.string(),
  links: z.object({ html: z.object({ href: z.string() }).nullish() }).nullish(),
});

const treeEntrySchema = z.object({ type: z.string(), path: z.string(), size: z.number().nullish() });
const statusSchema = z.object({ name: z.string().nullish(), key: z.string().nullish(), state: z.string(), url: z.string().nullish() });
const uuidSchema = z.object({ uuid: z.string() });
const testCaseSchema = z.object({
  name: z.string(),
  fully_qualified_name: z.string().nullish(),
  status: z.string().nullish(),
  result: z.string().nullish(),
});

const WORKSPACE = /^[A-Za-z0-9_-]{1,62}$/;
const SLUG = /^[A-Za-z0-9._-]{1,128}$/;

export function assertWorkspace(value: unknown): string {
  if (typeof value === 'string' && WORKSPACE.test(value)) return value;
  throw new RidianError('INVALID_INPUT', 'That workspace ID is not valid.', 'Use the part after bitbucket.org/ in the workspace URL.');
}

export function assertSlug(value: unknown): string {
  if (typeof value === 'string' && SLUG.test(value) && value !== '.' && value !== '..') return value;
  throw new RidianError('INVALID_INPUT', 'That repository name is not valid.');
}

export function assertPrNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0 && value < 1e9) return value;
  throw new RidianError('INVALID_INPUT', 'That pull request number is not valid.');
}

/** Read-only Bitbucket Cloud client. It has no method that can write, approve or merge. */
export class BitbucketClient {
  constructor(
    private readonly fetch: BitbucketFetch,
    private readonly token: string,
    readonly workspace: string,
    private readonly allowedRepos: string[] = [],
  ) {
    assertWorkspace(workspace);
  }

  private repo(slug: string): string {
    assertSlug(slug);
    if (this.allowedRepos.length && !this.allowedRepos.includes(slug)) {
      throw new RidianError('REPO_NOT_ALLOWED', `Ridian is not set up to read ${slug}.`, 'A Jira admin can add it in the Ridian settings.');
    }
    return `${BASE}/repositories/${this.workspace}/${slug}`;
  }

  private async request(url: string, what: string): Promise<HttpResponse> {
    let target = url;
    // Diff endpoints redirect. The token only ever follows them within the Bitbucket API.
    for (let hop = 0; hop < 4; hop++) {
      if (new URL(target).origin !== ORIGIN) {
        throw new RidianError('BAD_UPSTREAM_RESPONSE', 'Bitbucket redirected to an unexpected address.', undefined, false);
      }
      let response: HttpResponse;
      try {
        response = await this.fetch(target, {
          method: 'GET',
          headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json, text/plain, */*' },
          redirect: 'manual',
        });
      } catch (error) {
        console.error('[ridian] Bitbucket request failed', error);
        throw new RidianError('BITBUCKET_UNREACHABLE', 'Ridian could not reach Bitbucket.', 'Try again in a minute.', true);
      }
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) break;
        target = new URL(location, target).toString();
        continue;
      }
      if (response.ok) return response;
      throw this.failure(response.status, what);
    }
    throw new RidianError('BAD_UPSTREAM_RESPONSE', 'Bitbucket redirected too many times.', undefined, true);
  }

  private failure(status: number, what: string): RidianError {
    if (status === 401) {
      return new RidianError('BITBUCKET_AUTH', 'Bitbucket did not accept the saved API token.', 'It may have expired. A Jira admin can save a new one in the Ridian settings.');
    }
    if (status === 403) {
      return new RidianError('BITBUCKET_FORBIDDEN', `The Bitbucket token is not allowed to read ${what}.`, 'It needs the read:repository, read:pullrequest and read:pipeline scopes, and its owner needs access to this repository.');
    }
    if (status === 404) {
      return new RidianError('NOT_FOUND', `Bitbucket could not find ${what}.`, 'It may have been deleted, or the token owner may not have access to it.');
    }
    if (status === 429) {
      return new RidianError('BITBUCKET_RATE_LIMIT', 'Bitbucket is limiting requests from this token.', 'Wait a few minutes, then try again.', true);
    }
    return new RidianError('BITBUCKET_ERROR', `Bitbucket returned an error (${status}) while reading ${what}.`, 'Try again in a minute.', true);
  }

  private async pages<T>(url: string, schema: z.ZodType<T>, what: string, maxPages: number): Promise<{ values: T[]; complete: boolean }> {
    const values: T[] = [];
    let next: string | undefined = url;
    for (let index = 0; next && index < maxPages; index++) {
      const response = await this.request(next, what);
      const body: { values: T[]; next?: string } = parseBody(page(schema), await response.text(), 'Bitbucket') as never;
      values.push(...body.values);
      next = body.next;
    }
    return { values, complete: !next };
  }

  async listRepositories(): Promise<RepositorySummary[]> {
    const { values } = await this.pages(
      `${BASE}/repositories/${this.workspace}?pagelen=100&sort=-updated_on`,
      repositorySchema, `the ${this.workspace} workspace`, 5,
    );
    return values
      .filter((repo) => !this.allowedRepos.length || this.allowedRepos.includes(repo.slug))
      .map((repo) => ({ slug: repo.slug, name: repo.name, language: repo.language ?? '', updatedAt: repo.updated_on ?? '' }));
  }

  async listPullRequests(slug: string, state: PullRequestState): Promise<PullRequestSummary[]> {
    const { values } = await this.pages(
      `${this.repo(slug)}/pullrequests?pagelen=50&sort=-updated_on&state=${state}`,
      pullRequestSchema, `pull requests in ${slug}`, 2,
    );
    return values.map((pr) => ({
      repoSlug: slug, prNumber: pr.id, title: pr.title, author: pr.author?.display_name ?? 'Unknown', status: pr.state,
      sourceBranch: pr.source.branch.name, destinationBranch: pr.destination.branch.name, updatedAt: pr.updated_on,
    }));
  }

  async getPullRequest(slug: string, prNumber: number): Promise<PullRequest> {
    const base = this.repo(slug);
    const response = await this.request(`${base}/pullrequests/${assertPrNumber(prNumber)}`, `pull request #${prNumber}`);
    const pr = parseBody(pullRequestSchema, await response.text(), 'Bitbucket');
    const destination = pr.destination.repository;
    if (!pr.source.commit?.hash || !pr.source.repository) {
      throw new RidianError('PR_UNAVAILABLE', `The source branch of pull request #${prNumber} is no longer available.`, 'Its fork or branch may have been deleted.');
    }
    return {
      id: `${this.workspace}/${slug}#${pr.id}`,
      repositoryId: destination?.uuid ?? `${this.workspace}/${slug}`,
      repositoryName: destination?.name ?? slug,
      repositorySlug: slug,
      workspace: this.workspace,
      prNumber: pr.id,
      title: pr.title,
      description: pr.description ?? '',
      author: pr.author?.display_name ?? 'Unknown',
      sourceBranch: pr.source.branch.name,
      destinationBranch: pr.destination.branch.name,
      sourceCommit: pr.source.commit.hash,
      destinationCommit: pr.destination.commit?.hash ?? '',
      sourceRepository: pr.source.repository.full_name,
      jiraIssueId: null,
      status: pr.state,
      url: pr.links?.html?.href ?? `https://bitbucket.org/${this.workspace}/${slug}/pull-requests/${pr.id}`,
      createdAt: pr.created_on,
      updatedAt: pr.updated_on,
    };
  }

  async getDiff(slug: string, prNumber: number): Promise<string> {
    const response = await this.request(`${this.repo(slug)}/pullrequests/${assertPrNumber(prNumber)}/diff`, `the diff of #${prNumber}`);
    const diff = await response.text();
    if (diff.length > MAX_DIFF_CHARS) {
      throw new RidianError('DIFF_TOO_LARGE', 'This pull request is too large to analyse.', 'Split it into smaller pull requests.');
    }
    return diff;
  }

  async getCommitCount(slug: string, prNumber: number): Promise<number> {
    const { values } = await this.pages(
      `${this.repo(slug)}/pullrequests/${assertPrNumber(prNumber)}/commits?pagelen=50`, z.object({ hash: z.string() }), 'commits', 4,
    );
    return values.length;
  }

  /** Reads from the source repository, which can be a fork the token also has to be able to read. */
  private sourceBase(pr: PullRequest): string {
    const [workspace, slug] = pr.sourceRepository.split('/') as [string, string];
    if (workspace === this.workspace && slug === pr.repositorySlug) return this.repo(slug);
    return `${BASE}/repositories/${assertWorkspace(workspace)}/${assertSlug(slug)}`;
  }

  async listFiles(pr: PullRequest): Promise<{ files: { path: string; size: number }[]; complete: boolean }> {
    const { values, complete } = await this.pages(
      `${this.sourceBase(pr)}/src/${encodeURIComponent(pr.sourceCommit)}/?pagelen=100&max_depth=12`,
      treeEntrySchema, 'the repository files', 40,
    );
    return {
      files: values.filter((entry) => entry.type === 'commit_file').map((entry) => ({ path: entry.path, size: entry.size ?? 0 })),
      complete,
    };
  }

  /** Reads files as text. Nothing that is read is ever run. */
  async readFiles(pr: PullRequest, paths: string[]): Promise<{ contents: Map<string, string>; failed: string[] }> {
    const base = `${this.sourceBase(pr)}/src/${encodeURIComponent(pr.sourceCommit)}`;
    const failed: string[] = [];
    const contents = new Map<string, string>();
    await mapLimit(paths, 8, async (path) => {
      try {
        const response = await this.request(`${base}/${path.split('/').map(encodeURIComponent).join('/')}`, path);
        contents.set(path, (await response.text()).replace(/\r\n/g, '\n'));
      } catch (error) {
        if (error instanceof RidianError && ['BITBUCKET_AUTH', 'BITBUCKET_RATE_LIMIT'].includes(error.code)) throw error;
        failed.push(path);
      }
    });
    return { contents, failed };
  }

  /** Build results, and per-test results when Bitbucket Pipelines published them. */
  async getCiEvidence(pr: PullRequest): Promise<CiEvidence> {
    let builds: BuildStatus[];
    try {
      const { values } = await this.pages(
        `${this.repo(pr.repositorySlug)}/pullrequests/${pr.prNumber}/statuses?pagelen=50`, statusSchema, 'build results', 1,
      );
      builds = values.map((status) => ({ name: status.name || status.key || 'Build', state: status.state, url: status.url ?? null }));
    } catch (error) {
      const reason = error instanceof RidianError ? error.message : 'Build results could not be read.';
      return { builds: null, tests: null, note: `${reason} Ridian cannot say whether any test ran.` };
    }
    try {
      return { builds, tests: await this.getPipelineTests(pr) };
    } catch {
      return { builds, tests: null };
    }
  }

  private async getPipelineTests(pr: PullRequest): Promise<ExecutedTest[] | null> {
    const base = this.sourceBase(pr);
    const pipelines = await this.pages(
      `${base}/pipelines?target.commit.hash=${encodeURIComponent(pr.sourceCommit)}&sort=-created_on&pagelen=1`,
      uuidSchema.extend({ target: z.object({ commit: z.object({ hash: z.string() }).nullish() }).nullish() }), 'pipelines', 1,
    );
    const pipeline = pipelines.values[0];
    const hash = pipeline?.target?.commit?.hash;
    // The filter is checked again here, because results from another commit would be false evidence.
    if (!pipeline || !hash || !(hash.startsWith(pr.sourceCommit) || pr.sourceCommit.startsWith(hash))) return null;
    const root = `${base}/pipelines/${encodeURIComponent(pipeline.uuid)}/steps`;
    const steps = await this.pages(`${root}?pagelen=20`, uuidSchema, 'pipeline steps', 1);
    const cases = await mapLimit(steps.values, 4, async (step) => {
      try {
        return (await this.pages(`${root}/${encodeURIComponent(step.uuid)}/test_reports/test_cases?pagelen=100`, testCaseSchema, 'test results', 5)).values;
      } catch {
        return []; // Steps without a test report answer 404.
      }
    });
    const tests = cases.flat().flatMap((item): ExecutedTest[] => {
      const state = item.status ?? item.result ?? '';
      const outcome = /SUCCESS|PASS/i.test(state) ? 'passed' : /FAIL|ERROR/i.test(state) ? 'failed' : /SKIP/i.test(state) ? 'skipped' : null;
      return outcome ? [{ name: item.name, qualifiedName: item.fully_qualified_name ?? '', outcome }] : [];
    });
    return tests.length ? tests : null;
  }
}
