/** Types shared by the Forge backend and the Custom UI. No runtime code lives here. */

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';
export type FindingCategory = 'requirement' | 'dependency' | 'tests' | 'security' | 'complexity' | 'process' | 'financial';

/**
 * defect     - confirmed by the code that was read
 * concern    - plausible, needs a human to verify
 * suggestion - an improvement, not a problem
 */
export type FindingKind = 'defect' | 'concern' | 'suggestion';
export type FindingSource = 'ai' | 'static';

export interface Evidence {
  file: string | null;
  line: number | null;
  /** Short excerpt, verified against the source that was analysed. */
  snippet: string;
  note?: string;
}

export interface ReviewFinding {
  id: string;
  analysisReportId: string;
  category: FindingCategory;
  kind: FindingKind;
  source: FindingSource;
  severity: Severity;
  title: string;
  description: string;
  filePath: string | null;
  lineNumber: number | null;
  recommendation: string;
  /** 0..1 */
  confidence: number;
  evidence: Evidence[];
  /** Set on findings that come from the financial threat engine. */
  financialFindingId?: string;
}

export interface PullRequest {
  id: string;
  repositoryId: string;
  repositoryName: string;
  repositorySlug: string;
  workspace: string;
  prNumber: number;
  title: string;
  description: string;
  author: string;
  sourceBranch: string;
  destinationBranch: string;
  sourceCommit: string;
  destinationCommit: string;
  /** full_name of the source repository, which differs from the destination for forks. */
  sourceRepository: string;
  jiraIssueId: string | null;
  status: string;
  url: string;
  createdAt: string;
  updatedAt: string;
}

export interface RepositorySummary {
  slug: string;
  name: string;
  language: string;
  updatedAt: string;
}

export type PullRequestState = 'OPEN' | 'MERGED' | 'DECLINED';

export interface PullRequestSummary {
  repoSlug: string;
  prNumber: number;
  title: string;
  author: string;
  status: string;
  sourceBranch: string;
  destinationBranch: string;
  updatedAt: string;
}

export interface PullRequestList {
  items: PullRequestSummary[];
  /** Every repository Ridian may read, most recently updated first. */
  repositories: RepositorySummary[];
  /** Repositories that were asked for their pull requests. */
  readCount: number;
  /** Repositories that could not be read. */
  failed: string[];
}

export interface ChangedFile {
  path: string;
  previousPath: string | null;
  status: 'added' | 'modified' | 'removed' | 'renamed';
  linesAdded: number;
  linesRemoved: number;
}

export interface JiraRequirement {
  key: string;
  summary: string;
  description: string;
  acceptanceCriteria: string[];
  acceptanceCriteriaSource: 'custom field' | 'description' | 'none';
  status: string;
  issueType: string;
  related: { key: string; summary: string; relationship: string; status: string }[];
  url: string | null;
}

export type EdgeKind = 'import' | 'call' | 'inferred';

export interface Dependency {
  id: string;
  /** The component that depends on `targetComponent`. */
  sourceComponent: string;
  targetComponent: string;
  relationshipType: EdgeKind;
  confidence: number;
  detail: string;
  line: number | null;
}

export type NodeState = 'modified' | 'direct' | 'indirect' | 'unverified';

export interface GraphNode {
  id: string;
  label: string;
  state: NodeState;
  isTest: boolean;
  /** True when this file refers to a function or class this PR changed. */
  usesChangedSymbol: boolean;
  changedSymbols: string[];
  reason: string;
}

export interface DependencyImpact {
  status: 'complete' | 'partial' | 'unavailable';
  note: string;
  filesAnalysed: number;
  nodes: GraphNode[];
  edges: Dependency[];
  directCount: number;
  indirectCount: number;
  unverifiedCount: number;
}

export interface ChangedSymbol {
  file: string;
  name: string;
  kind: 'function' | 'class';
  change: 'added' | 'modified' | 'removed';
  startLine: number;
  endLine: number;
  complexity: number;
  previousComplexity: number | null;
}

export type TestEvidenceLevel =
  | 'none'
  | 'file_detected'
  | 'associated'
  | 'executed_passed'
  | 'executed_failed';

export interface SymbolTestCoverage {
  symbol: string;
  file: string;
  level: TestEvidenceLevel;
  tests: { name: string; file: string; line: number; link: 'direct' | 'indirect' | 'name'; result: 'passed' | 'failed' | 'skipped' | 'unavailable' }[];
}

