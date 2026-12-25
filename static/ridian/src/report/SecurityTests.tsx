import { useState } from 'react';
import type { AnalysisReport, SecurityTestRecommendation } from '../../../../src/shared/types';
import { Badge, Icon, Message, copyText } from '../ui';
import { Code, Fact, Picker } from './Picker';

const STATUS = {
  suggested: { label: 'Suggested', level: 'medium' }, implemented: { label: 'Exists, no proof that it ran', level: 'info' },
  passed: { label: 'Passed in CI', level: 'low' }, failed: { label: 'Failed in CI', level: 'critical' },
} as const;

/** test_unverified_recipient_rejected becomes "Unverified recipient rejected". */
function readable(name: string): string {
  const words = name.replace(/^test_/, '').replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function Detail({ test }: { test: SecurityTestRecommendation }) {
  const [copied, setCopied] = useState('Copy skeleton');
  const status = STATUS[test.implementationStatus];
  const skeleton = test.implementationStatus === 'suggested' ? test.skeleton : '';
  return (
    <>
      <div className="panel-head">
        <h2>{readable(test.testName)}</h2>
        {skeleton && <button type="button" className="button" onClick={async () => setCopied((await copyText(skeleton)) ? 'Copied' : 'Could not copy')}><Icon name="copy" /><span aria-live="polite">{copied}</span></button>}
      </div>
      <div className="meta"><Badge level={status.level}>{status.label}</Badge><code>{test.testName}</code></div>
      <p>{test.testDescription}</p>
      {skeleton && <Code file="Python" note="Skipped until someone writes it">{skeleton}</Code>}
      {test.existingTest && <Fact title="Existing test"><code>{test.existingTest}</code></Fact>}
      <Fact title="Why it matters">{test.reason}</Fact>
      <p className="muted small">Ridian never adds tests to your repository.</p>
    </>
  );
}

export function SecurityTestsTab({ report }: { report: AnalysisReport }) {
  const { tests, status, note } = report.financial;
  const [all, setAll] = useState(false);
  if (!tests.length) return <Message title="No security tests to suggest"><p>{status === 'analysed' ? 'No control in this change needs a new test.' : note}</p></Message>;
  // A control that works but has no test is worth knowing, but it should not crowd out the real gaps.
  const urgent = tests.filter((test) => test.priority !== 'low' || test.implementationStatus === 'failed');
  const shown = all || !urgent.length ? tests : urgent;
  return (
    <Picker
      label="Security tests"
      entries={shown.map((test) => ({ id: test.id, level: test.priority, title: readable(test.testName), note: test.securityControl }))}
      foot={shown.length < tests.length && <button type="button" className="link more" onClick={() => setAll(true)}>Show {tests.length - shown.length} more for controls in place</button>}
    >
      {(id) => <Detail test={tests.find((test) => test.id === id)!} />}
    </Picker>
  );
}
