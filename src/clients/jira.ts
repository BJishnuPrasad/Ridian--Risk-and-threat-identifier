import { z } from 'zod';
import { RidianError } from '../shared/errors';
import type { JiraRequirement } from '../shared/types';
import { type HttpResponse, parseBody } from './http';

/** `path` always starts with /rest/api/3 and is built here from validated parts only. */
export type JiraFetch = (path: string) => Promise<HttpResponse>;

interface AdfNode {
  type?: string;
  text?: string;
  content?: AdfNode[];
  attrs?: Record<string, unknown>;
}

const status = z.object({ name: z.string() }).nullish();
const linked = z.object({ key: z.string(), fields: z.object({ summary: z.string().nullish(), status }).nullish() });
const issueSchema = z.object({
  key: z.string(),
  self: z.string().nullish(),
  fields: z.object({
    summary: z.string().nullish(),
    description: z.unknown(),
    status,
    issuetype: z.object({ name: z.string() }).nullish(),
    parent: linked.nullish(),
    issuelinks: z.array(z.object({
      type: z.object({ inward: z.string().nullish(), outward: z.string().nullish() }).nullish(),
      inwardIssue: linked.nullish(),
      outwardIssue: linked.nullish(),
    })).nullish(),
  }).catchall(z.unknown()),
});
const fieldsSchema = z.array(z.object({ id: z.string(), name: z.string() }));

const BLOCKS = new Set(['paragraph', 'heading', 'listItem', 'taskItem', 'codeBlock', 'blockquote', 'tableRow', 'panel', 'rule']);

/** Atlassian Document Format to plain text, one block per line. List items start with "- ". */
export function adfToText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  const lines: string[] = [];
  let line = '';
  const flush = () => {
    if (line.trim()) lines.push(line.replace(/\s+$/, ''));
    line = '';
  };
  const walk = (node: AdfNode, depth: number) => {
    if (depth > 40) return;
    if (node.type === 'text') line += node.text ?? '';
    else if (node.type === 'hardBreak') flush();
    else if (['mention', 'emoji', 'status', 'date'].includes(node.type ?? '')) line += String(node.attrs?.text ?? '');
    else if (node.type === 'inlineCard') line += String(node.attrs?.url ?? '');
    const block = BLOCKS.has(node.type ?? '');
    if (node.type === 'listItem' || node.type === 'taskItem') {
      flush();
      line = '- ';
    } else if (block && line !== '- ') flush();
    if (node.type === 'heading') line += '# ';
    for (const child of node.content ?? []) {
      walk(child, depth + 1);
      if (node.type === 'tableRow') line += ' ';
    }
    if (block) flush();
  };
  walk(value as AdfNode, 0);
  flush();
  return lines.join('\n');
}

const asItem = (line: string) => line.replace(/^\s*(?:[-*•]|\d+[.)]|\[[ x]?\])\s+/i, '').trim();

