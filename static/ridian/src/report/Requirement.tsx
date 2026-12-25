import type { AnalysisReport, CriterionStatus, RequirementStatus, TestEvidenceLevel } from '../../../../src/shared/types';
import { openLink } from '../api';
import { Badge, type Level, LevelIcon, Note, Panel } from '../ui';

type Labels<K extends string> = Record<K, { label: string; level: Level }>;
const REQUIREMENT: Labels<RequirementStatus> = {
  satisfied: { label: 'No mismatch found', level: 'low' }, potential_mismatch: { label: 'Possible mismatch, needs checking', level: 'medium' },
  mismatch: { label: 'Does not match', level: 'high' }, insufficient_evidence: { label: 'Not enough evidence to say', level: 'info' }, unavailable: { label: 'Not checked', level: 'info' },
};
const CRITERION: Labels<CriterionStatus> = {
  met: { label: 'Met', level: 'low' }, not_visible: { label: 'Not visible in the code', level: 'medium' }, contradicted: { label: 'Contradicted', level: 'high' }, unclear: { label: 'Unclear', level: 'info' },
};
const EVIDENCE: Labels<TestEvidenceLevel> = {
  none: { label: 'No test found', level: 'high' }, file_detected: { label: 'Test file exists, but no test calls it', level: 'medium' }, associated: { label: 'Called, no proof it ran', level: 'info' },
  executed_passed: { label: 'Ran and passed in CI', level: 'low' }, executed_failed: { label: 'Ran and failed in CI', level: 'high' },
};
const LINK = { direct: 'calls it directly', indirect: 'reaches it through other code', name: 'has a similar name only' };

export function RequirementTab({ report }: { report: AnalysisReport }) {
  const { requirement, requirementAnalysis: check, tests } = report;
  const state = REQUIREMENT[report.requirementStatus];
  const checked = new Map(check.criteria.map((item) => [item.criterion, item]));
  // Criteria that the AI did not judge are still listed, so nothing looks complete when it is not.
  const criteria = [...check.criteria.map((item) => item.criterion), ...(requirement?.acceptanceCriteria ?? []).filter((item) => !checked.has(item))];
  const tested = tests.coverage.filter((item) => item.tests.length > 0).length;
  return (
    <>
      {requirement ? (
        <Panel title={<button type="button" className="link" onClick={() => openLink(requirement.url ?? '')}>{requirement.key}</button>} aside={<Badge level={state.level}>{state.label}</Badge>}>
          <p className="lead">{requirement.summary}</p>
          <p>{check.summary}</p>
          {criteria.length > 0 && (
            <div className="table-wrap"><table className="bare">
              <thead><tr><th scope="col">Acceptance criterion</th><th scope="col">Result</th></tr></thead>
              <tbody>{criteria.map((text) => {
                const result = checked.get(text);
                return <tr key={text}><th scope="row">{text}</th><td>{result ? <div className="result"><LevelIcon level={CRITERION[result.status].level} /><div><strong>{CRITERION[result.status].label}</strong><p className="muted">{result.rationale}</p></div></div> : <span className="muted">Not checked</span>}</td></tr>;
              })}</tbody>
            </table></div>
          )}
          {check.trace.length > 0 && (
            <details>
              <summary>How the requirement's words map to code</summary>
              <div className="table-wrap"><table className="bare">
                <thead><tr><th scope="col">Word</th><th scope="col">Functions with that name</th><th scope="col">On the changed path</th></tr></thead>
                <tbody>{check.trace.map((item) => <tr key={item.term}><th scope="row">{item.term}</th><td>{item.definedIn.map((name) => <div key={name}><code>{name}</code></div>)}</td><td>{item.reachedFromChange ? 'Yes' : 'No'}</td></tr>)}</tbody>
              </table></div>
            </details>
          )}
          {requirement.related.length > 0 && <><h3>Related issues</h3><ul className="uses">{requirement.related.map((item) => <li key={`${item.key}${item.relationship}`}><span>{item.relationship} <button type="button" className="link" onClick={() => openLink(`/browse/${item.key}`)}>{item.key}</button> {item.summary}</span></li>)}</ul></>}
        </Panel>
      ) : <Note level="medium"><strong>The requirement was not checked.</strong><p>{report.requirementNote}</p></Note>}
      <Panel title="Tests for the changed functions" aside={tests.coverage.length > 0 && <span className="muted">{tested} of {tests.coverage.length} have one</span>}>
        <p>{tests.note}</p>
        {tests.coverage.length > 0 && (
          <div className="table-wrap"><table className="bare">
            <thead><tr><th scope="col">Function</th><th scope="col">Evidence</th><th scope="col">Test</th></tr></thead>
            <tbody>{tests.coverage.map((item) => (
              <tr key={`${item.file}:${item.symbol}`}>
                <th scope="row"><code>{item.symbol}</code><small>{item.file}</small></th>
                <td><Badge level={EVIDENCE[item.level].level}>{EVIDENCE[item.level].label}</Badge></td>
                <td>{item.tests.length ? item.tests.map((test) => <div key={`${test.file}${test.name}`}><code>{test.name}</code><small>{LINK[test.link]}{test.result !== 'unavailable' ? `, ${test.result}` : ''}</small></div>) : <span className="muted">None</span>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
        <p className="muted small">CI: {tests.execution.note}</p>
        {tests.missing.length > 0 && <><h3>Scenarios to test</h3><ul className="uses">{tests.missing.map((item) => <li key={`${item.symbol}${item.suggestedTest}`}><code>{item.suggestedTest}</code><small>{item.reason}{item.source === 'ai' && ' Suggested by AI.'}</small></li>)}</ul></>}
      </Panel>
    </>
  );
}
