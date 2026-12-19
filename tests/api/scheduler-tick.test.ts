import { afterEach, expect, it, vi } from 'vitest';
import { runSchedulerTick } from '@/lib/scheduler/tick';
import { maintainDiscordEvidence } from '@/lib/discord/evidence-maintenance';
import { discoverJobs, runNextJob } from '@/lib/scheduler/worker';

vi.mock('@/lib/discord/evidence-maintenance', () => ({ maintainDiscordEvidence: vi.fn() }));
vi.mock('@/lib/scheduler/worker', () => ({ discoverJobs: vi.fn(), runNextJob: vi.fn() }));
afterEach(() => { vi.restoreAllMocks(); vi.resetAllMocks(); });

it('drains due jobs on every tick despite recurring evidence failures', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(maintainDiscordEvidence).mockRejectedValue(new Error('private audit failure'));
  for (let i = 0; i < 2; i++) {
    vi.mocked(runNextJob).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await runSchedulerTick(() => false)).toBe(false);
  }
  expect(discoverJobs).toHaveBeenCalledTimes(2);
  expect(runNextJob).toHaveBeenCalledTimes(4);
  expect(log).toHaveBeenCalledTimes(2);
  expect(JSON.parse(log.mock.calls[0][0])).toEqual({event:'scheduler.evidence_maintenance_failed',timestamp:expect.any(String)});
});

it('still runs maintenance when discovery fails', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(discoverJobs).mockRejectedValueOnce(new Error());
  expect(await runSchedulerTick(() => false)).toBe(false);
  expect(maintainDiscordEvidence).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledWith(expect.stringContaining('scheduler.tick_failed'));
});

it('caps the drain and respects shutdown before starting more work', async () => {
  vi.mocked(runNextJob).mockResolvedValue(true);
  expect(await runSchedulerTick(() => false)).toBe(true);
  expect(await runSchedulerTick(() => true)).toBe(true);
  expect(runNextJob).toHaveBeenCalledTimes(100);
  expect(maintainDiscordEvidence).toHaveBeenCalledOnce();
});
