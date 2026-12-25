import { randomBytes } from 'node:crypto';
import type { DraftFinding } from '../analysis/changes';
import { maskSecrets } from '../analysis/security';
import type { AiFinancialInput } from '../financial/financialThreatEngine';
import type { AiRun, CriterionCheck, MissingScenario, RequirementStatus } from '../shared/types';
import { type BuiltPrompt, type ReviewMaterial, SYSTEM_PROMPT, buildPrompt } from './prompts';
import { type AiFinding, type AiReview, reviewJsonSchema, reviewSchema } from './schema';

/** The slice of @forge/llm this module needs. Tests pass their own. */
export interface LlmGateway {
  list(): Promise<{ models: { model: string; status: string }[] }>;
  chat(prompt: {
    model: string;
    messages: { role: 'system' | 'user' | 'assistant'; content: string }[];
    max_completion_tokens: number;
    tools: { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }[];
    tool_choice: { type: 'function'; function: { name: string } };
  }): Promise<{ choices: { message: { content?: unknown; tool_calls?: { function: { name: string; arguments: unknown } }[] } }[] }>;
}

export interface AiOutcome {
  run: AiRun;
  requirement: { status: RequirementStatus; summary: string; criteria: CriterionCheck[] } | null;
  findings: DraftFinding[];
  financial: AiFinancialInput;
  missing: MissingScenario[];
  summary: string | null;
  truncated: boolean;
}

const TIMEOUT_MS = 270_000;
const TOOL = 'submit_review';

class TimeoutError extends Error {}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError()), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

/** Newest active Opus, then Sonnet, then Haiku. Sorting ids would put 4-8 above 5, so versions are parsed. */
export function pickModel(models: { model: string; status: string }[], preferred: string): string | null {
  const active = models.filter((item) => item.status.toLowerCase() === 'active').map((item) => item.model);
  if (preferred !== 'auto' && active.includes(preferred)) return preferred;
  const family = (id: string) => ['haiku', 'sonnet', 'opus'].findIndex((name) => id.includes(name));
  const version = (id: string) => {
    const [major = 0, minor = 0] = [...id.matchAll(/-(\d{1,2})(?=-|$)/g)].map((match) => Number(match[1]));
    return major * 100 + minor;
  };
  return active.sort((a, b) => family(b) - family(a) || version(b) - version(a))[0] ?? null;
}

