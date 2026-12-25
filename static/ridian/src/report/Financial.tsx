import type { AnalysisReport, ControlStatus } from '../../../../src/shared/types';
import { Badge, LevelIcon, Message, Panel, Strip, place } from '../ui';

const CONTROL: Record<ControlStatus, { label: string; level: 'low' | 'medium' | 'high' }> = {
  weakened: { label: 'Removed or bypassed', level: 'high' }, missing: { label: 'No evidence found', level: 'medium' },
  partial: { label: 'Not enough evidence', level: 'medium' }, found: { label: 'In place', level: 'low' },
};
const ORDER: ControlStatus[] = ['weakened', 'missing', 'partial', 'found'];

export function FinancialTab({ report }: { report: AnalysisReport }) {
  const { status, note, threats, controls, operations } = report.financial;
  const factor = report.risk.factors.find((item) => item.key === 'financial');
  if (status !== 'analysed') {
    return (
      <Message title={status === 'not_relevant' ? 'Not a financial change' : 'Financial threats could not be checked'}>
        <p>{note}</p>
        <p>{status === 'not_relevant' ? 'It adds nothing to the risk score.' : 'This factor is left out of the risk score.'}</p>
      </Message>
    );
  }
  const inPlace = controls.filter((control) => control.status === 'found').length;
  const sorted = [...controls].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
  return (
    <>
      <Strip items={[
        ['Threats checked', threats.length],
        ['With a weakness', threats.filter((threat) => threat.status !== 'found').length],
        ['Controls in place', inPlace, `of ${controls.length}`],
        ['Added to the score', factor?.contribution ?? 0, 'points'],
      ]} />
      <Panel flush>
        <div className="table-wrap"><table className="threats">
          <thead><tr><th scope="col">Threat</th><th scope="col">Result</th><th scope="col">Severity</th></tr></thead>
          <tbody>{threats.map((threat) => (
            <tr key={threat.threatId}><th scope="row">{threat.name}<small>{threat.description}</small></th><td>{threat.result}{threat.fromAi && <small>From the AI review</small>}</td><td>{threat.status === 'found' ? <span className="muted">None</span> : <Badge level={threat.severity} />}</td></tr>
          ))}</tbody>
        </table></div>
      </Panel>
      <div className="split wide-left">
        <Panel title="Security controls" aside={<span className="muted">{controls.length - inPlace} to check, {inPlace} in place</span>}>
          <ul className="controls">{sorted.map((control) => (
            <li key={control.controlId}>
              <LevelIcon level={CONTROL[control.status].level} />
              <div><strong>{control.name}</strong><p className="muted">{control.note}</p></div>
              <span className="muted">{control.status === 'found' && control.evidence[0]?.file ? <code>{place(control.evidence[0].file, control.evidence[0].line)}</code> : CONTROL[control.status].label}</span>
            </li>
          ))}</ul>
        </Panel>
        <Panel title="Financial operations">
          <ul className="uses">{operations.map((item) => <li key={`${item.file}${item.function}${item.operation}`}>{item.label}<small><code>{item.function}</code> in {place(item.file, item.line)}</small></li>)}</ul>
        </Panel>
      </div>
      <p className="fine">{note} Ridian reads code and never runs it. A weakness here means a control was not found, not that fraud has happened.</p>
    </>
  );
}
