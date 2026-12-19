import { afterAll, beforeAll, expect, test, vi } from 'vitest';
const session=vi.hoisted(()=>({id:null as number|null}));
vi.mock('next-auth',()=>({getServerSession:async()=>session.id===null?null:{user:{id:session.id}}}));
vi.mock('@/app/api/auth/[...nextauth]/route',()=>({authOptions:{}}));
import { prisma } from '@/lib/prisma';
import { defaultSettings } from '@/lib/discord/config';
import { POST as execute } from '@/app/api/discord/cases/[id]/execution/route';
import { POST as release } from '@/app/api/discord/cases/[id]/release/route';
import { POST as retry } from '@/app/api/discord/cases/[id]/retry/route';
import { GET as detail, PATCH as report } from '@/app/api/discord/cases/[id]/route';
import { POST as complete } from '@/app/api/discord/commands/[id]/complete/route';
const guild='970000000000000001',member='970000000000000002',role='970000000000000003';
let tokenId:number,serial=0;
const ctx=(id:number)=>({params:Promise.resolve({id:String(id)})});
const req=(body:unknown,bot=true)=>new Request('http://localhost/api/discord/cases/1/execution',{method:'POST',headers:bot?{authorization:'Bearer execution-integration'}:{},body:JSON.stringify(body)});
beforeAll(async()=>{
 const permission=await prisma.permission.upsert({where:{key:'system:super_admin'},create:{key:'system:super_admin'},update:{}});session.id=(await prisma.user.create({data:{username:'Synthetic execution reviewer',userPermissions:{create:{permissionId:permission.id,value:1}}}})).id;
 tokenId=(await prisma.botToken.create({data:{name:'Synthetic execution integration',token:'execution-integration'}})).id;
 await prisma.discordIntegration.upsert({where:{id:1},create:{id:1,revision:1,settings:{settings:{...defaultSettings(),guildId:guild,honeypotEnabled:true,membershipRoleIds:[role]}}},update:{revision:1,settings:{settings:{...defaultSettings(),guildId:guild,honeypotEnabled:true,membershipRoleIds:[role]}}}});
});
afterAll(async()=>{await prisma.$disconnect();});
const fixture=()=>prisma.discordModerationCase.create({data:{triggerId:String(BigInt('970000000000000100')+BigInt(++serial)),guildId:guild,memberId:member,roleIds:[role],configRevision:1,configSnapshot:{timeoutHours:24},action:'timeout',status:'pending',occurredAt:new Date(),timeoutUntil:new Date(Date.now()+86400000)}});
const reserve={action:'reserve',requestKey:'execution-original',version:1,configRevision:1,roleIds:[role]};
async function runningRelease(id:number){
 const response=await release(req({requestKey:'release-'+id},false),ctx(id));expect(response.status).toBe(202);const command=(await response.json()).data;
 await prisma.discordCommand.update({where:{id:command.id},data:{status:'running',claimedBy:tokenId,claimToken:'release-claim',leaseUntil:new Date(Date.now()+300000)}});
 return {commandId:command.id,claimToken:'release-claim',generation:command.generation};
}
test('a queued release fences new execution and cannot pass an unresolved reservation',async()=>{
 const mc=await fixture();const reservation=await execute(req(reserve),ctx(mc.id));expect(reservation.status).toBe(200);const token=(await reservation.json()).data.token;
 const claim=await runningRelease(mc.id);
 const saved=await prisma.discordModerationCase.findUniqueOrThrow({where:{id:mc.id}});expect(saved.executionVersion).toBe(2);expect(saved.releaseRequestedAt).not.toBeNull();
 expect((await execute(req({...reserve,requestKey:'different-key',version:2}),ctx(mc.id))).status).toBe(409);
 expect((await execute(req({action:'release',...claim}),ctx(mc.id))).status).toBe(409);
 expect((await complete(req({claimToken:claim.claimToken,generation:claim.generation,success:true,result:{}}),ctx(claim.commandId))).status).toBe(409);
 const appliedAt=new Date();expect((await report(req({status:'applied',executionToken:token,appliedAt:appliedAt.toISOString(),timeoutUntil:new Date(appliedAt.getTime()+86400000).toISOString()}),ctx(mc.id))).status).toBe(200);
 expect((await execute(req({action:'release',...claim}),ctx(mc.id))).status).toBe(200);
 expect((await complete(req({claimToken:claim.claimToken,generation:claim.generation,success:true,result:{}}),ctx(claim.commandId))).status).toBe(200);
 expect((await execute(req({...reserve,requestKey:'after-release',version:2}),ctx(mc.id))).status).toBe(409);
 const replay=await execute(req(reserve),ctx(mc.id));expect((await replay.json()).data).toMatchObject({replay:true,settled:true});
 const view=await detail(new Request('http://localhost/api/discord/cases/'+mc.id,{headers:{authorization:'Bearer execution-integration'}}),ctx(mc.id));expect(JSON.stringify(await view.json())).not.toContain(token);
});
test('release-first ordering prevents dispatch even with an otherwise valid original version',async()=>{
 const mc=await fixture();await runningRelease(mc.id);expect((await execute(req(reserve),ctx(mc.id))).status).toBe(409);expect((await prisma.discordModerationCase.findUniqueOrThrow({where:{id:mc.id}})).execution).toBeNull();
});
test('reviewed retry does not create autonomous pending work and requires its current claim',async()=>{
 const mc=await fixture();await prisma.discordModerationCase.update({where:{id:mc.id},data:{status:'failed'}});
 const response=await retry(req({requestKey:'reviewed-'+mc.id,action:'punishment',version:1},false),ctx(mc.id));expect(response.status).toBe(202);const command=(await response.json()).data;
 expect((await prisma.discordModerationCase.findUniqueOrThrow({where:{id:mc.id}})).status).toBe('failed');
 expect((await execute(req({...reserve,version:2}),ctx(mc.id))).status).toBe(409);
 await prisma.discordCommand.update({where:{id:command.id},data:{status:'running',claimedBy:tokenId,claimToken:'review-claim',leaseUntil:new Date(Date.now()+300000)}});
 expect((await execute(req({...reserve,version:2,commandId:command.id,claimToken:'review-claim',generation:1}),ctx(mc.id))).status).toBe(200);
 expect((await retry(req({requestKey:'duplicate-review',action:'punishment',version:2},false),ctx(mc.id))).status).toBe(409);
});
