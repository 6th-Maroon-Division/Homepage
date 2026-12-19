import type { DiscordModerationCase, Prisma } from '@/generated/prisma/client';
import { record } from '@/lib/discord/config';
import { fail } from './shared';

// Discord clears one timeout per guild member, regardless of which case set it.
export function memberTimeouts(mc: DiscordModerationCase) {
  return { guildId: mc.guildId, memberId: mc.memberId, action: 'timeout' };
}

// A replacement request and a retry must contend for the same member-wide release.
export async function checkReleaseQueue(tx: Prisma.TransactionClient, mc: DiscordModerationCase, requestKey?: unknown) {
  const pending = await tx.discordCommand.findFirst({
    where: {
      kind: 'timeout.release',
      status: { in: ['pending', 'running'] },
      AND: [
        { payload: { path: ['guildId'], equals: mc.guildId } },
        { payload: { path: ['memberId'], equals: mc.memberId } },
      ],
    },
    select: { requestKey: true },
  });
  // enqueue verifies the original payload and requester on a same-key replay.
  if (pending && pending.requestKey !== requestKey) fail(409, 'Release is already pending.');
}

export async function requireSafeRelease(tx: Prisma.TransactionClient, mc: DiscordModerationCase | null) {
  if (!mc?.releaseRequestedAt || record(mc.execution) && mc.execution.phase === 'reserved') {
    return fail(409, 'Resolve outstanding punishment before clearing the timeout.');
  }
  const pending = await tx.discordModerationCase.findFirst({
    where: { ...memberTimeouts(mc), id: { not: mc.id }, execution: { path: ['phase'], equals: 'reserved' } },
    select: { id: true },
  });
  if (pending) fail(409, 'Another timeout for this member is still being resolved.');
  return mc.releaseRequestedAt;
}
