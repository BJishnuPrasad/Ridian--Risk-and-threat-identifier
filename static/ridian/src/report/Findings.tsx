import type { AnalysisReport, FindingKind, ReviewFinding } from '../../../../src/shared/types';
import { Badge, KIND_LABELS, Message, place } from '../ui';
import { Code, Fact, Picker } from './Picker';

const KINDS: FindingKind[] = ['defect', 'concern', 'suggestion'];
const GROUPS: Record<FindingKind, string> = { defect: 'Confirmed defects', concern: 'Needs checking', suggestion: 'Suggestions' };
const LEVELS = ['critical', 'high', 'medium', 'low', 'info'];

function Detail({ finding, report }: { finding: ReviewFinding; report: AnalysisReport }) {
  const threat = report.financial.findings.find((item) => item.id === finding.financialFindingId);
  return (
    <>
      <div className="meta"><Badge level={finding.severity} /><span>{KIND_LABELS[finding.kind]}</span><span>{Math.round(finding.confidence * 100)}% confidence</span><span>{finding.source === 'ai' ? 'Found by AI, quote checked against the source' : 'Found by fixed rules'}</span></div>
      <h2>{finding.title}</h2>
      <p className="prose">{threat?.findingDescription ?? finding.description}</p>
      {finding.evidence.map((item, index) => <Code key={index} file={item.file ?? 'Evidence'} note={[item.note, item.line && `line ${item.line}`].filter(Boolean).join(', ')}>{item.snippet}</Code>)}
      {threat && <Fact title="Security requirement">{threat.securityRequirement}</Fact>}
      {threat && <Fact title="How it could be abused">{threat.abuseScenario}</Fact>}
      <Fact title="What to do">{finding.recommendation}</Fact>
    </>
  );
}

export function FindingsTab({ report }: { report: AnalysisReport }) {
  if (!report.findings.length) return <Message title="Nothing found"><p>No check raised a problem in the code that Ridian could read. A person should still review the change.</p></Message>;
  const sorted = [...report.findings].sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || LEVELS.indexOf(a.severity) - LEVELS.indexOf(b.severity));
  return (
    <Picker label="Findings" entries={sorted.map((item) => ({ id: item.id, group: GROUPS[item.kind], level: item.severity, title: item.title, note: place(item.filePath, item.lineNumber) || 'Whole pull request' }))}>
      {(id) => <Detail finding={sorted.find((item) => item.id === id)!} report={report} />}
    </Picker>
  );
}
