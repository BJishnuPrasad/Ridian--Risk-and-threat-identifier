import type { AsyncEvent } from '@forge/events';
import { assertPrNumber, assertSlug } from '../clients/bitbucket';
import { runAnalysis } from '../pipeline/run';
import { connectedBitbucket, forgeLlm, jiraAsApp } from '../platform';
import { toAppError } from '../shared/errors';
import { isReportId, readJob, saveReport, writeJob } from '../storage/reports';
import { readSettings } from '../storage/settings';

/** Runs one analysis in the background, where Forge allows up to 15 minutes. */
export async function handler(event: AsyncEvent): Promise<void> {
  const body = (event.body ?? {}) as Record<string, unknown>;
  if (!isReportId(body.jobId)) return;
  const job = await readJob(body.jobId);
  // A redelivered event must not run a finished job again.
  if (!job || job.status === 'completed' || job.status === 'failed') return;

  try {
    const settings = await readSettings();
    job.status = 'running';
    const report = await runAnalysis({
      reportId: job.id,
      repoSlug: assertSlug(body.repoSlug),
      prNumber: assertPrNumber(body.prNumber),
      bitbucket: await connectedBitbucket(),
      jira: jiraAsApp(),
      llm: settings?.aiEnabled === false ? null : forgeLlm,
      model: settings?.model ?? 'auto',
      onStage: async (key, state, note) => {
        job.stages = job.stages.map((stage) => (stage.key === key ? { ...stage, state, note } : stage));
        await writeJob(job);
      },
    });
    await saveReport(report);
    job.stages = job.stages.map((stage) => (stage.key === 'report' ? { ...stage, state: 'done' } : stage));
    job.status = 'completed';
    job.reportId = report.id;
  } catch (error) {
    console.error('[ridian] analysis failed', error);
    job.stages = job.stages.map((stage) => (stage.state === 'running' ? { ...stage, state: 'failed' } : stage));
    job.status = 'failed';
    job.error = toAppError(error);
  }
  await writeJob(job);
}
