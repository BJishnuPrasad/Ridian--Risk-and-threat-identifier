import { useEffect, useState } from 'react';
import type { AnalysisJob, AppError, JobStage } from '../../../../src/shared/types';
import { api, openLink } from '../api';
import { asError, useLoad } from '../hooks';
import { type Go, pullPath } from '../pulls';
import { ErrorNote, Icon, LevelIcon, Loading, Message, Note, PageHead, Panel, count } from '../ui';

const STATE_LABELS: Record<JobStage['state'], string> = { pending: 'Waiting', running: 'In progress', done: 'Done', warning: 'Done with a limit', failed: 'Failed' };

export function Crumb({ go, children }: { go: Go; children: string }) {
  return <><button type="button" className="link" onClick={() => go('/pulls')}>Pull requests</button> / {children}</>;
}

function StageMark({ state }: { state: JobStage['state'] }) {
  if (state === 'done') return <Icon name="check" />;
  if (state === 'warning') return <LevelIcon level="medium" />;
  if (state === 'failed') return <LevelIcon level="critical" />;
  return state === 'running' ? <span className="spinner" aria-hidden="true" /> : null;
}

function Progress({ jobId, repo, pr, go }: { jobId: string; repo: string; pr: number; go: Go }) {
  const [job, setJob] = useState<AnalysisJob | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let misses = 0;
    const poll = async () => {
      try {
        const next = await api.job(jobId);
        if (!live) return;
        misses = 0;
        setJob(next);
        if (next.status === 'completed' && next.reportId) return go(`/report/${next.reportId}`);
        if (next.status === 'failed') return;
      } catch (reason) {
        // One dropped poll is not a failed analysis.
        if (live && ++misses >= 4) return setError(asError(reason));
      }
      if (live) timer = setTimeout(poll, 1500);
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [jobId, go]);

  const again = <button type="button" className="button primary" onClick={() => go(pullPath(repo, pr))}>Try again</button>;
  if (error) return <Message title={error.message} actions={again}><p>{error.hint}</p></Message>;
  if (!job) return <Loading label="Starting the analysis" />;
  const at = job.stages.findIndex((stage) => stage.state === 'running' || stage.state === 'pending' || stage.state === 'failed');
  const step = at < 0 ? job.stages.length : at + 1;
  if (job.status === 'failed') {
    return (
      <Message title={job.error?.message ?? 'The analysis stopped'} actions={<>{again}<button type="button" className="button" onClick={() => go('/')}>Back to Home</button></>}>
        {job.error?.hint && <p>{job.error.hint}</p>}
        <div className="stopped"><LevelIcon level="critical" /><span>Stopped at step {step} of {job.stages.length}, {job.stages[step - 1]!.label.toLowerCase()}</span><small>{repo} #{pr}</small></div>
      </Message>
    );
  }
  // Until the queue picks the job up, every stage is still pending. The first one is next, so it shows as running.
  const stages = job.stages.map((stage, index) => (index === step - 1 && stage.state === 'pending' ? { ...stage, state: 'running' as const } : stage));
  const done = stages.filter((stage) => stage.state === 'done' || stage.state === 'warning').length;
  return (
    <>
      <PageHead crumb={<Crumb go={go}>{`${repo} #${pr}`}</Crumb>} title="Analysing pull request" />
      <div className="column">
        <Panel title={`Step ${step} of ${job.stages.length}`}>
          <div className="bar" aria-hidden="true"><span style={{ width: `${(done / job.stages.length) * 100}%` }} /></div>
          <ol className="stages" aria-live="polite">
            {stages.map((stage) => (
              <li key={stage.key} className={stage.state}><span className="mark"><StageMark state={stage.state} /></span><span>{stage.label}<span className="hidden">, {STATE_LABELS[stage.state]}</span></span><small>{stage.note}</small></li>
            ))}
          </ol>
        </Panel>
        <div className="under"><span className="muted">You can leave. The report will appear in History.</span><button type="button" className="button" onClick={() => go('/')}>Back to Home</button></div>
      </div>
    </>
  );
}

