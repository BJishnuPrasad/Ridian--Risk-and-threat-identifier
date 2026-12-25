import type { ChangedSymbol, JiraRequirement, RequirementTraceTerm } from '../shared/types';
import type { DraftFinding } from './changes';
import { type CodeGraph, callersOf, isTestFile, reachableFrom } from './python/graph';

/** Not issue keys, though they look like them. */
const NOT_PROJECTS = new Set(['UTF', 'ISO', 'SHA', 'RFC', 'CVE', 'HTTP', 'TLS', 'AES', 'RSA', 'PEP', 'COVID']);

export function extractIssueKeys(...sources: string[]): string[] {
  const keys: string[] = [];
  for (const source of sources) {
    // Branch names are often lower case, such as feature/bank-101-otp.
    for (const match of source.matchAll(/(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9_]{1,9})-(\d{1,7})(?![A-Za-z0-9]*\.[0-9])(?![A-Za-z0-9])/g)) {
      const project = match[1]!.toUpperCase();
      if (NOT_PROJECTS.has(project)) continue;
      const key = `${project}-${match[2]}`;
      if (!keys.includes(key)) keys.push(key);
    }
  }
  return keys;
}

const STOP_WORDS = new Set(
  `a an and any are as at be been before after being by can cannot could do does for from given had has have if in into is it its
  just may more must new no not of on only or our out over per same shall should so some such than that the their them then there
  these they this those to under up use used user users using via was we were when where which while who will with within without
  would you your ensure allow able make sure also all each every other one two first system application app service feature
  page value data code error message get set add update create delete change need needs request response return returns`
    .split(/\s+/),
);

const stem = (word: string) =>
  word.length > 5 ? word.replace(/(?:ications?|ing|ed|ies|es|s|ation|tion)$/, '') : word.replace(/s$/, '');
const split = (name: string) =>
  name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * Looks for ideas the requirement names that the repository already has functions for, and checks
 * whether the changed code, its callers or its callees ever use them. This is evidence for a
 * reviewer, not a verdict: a missing link may be enforced somewhere static analysis cannot see.
 */
export function traceRequirement(
  requirement: JiraRequirement,
  graph: CodeGraph,
  symbols: ChangedSymbol[],
): RequirementTraceTerm[] {
  const starts = symbols
    .filter((symbol) => symbol.kind === 'function' && symbol.change !== 'removed' && !isTestFile(symbol.file))
    .map((symbol) => ({ file: symbol.file, symbol: symbol.name }));
  if (!starts.length) return [];

  const text = [requirement.summary, ...requirement.acceptanceCriteria, requirement.acceptanceCriteria.length ? '' : requirement.description].join(' ');
  const terms = [...new Set(split(text).filter((word) => word.length > 2 && !STOP_WORDS.has(word) && !/^\d+$/.test(word)))];

  const functions = [...graph.modules].filter(([file]) => !isTestFile(file))
    .flatMap(([file, facts]) => facts.functions.map((fn) => ({ file, fn, stems: new Set(split(fn.qualname).map(stem)) })));

  const nearby = reachableFrom(graph, starts, 3);
  for (const start of starts) {
    for (const call of callersOf(graph, start.file, start.symbol)) {
      if (!call.fromFunction || isTestFile(call.fromFile)) continue;
      for (const [key, target] of reachableFrom(graph, [{ file: call.fromFile, symbol: call.fromFunction }], 2)) nearby.set(key, target);
    }
  }
  const nearbyStems = new Set<string>();
  for (const { file, symbol } of nearby.values()) {
    const fn = graph.modules.get(file)?.functions.find((candidate) => candidate.qualname === symbol);
    for (const word of [...split(symbol), ...(fn?.names ?? []).flatMap(split)]) nearbyStems.add(stem(word));
  }

  return terms.flatMap((term) => {
    const root = stem(term);
    const definedIn = functions.filter(({ stems }) => stems.has(root)).map(({ file, fn }) => `${file}:${fn.qualname}`);
    if (!definedIn.length) return [];
    return [{ term, definedIn: definedIn.slice(0, 5), reachedFromChange: nearbyStems.has(root) }];
  }).slice(0, 12);
}

export function traceFindings(
  requirement: JiraRequirement,
  trace: RequirementTraceTerm[],
  symbols: ChangedSymbol[],
  graph: CodeGraph,
): DraftFinding[] {
  const missed = trace.filter((item) => !item.reachedFromChange);
  // The change must be about this requirement: at least one of its other terms has to match.
  if (!missed.length || missed.length === trace.length) return [];
  const targets = symbols.filter((item) => item.kind === 'function' && item.change !== 'removed' && !isTestFile(item.file));
  if (!targets.length) return [];
  // Terms from the summary that already have code in a changed file are the most telling, so they lead.
  const summary = new Set(split(requirement.summary));
  const files = new Set(targets.map((item) => item.file));
  const near = (item: RequirementTraceTerm) => item.definedIn.some((place) => files.has(place.split(':')[0]!));
  const rank = (item: RequirementTraceTerm) => Number(summary.has(item.term)) * 2 + Number(near(item));
  const best = Math.max(...missed.map(rank));
  const unmet = missed.filter((item) => rank(item) === best).slice(0, 3);
  const symbol = targets.find((item) => unmet.some((term) => term.definedIn.some((place) => place.startsWith(`${item.file}:`)))) ?? targets[0]!;
  const where = [...new Set(unmet.flatMap((item) => item.definedIn))].slice(0, 4);
  const terms = unmet.map((item) => `"${item.term}"`).join(' and ');
  return [{
    category: 'requirement', kind: 'concern', source: 'static', severity: 'medium',
    title: `${requirement.key} mentions ${terms}, but the changed code never reaches ${unmet.length === 1 ? 'it' : 'them'}`,
    description: `The repository has code for this (${where.map((item) => item.split(':')[1]).join(', ')}). Ridian followed the calls made by the changed functions and their callers, and none of them use it. It may be enforced somewhere static analysis cannot see.`,
    filePath: symbol.file, lineNumber: symbol.startLine,
    recommendation: `Ask the author where ${terms} ${unmet.length === 1 ? 'is' : 'are'} handled for ${symbol.name}.`,
    confidence: 0.55,
    evidence: where.map((item) => {
      const [file, name] = item.split(':') as [string, string];
      const fn = graph.modules.get(file)?.functions.find((candidate) => candidate.qualname === name);
      return { file, line: fn?.startLine ?? null, snippet: `def ${name.split('.').pop()}(...)`, note: 'Exists, but is not on any path through the change' };
    }),
  }];
}
