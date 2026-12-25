import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import type { HttpResponse } from '../src/clients/http';

/**
 * Answers the Bitbucket and Jira requests Ridian makes, from the files in demo/ and a real git
 * repository built out of them. Used by the integration tests and by `npm run preview`.
 * Nothing in src/ imports this, so it never ships with the app.
 */

const DEMO = join(import.meta.dirname, '../demo');
const API = 'https://api.bitbucket.org/2.0';
export const WORKSPACE = 'ridian-demo';
export const REPO = 'banking-api-demo';
export const UPI_REPO = 'upi-payment-demo';

interface FakePr { number: number; branch: string; title: string; description: string; hash: string; diff: string; files: Map<string, string> }

function reply(status: number, body: unknown, headers: Record<string, string> = {}): HttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

function readTree(root: string, dir = root, out = new Map<string, string>()): Map<string, string> {
  for (const name of readdirSync(dir)) {
    if (name === '.git' || name === '__pycache__' || name === '.pytest_cache') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) readTree(root, path, out);
    else out.set(relative(root, path).split('\\').join('/'), readFileSync(path, 'utf8'));
  }
  return out;
}

export interface FakeOptions {
  /** Replaces a reply. Return undefined to use the normal one. */
  intercept?: (url: string) => HttpResponse | undefined;
  /** Test cases to publish through Bitbucket Pipelines, by `repository#number`. */
  ci?: Record<string, { name: string; status: string }[]>;
}

