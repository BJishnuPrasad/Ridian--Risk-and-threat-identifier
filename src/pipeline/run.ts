import { type AiOutcome, type LlmGateway, runAiReview, skippedAi } from '../ai/engine';
import { type DraftFinding, findBrokenCallers, findChangedSymbols, findMissingModules } from '../analysis/changes';
import { parseUnifiedDiff, toChangedFile } from '../analysis/diff';
import { analyseImpact, describeImpact, unavailableImpact } from '../analysis/impact';
import { buildGraph, isPython, isTestFile } from '../analysis/python/graph';
import { type ModuleFacts, parsePython } from '../analysis/python/parser';
import { extractIssueKeys, traceFindings, traceRequirement } from '../analysis/requirement';
import { analyseFinancialThreats, toDrafts, withoutFinancial } from '../financial/financialThreatEngine';
import { CONTROLS } from '../financial/financialThreatKnowledgeBase';
import { assessRisk, recommendActions } from '../analysis/risk';
import { findInjectionAttempts, scanSecurity } from '../analysis/security';
import { analyseTests, testFindings } from '../analysis/tests';
import type { BitbucketClient } from '../clients/bitbucket';
import type { JiraClient } from '../clients/jira';
import { RidianError } from '../shared/errors';
import type {
  AnalysisReport, JobStage, PullRequest, RequirementAnalysis, ReviewFinding, StageKey, StageState, TestAnalysis,
} from '../shared/types';

const MAX_FILES = 400;
const MAX_FILE_BYTES = 200_000;
const MAX_TOTAL_BYTES = 8_000_000;
const MAX_FINDINGS = 60;

export const STAGES: { key: StageKey; label: string }[] = [
  { key: 'pull_request', label: 'Fetching Pull Request' },
  { key: 'requirement', label: 'Retrieving Jira requirement' },
  { key: 'code', label: 'Analysing code changes' },
  { key: 'dependencies', label: 'Checking dependencies' },
  { key: 'tests', label: 'Validating tests' },
  { key: 'financial', label: 'Checking financial threats' },
  { key: 'risk', label: 'Calculating risk' },
  { key: 'report', label: 'Generating report' },
];

export const initialStages = (): JobStage[] => STAGES.map((stage) => ({ ...stage, state: 'pending' }));

export interface PipelineInput {
  reportId: string;
  repoSlug: string;
  prNumber: number;
  bitbucket: BitbucketClient;
  jira: JiraClient;
  llm: LlmGateway | null;
  model: string;
  onStage(key: StageKey, state: StageState, note?: string): Promise<void>;
  now?: () => Date;
}

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'info'];
const KIND_ORDER = ['defect', 'concern', 'suggestion'];

/** Keys in the branch and title are deliberate, so they are tried before the description. */
export function issueKeysOf(pr: PullRequest): string[] {
  return extractIssueKeys(pr.sourceBranch, pr.title, pr.description);
}

function listNote(paths: string[]): string {
  return paths.length > 3 ? `${paths.slice(0, 3).join(', ')} and ${paths.length - 3} more` : paths.join(', ');
}

