import { afterAll, beforeAll, expect, test, vi } from 'vitest';
const session=vi.hoisted(()=>({id:null as number|null}));
vi.mock('next-auth',()=>({getServerSession:async()=>session.id===null?null:{user:{id:session.id}}}));
vi.mock('@/app/api/auth/[...nextauth]/route',()=>({authOptions:{}}));
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { defaultSettings } from '@/lib/discord/config';
import { POST as execute } from '@/app/api/discord/cases/[id]/execution/route';
import { POST as release } from '@/app/api/discord/cases/[id]/release/route';
import { POST as retry } from '@/app/api/discord/cases/[id]/retry/route';
import { GET as detail, PATCH as report } from '@/app/api/discord/cases/[id]/route';
import { POST as retryCommand } from '@/app/api/discord/commands/[id]/retry/route';
import { POST as complete } from '@/app/api/discord/commands/[id]/complete/route';
const guild='970000000000000001',member='970000000000000002',role='970000000000000003';
let tokenId:number,serial=0;
let originalConfig: Awaited<ReturnType<typeof prisma.discordIntegration.findUnique>>;
const ctx=(id:number)=>({params:Promise.resolve({id:String(id)})});
const req=(body:unknown,bot=true)=>new Request('http://localhost/api/discord/cases/1/execution',{method:'POST',headers:bot?{authorization:'Bearer execution-integration'}:{},body:JSON.stringify(body)});
beforeAll(async()=>{
 const permission=await prisma.permission.upsert({where:{key:'system:super_admin'},create:{key:'system:super_admin'},update:{}});session.id=(await prisma.user.create({data:{username:'Synthetic execution reviewer',userPermissions:{create:{permissionId:permission.id,value:1}}}})).id;
 tokenId=(await prisma.botToken.create({data:{name:'Synthetic execution integration',token:'execution-integration'}})).id;
 originalConfig = await prisma.discordIntegration.findUnique({where:{id:1}});
 await prisma.discordIntegration.upsert({where:{id:1},create:{id:1,revision:1,settings:{settings:{...defaultSettings(),guildId:guild,honeypotEnabled:true,membershipRoleIds:[role]}}},update:{revision:1,settings:{settings:{...defaultSettings(),guildId:guild,honeypotEnabled:true,membershipRoleIds:[role]}}}});
});
afterAll(async () => {
  // The integration files share a database and can run in either order.
  if (session.id !== null) await prisma.discordCommand.deleteMany({where:{requestedBy:session.id}});
  if (originalConfig) {
    await prisma.discordIntegration.update({
      where: {id: 1},
      data: {revision: originalConfig.revision, settings: originalConfig.settings as Prisma.InputJsonValue, updatedAt: originalConfig.updatedAt},
    });
  } else {
    await prisma.discordIntegration.deleteMany({where:{id:1}});
  }
  await prisma.$disconnect();
});
const fixture=(memberId=member, occurredAt=new Date())=>prisma.discordModerationCase.create({data:{triggerId:String(BigInt('970000000000000100')+BigInt(++serial)),guildId:guild,memberId,roleIds:[role],configRevision:1,configSnapshot:{timeoutHours:24},action:'timeout',status:'pending',occurredAt,timeoutUntil:new Date(Date.now()+86400000)}});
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
 const mc=await fixture('970000000000000015');await runningRelease(mc.id);expect((await execute(req(reserve),ctx(mc.id))).status).toBe(409);expect((await prisma.discordModerationCase.findUniqueOrThrow({where:{id:mc.id}})).execution).toBeNull();
});
test('reviewed retry does not create autonomous pending work and requires its current claim',async()=>{
 const mc=await fixture('970000000000000016');await prisma.discordModerationCase.update({where:{id:mc.id},data:{status:'failed'}});
 const response=await retry(req({requestKey:'reviewed-'+mc.id,action:'punishment',version:1},false),ctx(mc.id));expect(response.status).toBe(202);const command=(await response.json()).data;
 expect((await prisma.discordModerationCase.findUniqueOrThrow({where:{id:mc.id}})).status).toBe('failed');
 expect((await execute(req({...reserve,version:2}),ctx(mc.id))).status).toBe(409);
 await prisma.discordCommand.update({where:{id:command.id},data:{status:'running',claimedBy:tokenId,claimToken:'review-claim',leaseUntil:new Date(Date.now()+300000)}});
 expect((await execute(req({...reserve,version:2,commandId:command.id,claimToken:'review-claim',generation:1}),ctx(mc.id))).status).toBe(200);
 expect((await retry(req({requestKey:'duplicate-review',action:'punishment',version:2},false),ctx(mc.id))).status).toBe(409);
});