export function PullPage({ repo, pr, jobId, aiEnabled, go }: { repo: string; pr: number; jobId: string | null; aiEnabled: boolean; go: Go }) {
  const valid = Boolean(repo) && Number.isInteger(pr) && pr > 0;
  const { data, error, reload } = useLoad(valid && !jobId ? () => api.preview(repo, pr) : null, [repo, pr, jobId]);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<AppError | null>(null);
  const start = async () => {
    setStarting(true);
    setStartError(null);
    try {
      const job = await api.start(repo, pr);
      go(`${pullPath(repo, pr)}/${job.id}`);
    } catch (reason) {
      setStartError(asError(reason));
      setStarting(false);
    }
  };
  if (!valid) return <Message title="That pull request address is not valid" actions={<button type="button" className="button primary" onClick={() => go('/pulls')}>Open pull requests</button>} />;
  if (jobId) return <Progress jobId={jobId} repo={repo} pr={pr} go={go} />;
  if (error) return <><PageHead crumb={<Crumb go={go}>{`${repo} #${pr}`}</Crumb>} title="Pull request" /><ErrorNote error={error} onRetry={reload} /></>;
  if (!data) return <Loading label={`Loading #${pr}`} />;
  const { pullRequest, requirement, changedFiles } = data;
  const added = changedFiles.reduce((sum, file) => sum + file.linesAdded, 0);
  const removed = changedFiles.reduce((sum, file) => sum + file.linesRemoved, 0);
  return (
    <>
      <PageHead crumb={<Crumb go={go}>{`${repo} #${pr}`}</Crumb>} title={pullRequest.title}>
        <button type="button" className="button" onClick={() => openLink(pullRequest.url)}>Bitbucket<Icon name="external" /></button>
        <button type="button" className="button primary" disabled={starting || !changedFiles.length} onClick={start}>{starting ? 'Starting' : 'Analyse'}</button>
      </PageHead>
      {startError && <ErrorNote error={startError} onRetry={start} />}
      {!changedFiles.length && <Note level="medium">This pull request has no changes to analyse.</Note>}
      {!aiEnabled && <Note>AI review is turned off in the settings. The fixed rules will still check the code.</Note>}
      <div className="split wide-left">
        <Panel>
          <div className="panel-head"><h2>Description</h2></div>
          {pullRequest.description ? <p className="prose">{pullRequest.description}</p> : <p className="muted">The author left this empty.</p>}
          <p className="muted small">{count(data.commitCount, 'commit')} by {pullRequest.author}, from <code>{pullRequest.sourceBranch}</code> into <code>{pullRequest.destinationBranch}</code></p>
          <div className="panel-head next"><h2>Changed files</h2><span className="muted">+{added} −{removed}</span></div>
          <ul className="lines">{changedFiles.map((file) => <li key={file.path}><code>{file.path}</code><span className="muted">{file.status === 'modified' ? '' : file.status}</span><span className="muted">+{file.linesAdded} −{file.linesRemoved}</span></li>)}</ul>
        </Panel>
        {requirement ? (
          <Panel title={<button type="button" className="link" onClick={() => openLink(requirement.url ?? '')}>{requirement.key}</button>} aside={<span className="muted">{requirement.status}</span>}>
            <p>{requirement.summary}</p>
            {requirement.acceptanceCriteria.length > 0
              ? <><h3>Acceptance criteria</h3><ol className="steps">{requirement.acceptanceCriteria.map((item) => <li key={item}>{item}</li>)}</ol></>
              : <p className="muted">This issue has no separate acceptance criteria. Ridian will use its summary and description.</p>}
          </Panel>
        ) : <Panel title="Jira issue"><Note level="medium"><strong>The requirement check will not run.</strong><p>{data.requirementNote}</p></Note></Panel>}
      </div>
    </>
  );
}
