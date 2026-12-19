import { apiSuccess } from '@/lib/api/response';
import { record } from '@/lib/discord/config';
import { commandDto, enqueue } from './commands';
import { body, demand, discordApi, fail, oneOfStrings, id, int, integration, query, transaction } from './shared';

export function retryCase(request:Request,value:string) {
  return discordApi(request,'discord:retry',async(p,audit)=>{
    demand(p,'discord:configure'); if(p.kind!=='user')return fail(403,'A staff session must review moderation retries.'); query(request);
    const caseId=id(value),b=await body(request,['requestKey','action','version']);
    if(!oneOfStrings(b.action, ['punishment','cleanup'])||!int(b.version,1))return fail(422,'Select punishment or cleanup and the reviewed case version.');
    const result=await transaction(async tx=>{
      const mc=await tx.discordModerationCase.findUnique({where:{id:caseId}});
      if(!mc)return fail(404,'Case not found.');
      const kind=b.action==='punishment'?'moderation.retry':'cleanup.retry';
      const existing=await tx.discordCommand.findUnique({where:{requestKey:String(b.requestKey)}});
      if(existing) {
        const payload=existing.payload as {caseId:number;reviewedVersion:number};
        if(existing.kind!==kind||payload.caseId!==caseId||payload.reviewedVersion!==b.version)return fail(409,'This key represents a different review.');
        return enqueue(tx,p,audit,b.requestKey,kind,existing.payload as Record<string,unknown>);
      }
      if(mc.executionVersion!==b.version||mc.action==='exempt'||record(mc.execution)&&mc.execution.phase==='reserved')return fail(409,'Case changed or an execution is unresolved.');
      if(b.action==='punishment'&&(mc.status!=='failed'||mc.releaseRequestedAt||mc.releasedAt))return fail(409,'Only an unreleased failed punishment can be retried.');
      if(b.action==='cleanup'&&(!record(mc.cleanup)||Number(mc.cleanup.failed)<=0))return fail(409,'Only incomplete cleanup can be retried.');
      const pending=await tx.discordCommand.findFirst({where:{kind:{in:['moderation.retry','cleanup.retry']},status:{in:['pending','running']},payload:{path:['caseId'],equals:caseId}}});
      if(pending)return fail(409,'A reviewed retry is already pending.');
      const {row,settings}=await integration(tx);
      if(!row||settings.guildId!==mc.guildId||!settings.honeypotEnabled)return fail(409,'Review current moderation configuration first.');
      const executionVersion=mc.executionVersion+(b.action==='punishment'?1:0);
      if(b.action==='punishment')await tx.discordModerationCase.update({where:{id:caseId},data:{executionVersion}});
      return enqueue(tx,p,audit,b.requestKey,kind,{caseId,configRevision:row.revision,executionVersion,reviewedVersion:b.version,occurredAt:mc.occurredAt.toISOString()});
    });
    return apiSuccess(commandDto(result),{status:202});
  });
}
