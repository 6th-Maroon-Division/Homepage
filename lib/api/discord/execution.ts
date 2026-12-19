import type { Prisma } from '@/generated/prisma/client';
import { memberTimeouts, requireSafeRelease } from './timeout-fence';
import { commandInvalidReason } from './commands';
import { randomUUID } from 'node:crypto';
import { apiSuccess } from '@/lib/api/response';
import { classifyMember, record, snowflake } from '@/lib/discord/config';
import { writeApiAudit } from '@/lib/api/audit';
import { body, botOnly, discordApi, fail, oneOfStrings, id, int, integration, json, query, transaction } from './shared';

/** Reservations do not expire: lease expiry cannot prove a Discord write stopped. */
export function execution(request: Request, value: string) {
  return discordApi(request, undefined, async (p, audit) => {
    botOnly(p); query(request); const caseId=id(value);
    const b=await body(request,['action','requestKey','version','configRevision','roleIds','token','commandId','claimToken','generation']);
    if(!oneOfStrings(b.action, ['reserve','settle','release']))fail(422,'Unknown execution action.');
    const result=await transaction(async tx=>{
      const mc=await tx.discordModerationCase.findUnique({where:{id:caseId}});
      if(!mc)return fail(404,'Case not found.');
      const current=record(mc.execution)?mc.execution:null;
      if(b.action==='release') {
        if(!int(b.commandId,1)||typeof b.claimToken!=='string'||!int(b.generation,1))return fail(422,'Release claim identity is required.');
        const command=await tx.discordCommand.findUnique({where:{id:b.commandId}});
        if(!command||command.kind!=='timeout.release'||(command.payload as {caseId:number}).caseId!==caseId||command.status!=='running'||command.claimedBy!==p.tokenId||command.claimToken!==b.claimToken||command.generation!==b.generation||!command.leaseUntil||command.leaseUntil<=new Date()||await commandInvalidReason(tx,command))return fail(409,'Release claim is no longer active.');
        await requireSafeRelease(tx, mc);
        return {allowed:true};
      }
      if(b.action==='settle') {
        if(!current||current.ownerId!==p.tokenId||current.token!==b.token)return fail(409,'Execution reservation does not match.');
        if(current.phase==='settled'&&current.outcome!=='not_applied')return fail(409,'Execution already has a different result.');
        await tx.discordModerationCase.update({where:{id:caseId},data:{execution:json({...current,phase:'settled',outcome:'not_applied'})}});
        return {settled:true};
      }
      if(typeof b.requestKey!=='string'||!/^[-a-zA-Z0-9_:]{8,150}$/.test(b.requestKey)||!int(b.version,1)||!int(b.configRevision,1)||!Array.isArray(b.roleIds)||b.roleIds.length>250||!b.roleIds.every(snowflake))return fail(422,'Execution key, version, current configuration and roles are required.');
      // Only the owning worker can recover an existing token. Replays never permit another dispatch.
      const receipts = Array.isArray(current?.receipts) ? current.receipts.filter((entry): entry is Prisma.JsonObject => record(entry)) : [];
      const prior = current?.requestKey === b.requestKey ? current
        : receipts.find(entry => entry.requestKey === b.requestKey);
      if (prior) {
        if (prior.ownerId !== p.tokenId) return fail(409, 'Execution belongs to another bot credential.');
        return {token:prior.token, version:prior.version, replay:true, settled:prior.phase === 'settled'};
      }
      let reviewed=false;
      if(b.commandId!==undefined&&b.commandId!==null) {
        if(!int(b.commandId,1))return fail(422,'Invalid retry command.');
        const command=await tx.discordCommand.findUnique({where:{id:b.commandId}});
        if(!command||command.kind!=='moderation.retry'||(command.payload as {caseId:number}).caseId!==caseId||command.status!=='running'||command.claimedBy!==p.tokenId||command.claimToken!==b.claimToken||command.generation!==b.generation||!command.leaseUntil||command.leaseUntil<=new Date()||await commandInvalidReason(tx,command))return fail(409,'Reviewed retry claim is no longer authorized.');
        reviewed=true;
      }
      if(current?.phase==='reserved'||mc.releaseRequestedAt||mc.releasedAt||mc.status!=='pending'&&!(reviewed&&mc.status==='failed')||mc.executionVersion!==b.version)return fail(409,'Punishment is fenced or already executing.');
      const {row,settings}=await integration(tx);
      if(row?.revision!==b.configRevision||settings.guildId!==mc.guildId||!settings.honeypotEnabled||classifyMember(settings,mc.memberId,b.roleIds as string[])!==mc.action)return fail(409,'Current moderation policy no longer authorizes this punishment.');
      // Block all dispatch during a member-wide clear, then only stale triggers.
      if (mc.action === 'timeout' && await tx.discordModerationCase.findFirst({
        where: { ...memberTimeouts(mc), OR: [
          { releaseRequestedAt: { not: null }, releasedAt: null },
          { releaseRequestedAt: { gte: mc.occurredAt } },
        ] },
        select: { id: true },
      })) return fail(409, 'A release supersedes this timeout trigger.');
      // Keep old keys and their original credentials inside the private execution JSON.
      if (current) receipts.push({
        requestKey: current.requestKey, token: current.token, ownerId: current.ownerId,
        version: current.version, phase: current.phase,
      });
      const token=randomUUID();
      await tx.discordModerationCase.update({where:{id:caseId},data:{execution:json({receipts,token,version:mc.executionVersion,requestKey:b.requestKey,ownerId:p.tokenId,phase:'reserved'})}});
      await writeApiAudit(tx,audit,{action:'discord.case.execution_reserved',resource:'discord_case',resourceId:value,outcome:'success'});
      return {token,version:mc.executionVersion,replay:false,settled:false};
    });
    return apiSuccess(result);
  });
}
