// Creates the demo on your own Atlassian site: Jira issues, two Bitbucket repositories and their pull requests.
// It writes to your accounts, so it prints the plan and does nothing until you add --yes.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const NEEDED = {
  ATLASSIAN_EMAIL: 'the email of your Atlassian account',
  JIRA_SITE: 'your site, such as your-name.atlassian.net',
  JIRA_API_TOKEN: 'an API token without scopes, for Jira',
  JIRA_PROJECT: 'the key of an existing Jira project, such as BANK',
  BITBUCKET_WORKSPACE: 'your workspace ID',
  BITBUCKET_PROJECT: 'the key of a project in that workspace',
  BITBUCKET_API_TOKEN: 'an API token with the Bitbucket scopes listed in the README',
};
const env = process.env;
const missing = Object.keys(NEEDED).filter((name) => !env[name]);
if (missing.length) {
  console.error(`Set these environment variables first:\n${missing.map((name) => `  ${name}: ${NEEDED[name]}`).join('\n')}`);
  process.exit(1);
}
// Set DEMO_REPOS to one name to create only that repository.
const slugs = (env.DEMO_REPOS ?? 'banking-api-demo,upi-payment-demo').split(',').map((name) => name.trim());
const unknown = slugs.filter((slug) => !readdirSync(join(HERE, 'pull-requests')).includes(slug));
if (unknown.length) {
  console.error(`DEMO_REPOS has a name that is not in demo/pull-requests: ${unknown.join(', ')}`);
  process.exit(1);
}
const site = env.JIRA_SITE.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
const issues = JSON.parse(readFileSync(join(HERE, 'jira-issues.json'), 'utf8'));
const repos = slugs.map((slug) => ({
  slug,
  pulls: readdirSync(join(HERE, 'pull-requests', slug)).sort().map((dir) => ({
    files: join(HERE, 'pull-requests', slug, dir, 'files'),
    ...JSON.parse(readFileSync(join(HERE, 'pull-requests', slug, dir, 'pull-request.json'), 'utf8')),
  })),
}));

console.log(`This will create:
  Jira:      up to ${issues.length} issues in ${env.JIRA_PROJECT} on ${site} (existing ones with the same summary are reused)
${repos.map(({ slug, pulls }) => `  Bitbucket: the private repository ${env.BITBUCKET_WORKSPACE}/${slug}, with ${pulls.length} branches and pull requests`).join('\n')}`);
if (!process.argv.includes('--yes')) {
  console.log('\nNothing has been created. Run it again with --yes to go ahead.');
  process.exit(0);
}

async function call(url, token, method = 'GET', body) {
  const response = await fetch(url, {
    method,
    headers: { Authorization: `Basic ${Buffer.from(`${env.ATLASSIAN_EMAIL}:${token}`).toString('base64')}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${new URL(url).pathname} answered ${response.status}: ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : null;
}
const jira = (path, method, body) => call(`https://${site}/rest/api/3${path}`, env.JIRA_API_TOKEN, method, body);
const bitbucket = (slug, path, method, body) => call(`https://api.bitbucket.org/2.0/repositories/${env.BITBUCKET_WORKSPACE}/${slug}${path}`, env.BITBUCKET_API_TOKEN, method, body);

const paragraph = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const keys = new Map();
const { issueTypes } = await jira(`/issue/createmeta/${encodeURIComponent(env.JIRA_PROJECT)}/issuetypes`);
for (const issue of issues) {
  const jql = `project = "${env.JIRA_PROJECT}" AND summary ~ "\\"${issue.summary}\\""`;
  const found = await jira(`/search/jql?fields=summary&jql=${encodeURIComponent(jql)}`);
  const same = found.issues.find((item) => item.fields.summary === issue.summary);
  if (same) {
    keys.set(issue.key, same.key);
    console.log(`Using ${same.key} for ${issue.key}`);
    continue;
  }
  const type = issueTypes.find((item) => item.name === issue.type) ?? issueTypes.find((item) => !item.subtask);
  const created = await jira('/issue', 'POST', { fields: {
    project: { key: env.JIRA_PROJECT }, issuetype: { id: type.id }, summary: issue.summary,
    description: { type: 'doc', version: 1, content: [
      paragraph(issue.description),
      { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Acceptance criteria' }] },
      { type: 'bulletList', content: issue.acceptanceCriteria.map((text) => ({ type: 'listItem', content: [paragraph(text)] })) },
    ] },
  } });
  keys.set(issue.key, created.key);
  console.log(`Created ${created.key} for ${issue.key}`);
}
// Jira picks issue numbers, so branch names and titles use whatever keys it gave.
const withKeys = (text) => text.replace(/\b(?:BANK|UPI)-\d+/g, (key) => keys.get(key) ?? key);

for (const { slug, pulls } of repos) {
  await bitbucket(slug, '', 'POST', { scm: 'git', is_private: true, project: { key: env.BITBUCKET_PROJECT }, mainbranch: { type: 'branch', name: 'main' } });
  console.log(`Created the repository ${slug}`);

  const work = mkdtempSync(join(tmpdir(), 'ridian-demo-'));
  const root = join(work, 'repo');
  try {
    // The token is handed to git through its environment, so it never appears in a command line or in .git/config.
    cpSync(join(HERE, slug), root, { recursive: true, filter: (path) => !/__pycache__|\.pytest_cache/.test(path) });
    const helper = `!f() { echo username=x-bitbucket-api-token-auth; echo "password=$RIDIAN_DEMO_TOKEN"; }; f`;
    const git = (...args) => execFileSync('git', ['-c', 'credential.helper=', '-c', `credential.helper=${helper}`, '-c', 'user.name=Ridian demo', '-c', `user.email=${env.ATLASSIAN_EMAIL}`, '-c', 'commit.gpgsign=false', ...args],
      { cwd: root, stdio: ['ignore', 'ignore', 'inherit'], env: { ...env, RIDIAN_DEMO_TOKEN: env.BITBUCKET_API_TOKEN, GIT_TERMINAL_PROMPT: '0' } });
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'First version');
    git('remote', 'add', 'origin', `https://bitbucket.org/${env.BITBUCKET_WORKSPACE}/${slug}.git`);
    git('push', '-q', 'origin', 'main');
    for (const pull of pulls) {
      const branch = withKeys(pull.branch);
      git('checkout', '-q', '-b', branch, 'main');
      cpSync(pull.files, root, { recursive: true });
      git('add', '-A');
      git('commit', '-q', '-m', withKeys(pull.commit));
      git('push', '-q', 'origin', branch);
      const created = await bitbucket(slug, '/pullrequests', 'POST', {
        title: withKeys(pull.title), description: withKeys(pull.description),
        source: { branch: { name: branch } }, destination: { branch: { name: 'main' } },
      });
      console.log(`Opened #${created.id} ${created.title}`);
      git('checkout', '-q', 'main');
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
console.log('\nDone. Open Ridian in Jira, choose upi-payment-demo, and analyse the one-tap payment pull request.');
