import { maintainDiscordEvidence } from '../discord/evidence-maintenance';
import { discoverJobs, runNextJob } from './worker';

export async function runSchedulerTick(stopping: () => boolean) {
  let succeeded = true;
  try {
    await discoverJobs();
    for (let count = 0; count < 100 && !stopping(); count++) {
      if (!await runNextJob()) break;
    }
  } catch {
    succeeded = false;
    console.error(JSON.stringify({ event: 'scheduler.tick_failed', timestamp: new Date().toISOString() }));
  }
  if (!stopping()) {
    try {
      await maintainDiscordEvidence();
    } catch {
      succeeded = false;
      console.error(JSON.stringify({ event: 'scheduler.evidence_maintenance_failed', timestamp: new Date().toISOString() }));
    }
  }
  return succeeded;
}