export interface MissingScenario {
  suggestedTest: string;
  reason: string;
  symbol: string;
  source: FindingSource;
}

export interface TestAnalysis {
  status: 'adequate' | 'partial' | 'insufficient' | 'not_applicable' | 'unavailable';
  note: string;
  testFiles: string[];
  coverage: SymbolTestCoverage[];
  missing: MissingScenario[];
  execution: {
    status: 'passed' | 'failed' | 'in_progress' | 'unavailable';
    note: string;
    builds: { name: string; state: string; url: string | null }[];
  };
}

export type CriterionStatus = 'met' | 'not_visible' | 'contradicted' | 'unclear';

export interface CriterionCheck {
  criterion: string;
  status: CriterionStatus;
  rationale: string;
}

export interface RequirementTraceTerm {
  term: string;
  /** Repository functions whose name contains the term. */
  definedIn: string[];
  reachedFromChange: boolean;
}

export type RequirementStatus =
  | 'satisfied'
  | 'potential_mismatch'
  | 'mismatch'
  | 'insufficient_evidence'
  | 'unavailable';

export interface RequirementAnalysis {
  status: RequirementStatus;
  basis: 'ai' | 'static' | 'none';
  summary: string;
  criteria: CriterionCheck[];
  trace: RequirementTraceTerm[];
}

export type RiskFactorKey =
  | 'complexity'
  | 'criticality'
  | 'dependency'
  | 'requirement'
  | 'tests'
  | 'security'
  | 'financial';

export interface RiskFactor {
  key: RiskFactorKey;
  label: string;
  weight: number;
  /** null when there was not enough information to assess the factor. */
  score: number | null;
  /** Points this factor adds to the overall score. */
  contribution: number;
  reasons: string[];
}

export interface RiskAssessment {
  score: number;
  level: RiskLevel;
  factors: RiskFactor[];
  /** Share of the total weight that could be assessed, 0..1. */
  assessedWeight: number;
  /** The plain weighted sum, before any floor. */
  weightedScore: number;
  /** Set when a confirmed defect lifted the score above the weighted sum. */
  floorReason: string | null;
}

export interface AiRun {
  status: 'completed' | 'unavailable' | 'invalid_response' | 'timeout' | 'skipped';
  model: string | null;
  note: string;
  discardedFindings: number;
}

export interface AnalysisReport {
  id: string;
  pullRequestId: string;
  createdAt: string;
  durationMs: number;
  pullRequest: PullRequest;
  requirement: JiraRequirement | null;
  requirementNote: string | null;
  /** True when requirement details were withheld because the reader cannot see the Jira issue. */
  requirementRedacted?: boolean;
  changedFiles: ChangedFile[];
  changedSymbols: ChangedSymbol[];
  commitCount: number;
  risk: RiskAssessment;
  riskScore: number;
  riskLevel: RiskLevel;
  summary: string;
  requirementStatus: RequirementStatus;
  requirementAnalysis: RequirementAnalysis;
  dependencySummary: string;
  dependencies: DependencyImpact;
  testStatus: TestAnalysis['status'];
  tests: TestAnalysis;
  findings: ReviewFinding[];
  financial: FinancialAnalysis;
  recommendations: string[];
  ai: AiRun;
  /** What could not be checked, in plain words. */
  limitations: string[];
}

export interface ReportSummary {
  id: string;
  createdAt: string;
  workspace: string;
  repositorySlug: string;
  repositoryName: string;
  prNumber: number;
  prTitle: string;
  jiraIssueId: string | null;
  riskScore: number;
  riskLevel: RiskLevel;
  findingCount: number;
  /** The most serious finding from the fixed rules. */
  headline: string | null;
  status: 'analysed' | 'analysed_without_ai';
  financial: { relevant: boolean; weaknesses: number; severity: Severity | null; headline: string | null; contribution: number };
}

export type FinancialOperation =
  | 'payment_initiation'
  | 'payment_confirmation'
  | 'collect_request'
  | 'qr_payment'
  | 'refund'
  | 'beneficiary_change'
  | 'authentication'
  | 'credential_reset';

export type ControlId =
  | 'explicit_confirmation'
  | 'recipient_validation'
  | 'recipient_display'
  | 'destination_integrity'
  | 'amount_validation'
  | 'transaction_limit'
  | 'idempotency'
  | 'payment_state'
  | 'request_warning'
  | 'actor_authorisation'
  | 'step_up_verification'
  | 'session_invalidation';