test('a retired execution key stays replay-only after another attempt settles', async () => {
  const item = await fixture('970000000000000012');
  const attempt = async (requestKey: string) => {
    const result = await execute(req({...reserve,requestKey}),ctx(item.id));
    expect(result.status).toBe(200);
    return (await result.json()).data;
  };
  const settle = (token: string) => execute(req({action:'settle',token}),ctx(item.id));
  const first = await attempt('attempt-A');
  expect((await settle(first.token)).status).toBe(200);
  const second = await attempt('attempt-B');
  expect(second.replay).toBe(false);
  expect(second.token).not.toBe(first.token);
  expect((await settle(second.token)).status).toBe(200);
  expect(await attempt('attempt-A')).toEqual({...first,replay:true,settled:true});
  expect(await attempt('attempt-B')).toEqual({...second,replay:true,settled:true});
});

test('release fences sibling timeouts and waits for every unresolved member reservation', async () => {
  const subject = '970000000000000013';
  const older = await fixture(subject);
  const pending = await fixture(subject);
  const target = await fixture(subject);
  const unrelated = await fixture('970000000000000014');
  const reserved = await execute(req(reserve),ctx(older.id));
  const token = (await reserved.json()).data.token;
  const claim = await runningRelease(target.id);
  expect((await release(req({requestKey:'release-sibling'},false),ctx(pending.id))).status).toBe(409);
  expect((await release(req({requestKey:'release-'+target.id},false),ctx(target.id))).status).toBe(202);
  const prepare = () => execute(req({action:'release',...claim}),ctx(target.id));
  const finish = () => complete(req({claimToken:claim.claimToken,generation:claim.generation,success:true,result:{}}),ctx(claim.commandId));
  expect((await execute(req(reserve),ctx(pending.id))).status).toBe(409);
  expect((await execute(req(reserve),ctx(unrelated.id))).status).toBe(200);
  expect((await prepare()).status).toBe(409);
  expect((await finish()).status).toBe(409);
  expect((await execute(req({action:'settle',token}),ctx(older.id))).status).toBe(200);
  expect((await prepare()).status).toBe(200);
  const newer = await fixture(subject, new Date(Date.now() + 1000));
  expect((await execute(req(reserve),ctx(newer.id))).status).toBe(409);
  expect((await finish()).status).toBe(200);
  expect((await execute(req(reserve),ctx(newer.id))).status).toBe(200);
  expect(await prisma.discordModerationCase.count({where:{memberId:subject,status:'released'}})).toBe(3);
  const delayed = await fixture(subject,older.occurredAt);
  expect((await execute(req(reserve),ctx(delayed.id))).status).toBe(409);
});

test('delayed timeout with a lost report can be fenced past its estimated expiry and reconciled', async () => {
  const subject = '970000000000000017';
  const original = await fixture(subject, new Date(Date.now() - 26 * 3600000));
  const pending = await fixture(subject);
  await prisma.discordModerationCase.update({
    where: {id:original.id}, data: {timeoutUntil:new Date(Date.now() - 2 * 3600000)},
  });
  const result = await execute(req(reserve),ctx(original.id));
  expect(result.status).toBe(200);
  const token = (await result.json()).data.token;
  const appliedAt = new Date(Date.now() - 3600000);
  const timeoutUntil = new Date(appliedAt.getTime() + 24 * 3600000);
  const claim = await runningRelease(original.id);
  const prepare = () => execute(req({action:'release',...claim}),ctx(original.id));
  expect((await execute(req(reserve),ctx(pending.id))).status).toBe(409);
  expect((await prepare()).status).toBe(409);
  expect((await (await execute(req(reserve),ctx(original.id))).json()).data).toMatchObject({replay:true,settled:false});
  const receipt = {status:'applied',executionToken:token,appliedAt,timeoutUntil};
  expect((await report(req(receipt),ctx(original.id))).status).toBe(200);
  expect((await report(req(receipt),ctx(original.id))).status).toBe(200);
  expect((await prepare()).status).toBe(200);
  const finish = {claimToken:claim.claimToken,generation:claim.generation,success:true,result:{}};
  expect((await complete(req(finish),ctx(claim.commandId))).status).toBe(200);
  expect(await prisma.discordModerationCase.count({where:{memberId:subject,status:'released'}})).toBe(2);
});

test('retry cannot duplicate a replacement release for the same guild member', async () => {
  const subject = '970000000000000019';
  const original = await fixture(subject);
  const replacement = await fixture(subject);
  const claim = await runningRelease(original.id);
  await prisma.discordCommand.update({where:{id:claim.commandId},data:{status:'failed'}});
  expect((await release(req({requestKey:'replacement-release'},false),ctx(replacement.id))).status).toBe(202);
  expect((await retryCommand(req({},false),ctx(claim.commandId))).status).toBe(409);
  expect((await prisma.discordCommand.findUniqueOrThrow({where:{id:claim.commandId}})).status).toBe('failed');
});
