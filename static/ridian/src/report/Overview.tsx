import type { AnalysisReport } from '../../../../src/shared/types';
import type { Go } from '../pulls';
import { Badge, KIND_LABELS, Note, Panel, count, formatDate, levelName, place } from '../ui';

export function reportAsText(report: AnalysisReport): string {
  const { pullRequest: pr } = report;
  const lines = [
    `Ridian review of #${pr.prNumber} ${pr.title}`, `Risk ${report.riskScore}/100 (${report.riskLevel})`, '', report.summary, '',
    'Findings:', ...report.findings.map((item) => `- [${levelName(item.severity)}, ${KIND_LABELS[item.kind].toLowerCase()}] ${item.title}${item.filePath ? ` (${place(item.filePath, item.lineNumber)})` : ''}`),
    '', 'Recommended actions:', ...report.recommendations.map((item) => `- ${item}`),
  ];
  if (report.limitations.length) lines.push('', 'Limits of this analysis:', ...report.limitations.map((item) => `- ${item}`));
  return lines.join('\n');
}

export function Overview({ report, go }: { report: AnalysisReport; go: Go }) {
  const { risk, pullRequest: pr, ai } = report;
  const factors = [...risk.factors].sort((a, b) => b.contribution - a.contribution || Number(a.score === null) - Number(b.score === null));
  return (
    <>
      <div className="split wide-right">
        <Panel>
          <div className="big huge"><strong>{report.riskScore}</strong><Badge level={report.riskLevel}>{levelName(report.riskLevel)} risk</Badge></div>
          <div className="scale" aria-hidden="true"><i className="low" /><i className="medium" /><i className="high" /><i className="critical" /><b style={{ left: `${report.riskScore}%` }} /></div>
          <div className="scale-names" aria-hidden="true"><span>Low</span><span>Medium</span><span>High</span><span>Critical</span></div>
          {risk.floorReason && <p className="muted">{risk.floorReason}. The factors alone add up to {risk.weightedScore}.</p>}
          {risk.assessedWeight < 1 && <p className="muted">{Math.round(risk.assessedWeight * 100)}% of the weighting could be assessed.</p>}
        </Panel>
        <Panel>
          <p className="lead">{report.summary}</p>
          {report.recommendations.length > 0 && <><h3>Recommended actions</h3><ol className="steps">{report.recommendations.map((item) => <li key={item}>{item}</li>)}</ol></>}
          {report.findings.length > 0 && <button type="button" className="link" onClick={() => go(`/report/${report.id}/findings`)}>See {count(report.findings.length, 'finding')}</button>}
        </Panel>
      </div>
      {report.requirementRedacted && <Note level="medium"><strong>The Jira issue is hidden.</strong><p>You cannot open it, so its text and everything based on it is left out.</p></Note>}
      <Panel flush title="How the score was calculated" aside={<span className="muted">Fixed rules, not AI</span>}>
        <div className="table-wrap"><table className="factors">
          <thead><tr><th scope="col">Factor</th><th scope="col" className="number">Weight</th><th scope="col">Rating</th><th scope="col" className="number">Points</th><th scope="col">Reason</th></tr></thead>
          <tbody>{factors.map((factor) => (
            <tr key={factor.key}>
              <th scope="row">{factor.label}</th>
              <td className="number muted">{factor.weight}%</td>
              <td>{factor.score === null ? <span className="muted">Not assessed</span> : <div className="rating"><span>{factor.score}</span><div className="bar" aria-hidden="true"><span style={{ width: `${factor.score}%` }} /></div></div>}</td>
              <td className="number"><b>{factor.score === null ? '–' : factor.contribution}</b></td>
              <td className="muted">{factor.reasons.map((reason) => <div key={reason}>{reason}</div>)}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </Panel>
      <div className="fine">
        {report.limitations.length > 0 && <><h3>Limits of this analysis</h3><ul>{report.limitations.map((item) => <li key={item}>{item}</li>)}</ul></>}
        <p>Analysed {formatDate(report.createdAt)} at commit <code>{pr.sourceCommit.slice(0, 7)}</code>, <code>{pr.sourceBranch}</code> into <code>{pr.destinationBranch}</code>, by {pr.author}. {ai.model && `AI model: ${ai.model}. `}{ai.status === 'completed' && `${ai.note} `}Ridian advises only. It cannot approve, merge or change a pull request.</p>
      </div>
    </>
  );
}
