import { describe, expect, it } from 'vitest';
import { createFakeAtlassian, REPO, reply, WORKSPACE, type FakeOptions } from '../../dev/fake-atlassian';
import { type LlmGateway, locateQuote, pickModel } from '../../src/ai/engine';
import type { AiReview } from '../../src/ai/schema';
import { BitbucketClient } from '../../src/clients/bitbucket';
import { JiraClient } from '../../src/clients/jira';
import { runAnalysis } from '../../src/pipeline/run';
import type { AnalysisReport, StageKey, StageState } from '../../src/shared/types';

/** Scripted replies stand in for the model. They test how Ridian handles answers, not how good the model is. */
const review = (over: Partial<AiReview> = {}): AiReview => ({
  change_intent: 'Drops the current password from the reset flow.',
  requirement_analysis: { status: 'satisfied', summary: 'Looks fine.', criteria: [], findings: [] },
  code_findings: [],
  financial_analysis: { findings: [], controls_seen: [] },
  test_analysis: { status: 'insufficient', summary: 'None.', missing_scenarios: [] },
  summary: 'A short summary for the reviewer.',
  ...over,
});
const otpFinding: AiReview['requirement_analysis']['findings'][number] = {
  title: 'Missing OTP verification', severity: 'critical', kind: 'defect', basis: 'absent_from_code', file: 'authentication.py', line: 1,
  evidence_quote: 'user.password = hash_password(new_password)', explanation: 'BANK-101 asks for a verified OTP first.', recommendation: 'Call verify_otp first.', confidence: 0.95,
};
const llmReplying = (...answers: unknown[]): LlmGateway & { prompts: string[] } => {
  const prompts: string[] = [];
  return {
    prompts,
    list: async () => ({ models: [{ model: 'claude-test-1', status: 'active' }] }),
    chat: async (prompt) => {
      prompts.push(prompt.messages.map((message) => message.content).join('\n'));
      const answer = answers[Math.min(prompts.length, answers.length) - 1];
      if (answer instanceof Error) throw answer;
      return { choices: [{ message: { tool_calls: [{ function: { name: 'submit_review', arguments: answer } }] } }] };
    },
  };
};

async function analyse(prNumber: number, llm: LlmGateway | null = null, options: FakeOptions = {}): Promise<{ report: AnalysisReport; stages: [StageKey, StageState][]; requests: string[] }> {
  const fake = createFakeAtlassian(options);
  const stages: [StageKey, StageState][] = [];
  const report = await runAnalysis({
    reportId: '00000000-0000-4000-8000-000000000000', repoSlug: REPO, prNumber, llm, model: 'auto',
    bitbucket: new BitbucketClient((url) => fake.bitbucket(url), 'token', WORKSPACE), jira: new JiraClient(fake.jira),
    onStage: async (key, state) => void stages.push([key, state]),
  });
  return { report, stages, requests: fake.requests };
}
const failing = (status: number, part: string): FakeOptions => ({ intercept: (url) => (url.includes(part) ? reply(status, {}) : undefined) });

describe('BANK-101, without AI', () => {
  it('finds the unreached OTP check, the dependents and the missing test from the code alone', async () => {
    const { report, stages } = await analyse(1);
    expect(report.requirement?.acceptanceCriteria).toHaveLength(3);
    expect(report.changedSymbols.map((item) => item.name)).toEqual(expect.arrayContaining(['reset_password', 'change_password']));
    const trace = report.requirementAnalysis.trace.find((item) => item.term === 'otp');
    expect(trace?.reachedFromChange).toBe(false);
    expect(report.requirementStatus).toBe('potential_mismatch');
    const states = Object.fromEntries(report.dependencies.nodes.map((node) => [node.id, node.state]));
    expect(states['payment_service.py']).toBeDefined();
    expect(states['mobile_api.py']).toBeDefined();
    expect(states['reporting.py']).toBeUndefined();
    expect(report.findings.map((item) => item.title)).toEqual(expect.arrayContaining(['reset_password no longer has an identity check', 'No test calls reset_password']));
    expect(report.ai.status).toBe('skipped');
    expect(stages.filter(([, state]) => state === 'running').map(([key]) => key)).toEqual(['pull_request', 'requirement', 'code', 'dependencies', 'tests', 'tests', 'financial', 'risk', 'report'].filter((key, index, all) => !(key === 'tests' && all[index - 1] === 'tests')));
  });
  it('gives every finding evidence', async () => {
    const { report } = await analyse(1);
    for (const item of report.findings) expect(item.evidence.length, item.title).toBeGreaterThan(0);
  });
});