/** Reads criteria from a heading, a labelled list or Given/When/Then lines. */
export function criteriaFromText(text: string): string[] {
  const lines = text.split('\n').map((line) => line.trim());
  const start = lines.findIndex((line) => /^(?:#+\s*)?(?:acceptance criteria|definition of done|AC)\s*:?\s*$/i.test(line.replace(/\*/g, '')));
  if (start >= 0) {
    const out: string[] = [];
    for (const line of lines.slice(start + 1)) {
      if (!line) continue;
      if (/^#+\s/.test(line)) break;
      out.push(asItem(line));
    }
    return out.filter(Boolean).slice(0, 25);
  }
  const inline = lines.find((line) => /^acceptance criteria\s*:\s*\S/i.test(line));
  if (inline) return [inline.replace(/^acceptance criteria\s*:\s*/i, '')];
  const joined: string[] = [];
  for (const line of lines.map(asItem)) {
    if (/^(?:scenario|given)\b/i.test(line)) joined.push(line);
    else if (/^(?:when|then|and|but)\b/i.test(line) && joined.length) joined[joined.length - 1] += ` ${line}`;
  }
  return joined.filter((line) => /\bthen\b/i.test(line)).slice(0, 25);
}

const linesOf = (text: string) => text.split('\n').map(asItem).filter(Boolean).slice(0, 25);

export class JiraClient {
  constructor(private readonly fetch: JiraFetch) {}

  private async get(path: string, what: string): Promise<string> {
    let response: HttpResponse;
    try {
      response = await this.fetch(path);
    } catch (error) {
      console.error('[ridian] Jira request failed', error);
      throw new RidianError('JIRA_UNREACHABLE', 'Ridian could not reach Jira.', 'Try again in a minute.', true);
    }
    if (response.ok) return response.text();
    if (response.status === 404) throw new RidianError('JIRA_NOT_FOUND', `Jira could not find ${what}, or it is not visible.`);
    if (response.status === 401 || response.status === 403) {
      throw new RidianError('JIRA_FORBIDDEN', `Jira did not allow access to ${what}.`, 'Check the project permissions and that Ridian has been approved on this site.');
    }
    throw new RidianError('JIRA_ERROR', `Jira returned an error (${response.status}) while reading ${what}.`, 'Try again in a minute.', true);
  }

  async canView(key: string): Promise<boolean> {
    try {
      await this.get(`/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary`, key);
      return true;
    } catch (error) {
      if (error instanceof RidianError && ['JIRA_NOT_FOUND', 'JIRA_FORBIDDEN'].includes(error.code)) return false;
      throw error;
    }
  }

  async isAdmin(): Promise<boolean> {
    const schema = z.object({ permissions: z.object({ ADMINISTER: z.object({ havePermission: z.boolean() }) }) });
    const body = parseBody(schema, await this.get('/rest/api/3/mypermissions?permissions=ADMINISTER', 'your permissions'), 'Jira');
    return body.permissions.ADMINISTER.havePermission;
  }

  private async criteriaFields(): Promise<string[]> {
    try {
      const fields = parseBody(fieldsSchema, await this.get('/rest/api/3/field', 'the field list'), 'Jira');
      return fields.filter((field) => /^acceptance criteria/i.test(field.name.trim())).map((field) => field.id).filter((id) => /^\w+$/.test(id));
    } catch {
      return []; // Criteria can still come from the description.
    }
  }

  async getRequirement(key: string): Promise<JiraRequirement> {
    const custom = await this.criteriaFields();
    const fields = ['summary', 'description', 'status', 'issuetype', 'issuelinks', 'parent', ...custom].join(',');
    const issue = parseBody(issueSchema, await this.get(`/rest/api/3/issue/${encodeURIComponent(key)}?fields=${fields}`, key), 'Jira');
    const description = adfToText(issue.fields.description);
    const fromField = custom.flatMap((id) => linesOf(adfToText(issue.fields[id])));
    const fromDescription = fromField.length ? [] : criteriaFromText(description);

    const related: JiraRequirement['related'] = [];
    const add = (item: z.infer<typeof linked> | null | undefined, relationship: string) => {
      if (item) related.push({ key: item.key, summary: item.fields?.summary ?? '', status: item.fields?.status?.name ?? '', relationship });
    };
    add(issue.fields.parent, 'parent');
    for (const link of issue.fields.issuelinks ?? []) {
      add(link.inwardIssue, link.type?.inward ?? 'relates to');
      add(link.outwardIssue, link.type?.outward ?? 'relates to');
    }
    return {
      key: issue.key,
      summary: issue.fields.summary ?? '',
      description: description.slice(0, 12_000),
      acceptanceCriteria: fromField.length ? fromField : fromDescription,
      acceptanceCriteriaSource: fromField.length ? 'custom field' : fromDescription.length ? 'description' : 'none',
      status: issue.fields.status?.name ?? 'Unknown',
      issueType: issue.fields.issuetype?.name ?? 'Issue',
      related: related.slice(0, 15),
      url: `/browse/${issue.key}`,
    };
  }

  /** Tries keys in order, since text such as "UTF-8" can look like a key. */
  async findRequirement(keys: string[]): Promise<{ requirement: JiraRequirement | null; note: string | null }> {
    if (!keys.length) {
      return { requirement: null, note: 'No Jira issue is linked. Ridian looked for a key such as BANK-101 in the branch name, title and description.' };
    }
    const missed: string[] = [];
    for (const key of keys.slice(0, 5)) {
      try {
        return { requirement: await this.getRequirement(key), note: null };
      } catch (error) {
        if (!(error instanceof RidianError)) throw error;
        if (!['JIRA_NOT_FOUND', 'JIRA_FORBIDDEN'].includes(error.code)) {
          return { requirement: null, note: `${error.message} The requirement was not checked.` };
        }
        missed.push(key);
      }
    }
    return { requirement: null, note: `The pull request refers to ${missed.join(', ')}, but Jira could not find ${missed.length === 1 ? 'it' : 'them'} or Ridian is not allowed to see ${missed.length === 1 ? 'it' : 'them'}.` };
  }
}