function buildRepo(slug: string) {
  const root = mkdtempSync(join(tmpdir(), 'ridian-demo-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Demo', '-c', 'user.email=demo@example.com', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  cpSync(join(DEMO, slug), root, { recursive: true, filter: (path) => !/__pycache__|\.pytest_cache/.test(path) });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'First version');
  const main = git('rev-parse', 'main').trim();
  const prs = readdirSync(join(DEMO, 'pull-requests', slug)).sort().map((dir, index): FakePr => {
    const source = join(DEMO, 'pull-requests', slug, dir);
    const meta = JSON.parse(readFileSync(join(source, 'pull-request.json'), 'utf8')) as { branch: string; title: string; description: string; commit: string };
    git('checkout', '-q', '-b', meta.branch, 'main');
    cpSync(join(source, 'files'), root, { recursive: true });
    git('add', '-A');
    git('commit', '-q', '-m', meta.commit);
    const pr = { number: index + 1, ...meta, hash: git('rev-parse', 'HEAD').trim(), diff: git('diff', `main...${meta.branch}`), files: readTree(root) };
    git('checkout', '-q', 'main');
    return pr;
  });
  return { slug, main, prs };
}
/** Built once per process, because each one takes a few seconds of git work. */
let built: FakeRepo[] | undefined;
type FakeRepo = ReturnType<typeof buildRepo>;

export function createFakeAtlassian(options: FakeOptions = {}) {
  const repos = (built ??= readdirSync(join(DEMO, 'pull-requests')).sort().map(buildRepo));
  const issues = JSON.parse(readFileSync(join(DEMO, 'jira-issues.json'), 'utf8')) as { key: string; type: string; summary: string; description: string; acceptanceCriteria: string[] }[];

  const prBody = ({ slug, main }: FakeRepo, pr: FakePr) => {
    const repository = { full_name: `${WORKSPACE}/${slug}`, name: slug, uuid: `{${slug}}` };
    return {
      id: pr.number, title: pr.title, description: pr.description, state: 'OPEN', author: { display_name: 'Demo Author' },
      source: { branch: { name: pr.branch }, commit: { hash: pr.hash.slice(0, 12) }, repository },
      destination: { branch: { name: 'main' }, commit: { hash: main.slice(0, 12) }, repository },
      created_on: '2026-12-21T09:00:00Z', updated_on: `2026-12-22T0${pr.number}:00:00Z`,
      links: { html: { href: `https://bitbucket.org/${WORKSPACE}/${slug}/pull-requests/${pr.number}` } },
    };
  };

  const requests: string[] = [];
  const bitbucket = async (url: string): Promise<HttpResponse> => {
    requests.push(url);
    const custom = options.intercept?.(url);
    if (custom) return custom;
    const { pathname, searchParams } = new URL(url);
    const path = pathname.replace('/2.0', '');
    if (path === `/repositories/${WORKSPACE}`) return reply(200, { values: repos.map(({ slug }) => ({ slug, name: slug, language: 'python', updated_on: '2026-12-22T09:00:00Z' })) });
    const repo = repos.find(({ slug }) => path.startsWith(`/repositories/${WORKSPACE}/${slug}/`));
    if (!repo) return reply(404, {});
    const { prs } = repo;
    const base = `/repositories/${WORKSPACE}/${repo.slug}`;
    const rest = path.slice(base.length + 1);
    if (rest === 'pullrequests') return reply(200, { values: searchParams.get('state') === 'OPEN' ? prs.map((pr) => prBody(repo, pr)) : [] });

    const match = /^pullrequests\/(\d+)(?:\/(\w+))?$/.exec(rest);
    if (match) {
      const pr = prs.find((item) => item.number === Number(match[1]));
      if (!pr) return reply(404, {});
      if (!match[2]) return reply(200, prBody(repo, pr));
      if (match[2] === 'commits') return reply(200, { values: [{ hash: pr.hash }] });
      if (match[2] === 'diff') return reply(302, '', { location: `${API}${base}/diff/${pr.number}` });
      if (match[2] === 'statuses') {
        const cases = options.ci?.[`${repo.slug}#${pr.number}`];
        return reply(200, { values: cases ? [{ key: 'build', name: 'Unit tests', state: cases.some((item) => item.status === 'FAILED') ? 'FAILED' : 'SUCCESSFUL', url: 'https://bitbucket.org' }] : [] });
      }
    }
    if (rest.startsWith('diff/')) return reply(200, prs[Number(rest.slice(5)) - 1]!.diff);

    const src = /^src\/([0-9a-f]+)\/(.*)$/.exec(rest);
    if (src) {
      const pr = prs.find((item) => item.hash.startsWith(src[1]!));
      if (!pr) return reply(404, {});
      if (src[2]) {
        const file = pr.files.get(decodeURIComponent(src[2]));
        return file === undefined ? reply(404, {}) : reply(200, file);
      }
      // Two pages, so paging is exercised.
      const all = [...pr.files].map(([name, text]) => ({ type: 'commit_file', path: name, size: text.length }));
      return searchParams.get('page') === '2'
        ? reply(200, { values: all.slice(5) })
        : reply(200, { values: all.slice(0, 5), next: `${url}&page=2` });
    }
    if (rest === 'pipelines') {
      const pr = prs.find((item) => item.hash.startsWith(searchParams.get('target.commit.hash') ?? '-'));
      return reply(200, { values: pr && options.ci?.[`${repo.slug}#${pr.number}`] ? [{ uuid: `{p${pr.number}}`, target: { commit: { hash: pr.hash } } }] : [] });
    }
    const pipeline = /^pipelines\/%7Bp(\d+)%7D\/steps(\/.*)?$/.exec(rest);
    if (pipeline) return reply(200, { values: pipeline[2] ? options.ci![`${repo.slug}#${pipeline[1]}`] : [{ uuid: '{s}' }] });
    return reply(404, {});
  };

  const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const jira = async (path: string): Promise<HttpResponse> => {
    const url = new URL(path, 'https://jira.invalid');
    if (url.pathname === '/rest/api/3/field') return reply(200, [{ id: 'summary', name: 'Summary' }]);
    if (url.pathname === '/rest/api/3/mypermissions') return reply(200, { permissions: { ADMINISTER: { havePermission: true } } });
    const issue = issues.find((item) => url.pathname === `/rest/api/3/issue/${item.key}`);
    if (!issue) return reply(404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'] });
    return reply(200, {
      key: issue.key,
      fields: {
        summary: issue.summary, status: { name: 'In Review' }, issuetype: { name: issue.type }, issuelinks: [],
        description: { type: 'doc', version: 1, content: [
          paragraph(issue.description),
          { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Acceptance criteria' }] },
          { type: 'bulletList', content: issue.acceptanceCriteria.map((text) => ({ type: 'listItem', content: [paragraph(text)] })) },
        ] },
      },
    });
  };
  return { bitbucket, jira, requests };
}

export { reply };