describe('AI review', () => {
  const withOtp = review({ requirement_analysis: { status: 'mismatch', summary: 'No OTP check.', criteria: [], findings: [otpFinding] } });
  it('keeps a finding with real evidence, corrects its line and downgrades a claim about missing code', async () => {
    const { report } = await analyse(1, llmReplying(withOtp));
    const found = report.findings.find((item) => item.source === 'ai')!;
    expect(found).toMatchObject({ kind: 'concern', severity: 'high', confidence: 0.9, filePath: 'authentication.py' });
    expect(found.lineNumber).toBeGreaterThan(40); // the model said line 1
    expect(report.requirementStatus).toBe('potential_mismatch');
    expect(report.riskScore).toBeGreaterThanOrEqual(60);
  });
  it('drops findings that quote code which does not exist', async () => {
    const fake = { ...otpFinding, evidence_quote: 'db.drop_all_tables()' };
    const { report } = await analyse(1, llmReplying(review({ requirement_analysis: { ...withOtp.requirement_analysis, findings: [fake, { ...fake, file: 'nope.py' }] } })));
    expect(report.ai.discardedFindings).toBe(2);
    expect(report.requirementStatus).toBe('insufficient_evidence');
  });
  it('asks once more after an invalid answer, then gives up', async () => {
    const second = llmReplying({ nonsense: true }, withOtp);
    expect((await analyse(1, second)).report.ai.status).toBe('completed');
    expect(second.prompts[1]).toContain('was rejected');
    const { report } = await analyse(1, llmReplying({ nonsense: true }));
    expect(report.ai.status).toBe('invalid_response');
    expect(report.requirementAnalysis.basis).toBe('static');
  });
  it('still produces a report when the model is unreachable', async () => {
    const { report } = await analyse(2, llmReplying(new Error('503')));
    expect(report.ai.status).toBe('unavailable');
    expect(report.limitations.join()).toContain('Only static analysis');
  });
  it('shows the model verify_otp and the requirement, inside untrusted markers', async () => {
    const llm = llmReplying(review());
    await analyse(1, llm);
    expect(llm.prompts[0]).toContain('def verify_otp');
    expect(llm.prompts[0]).toMatch(/<<UNTRUSTED JIRA REQUIREMENT [0-9a-f]{18}>>\nBANK-101/);
  });
});

describe('other pull requests take other paths', () => {
  it('partial refunds have linked tests, and CI results upgrade them', async () => {
    const plain = (await analyse(2)).report;
    expect(plain.tests.coverage.every((item) => item.level === 'associated')).toBe(true);
    const ci = { [`${REPO}#2`]: ['test_partial_refund', 'test_refund_cannot_exceed_the_payment'].map((name) => ({ name, status: 'SUCCESSFUL' })) };
    const ran = (await analyse(2, null, { ci })).report;
    expect(ran.tests.coverage.every((item) => item.level === 'executed_passed')).toBe(true);
    expect(ran.riskScore).toBeLessThan(plain.riskScore);
  });
  it('a PR with no ticket says so and scores low', async () => {
    const { report } = await analyse(3);
    expect(report.requirement).toBeNull();
    expect(report.requirementStatus).toBe('unavailable');
    expect(report.requirementNote).toContain('No Jira issue is linked');
    expect(report.riskLevel).toBe('low');
  });
  it('a rename that misses a caller is a confirmed defect', async () => {
    const { report } = await analyse(4);
    expect(report.findings[0]).toMatchObject({ kind: 'defect', severity: 'critical', filePath: 'payment_service.py' });
    expect(report.riskLevel).toBe('critical');
  });
});

describe('failures', () => {
  it.each([
    [401, '/pullrequests/1', 'BITBUCKET_AUTH'], [403, '/pullrequests/1', 'BITBUCKET_FORBIDDEN'], [404, '/pullrequests/1', 'NOT_FOUND'],
    [429, '/pullrequests/1', 'BITBUCKET_RATE_LIMIT'], [500, '/pullrequests/1', 'BITBUCKET_ERROR'],
  ])('%i on %s becomes %s', async (status, part, code) => {
    await expect(analyse(1, null, failing(status, part))).rejects.toMatchObject({ code });
  });
  it('an empty diff is explained', async () => {
    await expect(analyse(1, null, { intercept: (url) => (url.includes('/diff/') ? reply(200, '') : undefined) })).rejects.toMatchObject({ code: 'EMPTY_DIFF' });
  });
  it('never follows a redirect to another host', async () => {
    await expect(analyse(1, null, { intercept: (url) => (url.endsWith('/diff') ? reply(302, '', { location: 'https://evil.example/x' }) : undefined) })).rejects.toMatchObject({ code: 'BAD_UPSTREAM_RESPONSE' });
  });
  it('an unreadable file list gives a partial dependency result', async () => {
    const { report } = await analyse(1, null, failing(555, 'max_depth'));
    expect(report.dependencies.status).toBe('partial');
    expect(report.limitations.join()).toContain('Dependency analysis is incomplete');
  });
  it('refuses repositories outside the allow list', async () => {
    const client = new BitbucketClient(async () => reply(200, {}), 't', WORKSPACE, ['other']);
    await expect(client.getDiff(REPO, 1)).rejects.toMatchObject({ code: 'REPO_NOT_ALLOWED' });
  });
});

describe('small helpers', () => {
  it('picks the newest model of the strongest family', () => {
    const active = (...ids: string[]) => ids.map((model) => ({ model, status: 'active' }));
    expect(pickModel(active('claude-opus-4-8', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-haiku-4-5-20251001'), 'auto')).toBe('claude-opus-5');
    expect(pickModel(active('claude-opus-5', 'claude-opus-5-5'), 'auto')).toBe('claude-opus-5-5');
    expect(pickModel(active('claude-opus-5', 'claude-haiku-5-5'), 'claude-haiku-5-5')).toBe('claude-haiku-5-5');
    expect(pickModel([{ model: 'claude-opus-5', status: 'deprecated' }], 'auto')).toBeNull();
  });
  it('locates quotes near the given line', () => {
    const source = 'a = 1\nb = 2\n\na = 1\nc = 3';
    expect(locateQuote(source, 'a  =  1', 4)).toBe(4);
    expect(locateQuote(source, 'b = 2\na = 1', null)).toBe(2);
    expect(locateQuote(source, 'zzz', null)).toBeNull();
  });
});