function readReply(reply: Awaited<ReturnType<LlmGateway['chat']>>): unknown {
  const message = reply.choices?.[0]?.message;
  const call = message?.tool_calls?.find((item) => item.function.name === TOOL);
  const raw = call?.function.arguments;
  if (raw && typeof raw === 'object') return raw;
  const text = typeof raw === 'string' ? raw : Array.isArray(message?.content)
    ? message.content.map((part: { text?: string }) => part.text ?? '').join('')
    : String(message?.content ?? '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  return JSON.parse(text.slice(start, end + 1));
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Finds the quoted code in the file and returns its line, or null when the file does not contain it. */
export function locateQuote(source: string, quote: string, near: number | null): number | null {
  const wanted = quote.split('\n').map(squash).filter(Boolean);
  if (!wanted.length || squash(quote).length < 3) return null;
  const lines = source.split('\n').map(squash);
  const hits: number[] = [];
  for (let start = 0; start < lines.length; start++) {
    let at = start;
    const matches = wanted.every((part, index) => {
      if (index > 0) while (at < lines.length && lines[at] === '') at++;
      // Only a single-line quote may be a fragment of its line.
      const same = wanted.length === 1 ? lines[at]?.includes(part) : lines[at] === part;
      at++;
      return same;
    });
    if (matches) hits.push(start + 1);
  }
  if (!hits.length) return null;
  return near === null ? hits[0]! : hits.reduce((a, b) => (Math.abs(b - near) < Math.abs(a - near) ? b : a));
}

/** Keeps only findings whose quoted evidence exists, and stops missing logic being called a defect. */
export function verifyFindings(
  findings: (AiFinding & { category: DraftFinding['category'] })[],
  prompt: BuiltPrompt,
  contents: Map<string, string>,
): { kept: DraftFinding[]; discarded: number } {
  const kept: DraftFinding[] = [];
  for (const item of findings) {
    const shown = prompt.shown.get(item.file);
    if (!shown || locateQuote(shown, item.evidence_quote, null) === null) continue;
    const full = contents.get(item.file);
    const line = full === undefined ? null : locateQuote(full, item.evidence_quote, item.line);
    const absent = item.basis === 'absent_from_code';
    kept.push({
      category: item.category,
      source: 'ai',
      kind: absent && item.kind === 'defect' ? 'concern' : item.kind,
      severity: absent && item.severity === 'critical' ? 'high' : item.severity,
      title: item.title,
      description: item.explanation,
      filePath: item.file,
      lineNumber: line,
      recommendation: item.recommendation,
      confidence: Math.round(Math.min(item.confidence, absent ? 0.9 : 0.97) * 100) / 100,
      evidence: [{
        file: item.file, line, snippet: maskSecrets(item.evidence_quote.trim()).slice(0, 300),
        note: absent ? 'Based on something missing from the code that was read. It may be enforced elsewhere.' : undefined,
      }],
    });
  }
  return { kept, discarded: findings.length - kept.length };
}

function settle(review: AiReview, requirementFindings: DraftFinding[], hasRequirement: boolean): RequirementStatus {
  if (!hasRequirement) return 'unavailable';
  const { status, criteria } = review.requirement_analysis;
  if (requirementFindings.some((item) => item.kind === 'defect')) return 'mismatch';
  if (requirementFindings.some((item) => item.kind === 'concern')) return 'potential_mismatch';
  if (criteria.some((item) => item.status === 'contradicted' || item.status === 'not_visible')) return 'potential_mismatch';
  // The model says there is a mismatch, but none of its evidence survived checking.
  if (status !== 'satisfied') return 'insufficient_evidence';
  return criteria.some((item) => item.status === 'unclear') ? 'insufficient_evidence' : 'satisfied';
}

const without = (status: AiRun['status'], note: string, model: string | null = null): AiOutcome => ({
  run: { status, model, note, discardedFindings: 0 },
  requirement: null, findings: [], financial: { findings: [], controls: [] }, missing: [], summary: null, truncated: false,
});

export function skippedAi(note: string): AiOutcome {
  return without('skipped', note);
}

export async function runAiReview(
  gateway: LlmGateway,
  preferredModel: string,
  material: ReviewMaterial,
  timeoutMs = TIMEOUT_MS,
): Promise<AiOutcome> {
  let model: string | null = null;
  try {
    model = pickModel((await withTimeout(gateway.list(), 20_000)).models, preferredModel);
    if (!model) return without('unavailable', 'No AI model is active for this app. Only static analysis was used.');

    const prompt = buildPrompt(material, randomBytes(9).toString('hex'));
    const messages: { role: 'system' | 'user' | 'assistant'; content: string }[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: prompt.text },
    ];
    let review: AiReview | null = null;
    for (let attempt = 0; attempt < 2 && !review; attempt++) {
      const reply = await withTimeout(gateway.chat({
        model, messages, max_completion_tokens: 12_000,
        tools: [{ type: 'function', function: { name: TOOL, description: 'Submit the finished review.', parameters: reviewJsonSchema() } }],
        tool_choice: { type: 'function', function: { name: TOOL } },
      }), timeoutMs);
      let problem: string;
      try {
        const parsed = reviewSchema.safeParse(readReply(reply));
        if (parsed.success) {
          review = parsed.data;
          break;
        }
        problem = parsed.error.issues.slice(0, 8).map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
      } catch {
        problem = 'the reply was not valid JSON';
      }
      messages.push({ role: 'user', content: `Your previous answer was rejected: ${problem}. Call submit_review again with every required field.` });
    }
    if (!review) return without('invalid_response', 'The AI reply did not match the expected format twice, so it was not used.', model);

    const hasRequirement = material.requirement !== null;
    const fromRequirement = hasRequirement ? review.requirement_analysis.findings.map((item) => ({ ...item, category: 'requirement' as const })) : [];
    const { kept, discarded } = verifyFindings([...fromRequirement, ...review.code_findings], prompt, material.contents);
    // Checked one at a time, so each kept finding still knows its threat and control.
    let dropped = discarded;
    const financial: AiFinancialInput = { findings: [], controls: [] };
    if (material.financial.status === 'analysed') {
      for (const item of review.financial_analysis.findings) {
        const checked = verifyFindings([{ ...item, category: 'financial' }], prompt, material.contents);
        dropped += checked.discarded;
        financial.findings.push(...checked.kept.map((draft) => ({ ...draft, threatId: item.threat_id, controlId: item.control_id })));
      }
      for (const item of review.financial_analysis.controls_seen) {
        const shown = prompt.shown.get(item.file);
        if (!shown || locateQuote(shown, item.evidence_quote, null) === null) {
          dropped++;
          continue;
        }
        const source = material.contents.get(item.file);
        financial.controls.push({
          controlId: item.control_id, reason: item.reason,
          evidence: { file: item.file, line: source === undefined ? null : locateQuote(source, item.evidence_quote, null), snippet: maskSecrets(item.evidence_quote.trim()).slice(0, 300), note: 'Pointed out by the AI review' },
        });
      }
    }
    const changed = new Set(material.symbols.map((symbol) => symbol.name));
    const status = settle(review, kept.filter((item) => item.category === 'requirement'), hasRequirement);
    return {
      run: {
        status: 'completed', model, discardedFindings: dropped,
        note: dropped ? `${dropped} AI ${dropped === 1 ? 'finding was' : 'findings were'} dropped because the quoted code could not be found.` : 'Every AI finding quotes code that was found in the source.',
      },
      requirement: hasRequirement ? { status, summary: review.requirement_analysis.summary, criteria: review.requirement_analysis.criteria } : null,
      findings: kept,
      financial,
      missing: review.test_analysis.missing_scenarios
        .filter((item) => changed.has(item.symbol) || [...changed].some((name) => name.endsWith(`.${item.symbol}`)))
        .map((item) => ({ suggestedTest: item.suggested_test, symbol: item.symbol, reason: item.reason, source: 'ai' })),
      summary: review.summary,
      truncated: prompt.truncated,
    };
  } catch (error) {
    if (error instanceof TimeoutError) return without('timeout', 'The AI model did not answer in time. Only static analysis was used. You can run the analysis again.', model);
    console.error('[ridian] AI review failed', error);
    return without('unavailable', 'The AI model could not be reached. Only static analysis was used. Check that this site has Forge LLM access and credits.', model);
  }
}