export type ThreatId =
  | 'fake_collect_request'
  | 'qr_manipulation'
  | 'duplicate_replay'
  | 'recipient_impersonation'
  | 'account_takeover'
  | 'limit_authorisation_bypass'
  | 'social_engineering';

/** One entry of the financial threat knowledge base. */
export interface FinancialThreat {
  id: ThreatId;
  threatName: string;
  threatCategory: string;
  priority: 1 | 2 | 3;
  description: string;
  abuseScenario: string;
  financialOperations: FinancialOperation[];
  controls: ControlId[];
}

/**
 * found      - the control is enforced on every path that was read
 * partial    - it is only mentioned, or only some callers enforce it
 * missing    - no sign of it on the paths that were read
 * weakened   - this PR takes it away and nothing on the path replaces it
 */
export type ControlStatus = 'found' | 'partial' | 'missing' | 'weakened';

export interface ControlEvidence {
  controlId: ControlId;
  name: string;
  requirement: string;
  status: ControlStatus;
  note: string;
  evidence: Evidence[];
  /** The note quotes the AI review. */
  fromAi: boolean;
}

export interface FinancialThreatFinding {
  id: string;
  analysisReportId: string;
  financialThreatId: ThreatId;
  relatedThreatIds: ThreatId[];
  controlId: ControlId;
  kind: FindingKind;
  source: FindingSource;
  severity: Severity;
  title: string;
  affectedFile: string;
  affectedFunction: string;
  lineNumber: number | null;
  findingDescription: string;
  securityRequirement: string;
  abuseScenario: string;
  codeEvidence: Evidence[];
  existingControls: string[];
  potentialMissingControls: string[];
  recommendedAction: string;
  confidence: number;
}

export interface SecurityTestRecommendation {
  id: string;
  financialThreatFindingId: string | null;
  testName: string;
  testDescription: string;
  /** Why the test matters. */
  reason: string;
  securityControl: string;
  controlId: ControlId;
  priority: 'high' | 'medium' | 'low';
  /** Only a CI result can turn "implemented" into "passed" or "failed". */
  implementationStatus: 'suggested' | 'implemented' | 'passed' | 'failed';
  existingTest: string | null;
  /** Python skeleton for the reviewer to copy. Ridian never writes it to the repository. */
  skeleton: string;
}

export interface ThreatAssessment {
  threatId: ThreatId;
  name: string;
  category: string;
  description: string;
  abuseScenario: string;
  result: string;
  severity: Severity;
  status: ControlStatus;
  controlIds: ControlId[];
  /** The result quotes the AI review. */
  fromAi: boolean;
}

export interface FinancialAnalysis {
  status: 'analysed' | 'not_relevant' | 'unavailable';
  note: string;
  operations: { operation: FinancialOperation; label: string; file: string; function: string; line: number; reason: string }[];
  threats: ThreatAssessment[];
  controls: ControlEvidence[];
  findings: FinancialThreatFinding[];
  tests: SecurityTestRecommendation[];
}

export type StageKey = 'pull_request' | 'requirement' | 'code' | 'dependencies' | 'tests' | 'financial' | 'risk' | 'report';
export type StageState = 'pending' | 'running' | 'done' | 'warning' | 'failed';

export interface JobStage {
  key: StageKey;
  label: string;
  state: StageState;
  note?: string;
}

export interface AnalysisJob {
  id: string;
  workspace: string;
  repoSlug: string;
  prNumber: number;
  status: 'queued' | 'running' | 'completed' | 'failed';
  stages: JobStage[];
  reportId: string | null;
  error: AppError | null;
  updatedAt: string;
}

export interface AppError {
  code: string;
  message: string;
  hint?: string;
  retryable: boolean;
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: AppError };

export interface ConnectionStatus {
  configured: boolean;
  workspace: string | null;
  aiEnabled: boolean;
  /** Jira admins can delete saved analyses. */
  isAdmin: boolean;
}

export interface AdminSettings {
  workspace: string;
  tokenSaved: boolean;
  /** Empty means every repository the token can read. */
  allowedRepos: string[];
  aiEnabled: boolean;
  /** 'auto' or a Forge LLM model id. */
  model: string;
  availableModels: string[];
}

export interface PullRequestPreview {
  pullRequest: PullRequest;
  changedFiles: ChangedFile[];
  commitCount: number;
  requirement: JiraRequirement | null;
  requirementNote: string | null;
}
