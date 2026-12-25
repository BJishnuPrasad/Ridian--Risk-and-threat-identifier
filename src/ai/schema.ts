import { z } from 'zod';
import { CONTROLS, THREATS } from '../financial/financialThreatKnowledgeBase';
import type { ControlId, ThreatId } from '../shared/types';

const severity = z.enum(['critical', 'high', 'medium', 'low', 'info']);

const finding = z.object({
  title: z.string().min(3).max(200).describe('Short and specific. No exclamation marks.'),
  severity,
  kind: z.enum(['defect', 'concern', 'suggestion']).describe('defect: the code you were shown proves it. concern: plausible, a person must check. suggestion: an improvement.'),
  basis: z.enum(['visible_in_code', 'absent_from_code']).describe('absent_from_code when the point is that something is missing from what you were shown.'),
  file: z.string().max(500).describe('Exact path from the material.'),
  line: z.number().int().positive().nullable().describe('Line number in the new version of the file.'),
  evidence_quote: z.string().min(3).max(500).describe('One line or a few consecutive lines copied exactly from the code shown for that file, without line numbers. For missing logic, quote the line that should have been guarded.'),
  explanation: z.string().min(10).max(1500),
  recommendation: z.string().min(5).max(800),
  confidence: z.number().min(0).max(1),
});

const controlId = z.enum(Object.keys(CONTROLS) as [ControlId, ...ControlId[]]);
const threatId = z.enum(THREATS.map((threat) => threat.id) as [ThreatId, ...ThreatId[]]);

export const reviewSchema = z.object({
  change_intent: z.string().max(800).describe('What the author appears to be doing and why, in one or two sentences.'),
  requirement_analysis: z.object({
    status: z.enum(['satisfied', 'potential_mismatch', 'mismatch', 'insufficient_evidence', 'unavailable']),
    summary: z.string().max(1200),
    criteria: z.array(z.object({
      criterion: z.string().max(600),
      status: z.enum(['met', 'not_visible', 'contradicted', 'unclear']),
      rationale: z.string().max(600),
    })).max(25),
    findings: z.array(finding).max(12),
  }),
  code_findings: z.array(finding.extend({ category: z.enum(['security', 'dependency', 'complexity']) })).max(12)
    .describe('Problems in the change that are not about the requirement.'),
  financial_analysis: z.object({
    findings: z.array(finding.extend({ threat_id: threatId, control_id: controlId })).max(8)
      .describe('Ways this change could expose users to financial abuse that the control facts do not already list.'),
    controls_seen: z.array(z.object({
      control_id: controlId,
      file: z.string().max(500),
      evidence_quote: z.string().min(3).max(500).describe('The exact line that enforces the control.'),
      reason: z.string().min(5).max(400),
    })).max(8).describe('Controls marked missing or weakened in the facts that the code does enforce, under a name the rules did not recognise.'),
  }).default({ findings: [], controls_seen: [] }),
  test_analysis: z.object({
    status: z.enum(['adequate', 'partial', 'insufficient', 'insufficient_evidence']),
    summary: z.string().max(800),
    missing_scenarios: z.array(z.object({
      suggested_test: z.string().regex(/^test_[a-z0-9_]{3,100}$/),
      symbol: z.string().max(200).describe('The changed function it covers.'),
      reason: z.string().max(400),
    })).max(10),
  }),
  summary: z.string().min(10).max(1200).describe('Two or three plain sentences for the reviewer. Do not state a risk score.'),
});

export type AiReview = z.infer<typeof reviewSchema>;
export type AiFinding = z.infer<typeof finding>;

export function reviewJsonSchema(): Record<string, unknown> {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(reviewSchema, { target: 'draft-7', io: 'input' }) as Record<string, unknown>;
  return schema;
}