export async function runAnalysis(input: PipelineInput): Promise<AnalysisReport> {
  const { bitbucket, jira, repoSlug, prNumber, onStage } = input;
  const now = input.now ?? (() => new Date());
  const started = now();
  const limitations: string[] = [];

  // 1. Pull request
  await onStage('pull_request', 'running');
  const pr = await bitbucket.getPullRequest(repoSlug, prNumber);
  const [diffText, commitCount, ci] = await Promise.all([
    bitbucket.getDiff(repoSlug, prNumber),
    bitbucket.getCommitCount(repoSlug, prNumber),
    bitbucket.getCiEvidence(pr),
  ]);
  const diffs = parseUnifiedDiff(diffText);
  if (!diffs.length) {
    throw new RidianError('EMPTY_DIFF', 'This pull request has no changes to analyse.', 'Its branch may already be merged, or it may contain only empty commits.');
  }
  const changedFiles = diffs.map(toChangedFile);
  await onStage('pull_request', 'done', `${changedFiles.length} changed ${changedFiles.length === 1 ? 'file' : 'files'}`);

  // 2. Requirement
  await onStage('requirement', 'running');
  const { requirement, note: requirementNote } = await jira.findRequirement(issueKeysOf(pr));
  pr.jiraIssueId = requirement?.key ?? null;
  if (requirementNote) limitations.push(`Requirement-aware analysis is unavailable. ${requirementNote}`);
  await onStage('requirement', requirement ? 'done' : 'warning', requirement ? `${requirement.key} ${requirement.summary}` : requirementNote ?? undefined);

  // 3. Code: read the Python files at the source commit
  await onStage('code', 'running');
  const pythonDiffs = diffs.filter((diff) => isPython(diff.path));
  let contents = new Map<string, string>();
  let coverage = { complete: true, note: '' };
  if (pythonDiffs.length) {
    const wantedFirst = pythonDiffs.filter((diff) => diff.status !== 'removed').map((diff) => diff.path);
    let tree: { files: { path: string; size: number }[]; complete: boolean };
    try {
      tree = await bitbucket.listFiles(pr);
    } catch (error) {
      if (error instanceof RidianError && ['BITBUCKET_AUTH', 'BITBUCKET_RATE_LIMIT'].includes(error.code)) throw error;
      tree = { files: [], complete: false };
    }
    const isChanged = new Set(wantedFirst);
    const others = tree.files
      .filter((file) => isPython(file.path) && !isChanged.has(file.path))
      // Shallow files first, since they are more likely to be the application than vendored code.
      .sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path));
    const picked = [...wantedFirst];
    let bytes = 0;
    let skipped = 0;
    for (const file of others) {
      if (file.size > MAX_FILE_BYTES || picked.length >= MAX_FILES || bytes + file.size > MAX_TOTAL_BYTES) skipped++;
      else {
        picked.push(file.path);
        bytes += file.size;
      }
    }
    const read = await bitbucket.readFiles(pr, picked);
    contents = read.contents;
    const unreadChanged = wantedFirst.filter((path) => !contents.has(path));
    if (unreadChanged.length) limitations.push(`These changed files could not be read: ${listNote(unreadChanged)}.`);
    const gaps = [
      tree.complete ? '' : 'the file list was cut short',
      skipped ? `${skipped} ${skipped === 1 ? 'file was' : 'files were'} over the size limit` : '',
      read.failed.length ? `${read.failed.length} could not be read` : '',
    ].filter(Boolean);
    coverage = {
      complete: !gaps.length,
      note: gaps.length
        ? `Read ${contents.size} Python files, but ${gaps.join(' and ')}. Some dependents may be missing.`
        : `Read all ${contents.size} Python ${contents.size === 1 ? 'file' : 'files'} at the source commit.`,
    };
    if (gaps.length) limitations.push(`Dependency analysis is incomplete. ${coverage.note}`);
  }

  const modules = new Map<string, ModuleFacts>();
  const unparsed: string[] = [];
  for (const [path, source] of contents) {
    const facts = parsePython(source);
    modules.set(path, facts);
    if (facts.syntaxErrors) unparsed.push(path);
  }
  const unparsedChanged = unparsed.filter((path) => pythonDiffs.some((diff) => diff.path === path));
  if (unparsedChanged.length) limitations.push(`Parts of ${listNote(unparsedChanged)} could not be parsed as Python, so some facts may be missing.`);

  const changes = findChangedSymbols(diffs, contents);
  if (changes.withoutBase.length) limitations.push(`The earlier version of ${listNote(changes.withoutBase)} could not be rebuilt, so changed functions were found from line numbers.`);
  const otherLanguages = changedFiles.filter((file) => !isPython(file.path) && /\.(?:jsx?|tsx?|java|kt|go|rb|rs|cs|php|c|cc|cpp|h|swift|scala)$/.test(file.path));
  if (otherLanguages.length) limitations.push(`Ridian parses Python only. ${listNote(otherLanguages.map((file) => file.path))} got a text review without dependency or test analysis.`);

  const security = scanSecurity(diffs);
  const injection = findInjectionAttempts(diffs, [
    { where: 'pull request description', text: `${pr.title}\n${pr.description}` },
    ...(requirement ? [{ where: 'Jira issue', text: `${requirement.summary}\n${requirement.description}` }] : []),
  ]);
  const functions = changes.symbols.filter((symbol) => symbol.kind === 'function').length;
  await onStage('code', 'done', pythonDiffs.length ? `${functions} changed ${functions === 1 ? 'function' : 'functions'}` : 'No Python files changed');

  // 4. Dependencies
  await onStage('dependencies', 'running');
  const graph = modules.size ? buildGraph(modules) : null;
  const impact = graph
    ? analyseImpact(graph, changedFiles.map((file) => file.path), changes.symbols, coverage)
    : unavailableImpact(pythonDiffs.length ? 'The changed Python files could not be read.' : 'No Python files changed, so there is no dependency graph.');
  const trace = graph && requirement ? traceRequirement(requirement, graph, changes.symbols) : [];
  const structural = graph
    ? [...findBrokenCallers(graph, changes, contents), ...findMissingModules(graph, diffs, contents)]
    : [];
  await onStage('dependencies', impact.status === 'complete' ? 'done' : 'warning', describeImpact(impact));

  // 5. Tests, then the AI review, which reads every fact gathered so far
  await onStage('tests', 'running', 'Matching tests to changed functions');
  const tests: TestAnalysis = graph
    ? analyseTests(graph, changes.symbols, ci)
    : {
      ...analyseTests(buildGraph(new Map()), [], ci),
      status: pythonDiffs.length || otherLanguages.length ? 'unavailable' : 'not_applicable',
      note: pythonDiffs.length || otherLanguages.length ? 'Tests can only be matched to Python code that Ridian can read.' : 'This PR changes no source code.',
    };
  if (tests.execution.status === 'unavailable' && tests.status !== 'not_applicable') limitations.push(tests.execution.note);
  const staticDrafts: DraftFinding[] = [...structural, ...security.findings, ...injection, ...testFindings(tests, changes.symbols)];

  const assessFinancial = (extra?: AiOutcome['financial']) => {
    if (graph) return analyseFinancialThreats(input.reportId, graph, changes, ci.tests, extra, coverage.complete && !unparsed.length);
    return pythonDiffs.length || otherLanguages.length
      ? withoutFinancial('unavailable', 'Financial threats can only be checked in Python code that Ridian can read.')
      : withoutFinancial('not_relevant', 'This PR changes no source code, so no threat checks ran.');
  };
  let financial = assessFinancial();

  let ai: AiOutcome;
  if (input.llm) {
    await onStage('tests', 'running', 'AI is reviewing the change against the requirement');
    ai = await runAiReview(input.llm, input.model, {
      pullRequest: pr, requirement, diffs, contents, graph, symbols: changes.symbols, impact, tests, trace, financial,
      staticFindings: [...staticDrafts, ...toDrafts(financial)].map((finding) => `${finding.title} (${finding.filePath ?? 'whole PR'})`),
    });
  } else ai = skippedAi('AI review is turned off in the Ridian settings. Only static analysis was used.');
  if (ai.run.status !== 'completed') limitations.push(ai.run.note);
  if (ai.truncated) limitations.push('The PR is large, so the AI review did not see all of it.');
  tests.missing.push(...ai.missing.filter((item) => !tests.missing.some((known) => known.suggestedTest === item.suggestedTest)));
  if (tests.status === 'adequate' && ai.missing.length) tests.status = 'partial';
  await onStage('tests', ai.run.status === 'completed' ? 'done' : 'warning', ai.run.status === 'completed' ? tests.note : ai.run.note);

  // 6. Financial threats: the rules again, now with what the AI review pointed out
  await onStage('financial', 'running');
  if (ai.run.status === 'completed') financial = assessFinancial(ai.financial);
  await onStage('financial', financial.status === 'unavailable' ? 'warning' : 'done', financial.note);

  // 7. Risk
  await onStage('risk', 'running');
  // A removed check that the financial engine explains in full is not listed a second time.
  const removedControls = financial.findings.filter((finding) => finding.codeEvidence.some((item) => item.note?.startsWith('Removed')));
  const general = staticDrafts.filter((draft) => draft.category !== 'security' || draft.title !== 'A check was removed' ||
    !removedControls.some((item) => draft.evidence.every((line) => CONTROLS[item.controlId].call.test(line.snippet))));
  const drafts = [...general, ...toDrafts(financial), ...ai.findings];
  let requirementAnalysis: RequirementAnalysis;
  if (!requirement) {
    requirementAnalysis = { status: 'unavailable', basis: 'none', summary: requirementNote ?? 'No Jira issue is linked.', criteria: [], trace: [] };
  } else if (ai.requirement) {
    // Wording aimed at an AI reviewer means that a clean verdict cannot be trusted.
    const tainted = injection.length > 0 && ai.requirement.status === 'satisfied';
    requirementAnalysis = {
      ...ai.requirement, basis: 'ai', trace,
      status: tainted ? 'insufficient_evidence' : ai.requirement.status,
      summary: tainted ? 'The AI found no mismatch, but this PR contains text that addresses an AI reviewer, so that result is not counted.' : ai.requirement.summary,
    };
    if (requirementAnalysis.status === 'potential_mismatch' && !ai.findings.some((finding) => finding.category === 'requirement' && finding.kind !== 'suggestion')) {
      const open = ai.requirement.criteria.filter((item) => item.status === 'contradicted' || item.status === 'not_visible');
      const anchor = changes.symbols.find((symbol) => symbol.change !== 'removed' && !isTestFile(symbol.file));
      drafts.push({
        category: 'requirement', kind: 'concern', source: 'ai', severity: 'medium',
        title: `${open.length} ${open.length === 1 ? 'criterion is' : 'criteria are'} not visibly met`,
        description: open.map((item) => `${item.criterion}: ${item.rationale}`).join('\n').slice(0, 1200),
        filePath: anchor?.file ?? null, lineNumber: anchor?.startLine ?? null,
        recommendation: 'Ask the author where each of these is handled.', confidence: 0.5,
        evidence: open.slice(0, 4).map((item) => ({ file: null, line: null, snippet: item.criterion, note: `${requirement.key} acceptance criterion` })),
      });
    }
  } else {
    const traced = graph ? traceFindings(requirement, trace, changes.symbols, graph) : [];
    drafts.push(...traced);
    requirementAnalysis = {
      status: traced.length ? 'potential_mismatch' : 'insufficient_evidence', basis: 'static', criteria: [], trace,
      summary: traced.length
        ? 'Static analysis found a part of the requirement that the changed code never reaches. The AI comparison did not run.'
        : 'The AI comparison did not run, and static analysis alone cannot say whether the requirement is met.',
    };
  }

  const findings: ReviewFinding[] = drafts
    .sort((a, b) =>
      SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || b.confidence - a.confidence)
    .slice(0, MAX_FINDINGS)
    .map((draft, index) => ({ ...draft, id: `${input.reportId}-${index + 1}`, analysisReportId: input.reportId }));

  const riskInput = { files: changedFiles, symbols: changes.symbols, impact, requirement: requirementAnalysis, tests, findings, financial };
  const risk = assessRisk(riskInput);
  if (risk.assessedWeight < 1) {
    const skipped = risk.factors.filter((factor) => factor.score === null).map((factor) => factor.label.toLowerCase());
    limitations.push(`The score leaves out ${skipped.join(' and ')}, because there was not enough information to assess ${skipped.length === 1 ? 'it' : 'them'}.`);
  }
  await onStage('risk', 'done', `${risk.score} out of 100`);

  // 8. Report
  await onStage('report', 'running');
  const finished = now();
  return {
    id: input.reportId,
    pullRequestId: pr.id,
    createdAt: finished.toISOString(),
    durationMs: finished.getTime() - started.getTime(),
    pullRequest: { ...pr, description: pr.description.slice(0, 8000) },
    requirement,
    requirementNote,
    changedFiles: changedFiles.slice(0, 300),
    changedSymbols: changes.symbols.slice(0, 200),
    commitCount,
    risk,
    riskScore: risk.score,
    riskLevel: risk.level,
    summary: ai.summary ?? staticSummary(findings, impact, tests),
    requirementStatus: requirementAnalysis.status,
    requirementAnalysis,
    dependencySummary: describeImpact(impact),
    dependencies: impact,
    testStatus: tests.status,
    tests,
    findings,
    financial,
    recommendations: recommendActions(riskInput, risk, limitations),
    ai: ai.run,
    limitations: [...new Set(limitations)],
  };
}

function staticSummary(findings: ReviewFinding[], impact: AnalysisReport['dependencies'], tests: TestAnalysis): string {
  const defects = findings.filter((finding) => finding.kind === 'defect').length;
  const concerns = findings.filter((finding) => finding.kind === 'concern').length;
  const parts = [
    defects ? `${defects} confirmed ${defects === 1 ? 'defect' : 'defects'}` : '',
    concerns ? `${concerns} ${concerns === 1 ? 'concern' : 'concerns'} to check` : '',
  ].filter(Boolean);
  const first = parts.length
    ? `Static analysis found ${parts.join(' and ')}.`
    : 'Static analysis found no problems.';
  return [first, describeImpact(impact), tests.note].join(' ');
}
