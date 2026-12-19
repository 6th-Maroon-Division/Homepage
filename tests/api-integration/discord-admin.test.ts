import { afterAll, beforeAll, expect, test, vi } from 'vitest';
const session=vi.hoisted(()=>({id:null as number|null}));
vi.mock('next-auth',()=>({getServerSession:async()=>session.id===null?null:{user:{id:session.id}}}));
vi.mock('@/app/api/auth/[...nextauth]/route',()=>({authOptions:{}}));
import { prisma } from '@/lib/prisma';
import { defaultSettings } from '@/lib/discord/config';
import { GET as configGet, PUT as configPut } from '@/app/api/discord/config/route';
import { PATCH as retentionPatch } from '@/app/api/discord/retention/route';
import { POST as heartbeat } from '@/app/api/discord/heartbeat/route';
import { POST as queue } from '@/app/api/discord/commands/route';
import { POST as announce } from '@/app/api/discord/announcements/[id]/route';
import { GET as render } from '@/app/api/discord/announcements/[id]/render/route';
import { POST as renew } from '@/app/api/discord/commands/[id]/lease/route';
import { POST as claim } from '@/app/api/discord/commands/claim/route';
import { POST as complete } from '@/app/api/discord/commands/[id]/complete/route';
import { POST as caseCreate } from '@/app/api/discord/cases/route';
import { POST as evidenceCreate, GET as evidenceList } from '@/app/api/discord/evidence/route';
import { GET as attachment } from '@/app/api/discord/evidence/[id]/attachments/[index]/route';
import { PATCH as evidenceAction } from '@/app/api/discord/evidence/[id]/route';
import { PATCH as memberName } from '@/app/api/discord/members/[discordId]/name/route';
import { POST as signupCreate, DELETE as signupDelete, PATCH as signupMove } from '@/app/api/discord/members/[discordId]/orbats/[id]/signup/route';
import { PATCH as memberAvailability } from '@/app/api/discord/members/[discordId]/orbats/[id]/availability/route';
import { PATCH as websiteProfile } from '@/app/api/users/[id]/route';
import { maintainDiscordEvidence, RECOVERY_MS } from '@/lib/discord/evidence-maintenance';
let admin:number,member:number;
const guild='990000000000000001',discordId='990000000000000002',channel='990000000000000003',role='990000000000000004';
const req=(path:string,method='GET',body?:unknown,bot=false,key?:string)=>new Request(`http://localhost/api/discord/${path}`,{method,headers:{...(bot?{authorization:'Bearer discord-admin-integration'}:{}),...(key?{'Idempotency-Key':key}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
const ctx=(id:number)=>({params:Promise.resolve({id:String(id)})});
const mc=(orbatId:number)=>({params:Promise.resolve({id:String(orbatId),discordId})});
beforeAll(async()=>{
  const permission=await prisma.permission.upsert({where:{key:'system:super_admin'},create:{key:'system:super_admin'},update:{}});
  admin=(await prisma.user.create({data:{username:'Discord admin integration',userPermissions:{create:{permissionId:permission.id,value:1}}}})).id;
  member=(await prisma.user.create({data:{username:'Discord member integration',accounts:{create:{provider:'discord',providerUserId:discordId}}}})).id;
  await prisma.botToken.create({data:{name:'Discord integration',token:'discord-admin-integration'}});
  session.id=admin;
});
afterAll(async()=>{await prisma.$disconnect();});
test('configuration revisions and bot acknowledgement remain separate, and revoked configuration access is denied',async()=>{
  const first=await (await configGet(req('config'))).json(); expect(first.data.revision).toBe(0);
  const settings={...defaultSettings(),guildId:guild,websiteUrl:'https://unit.example',announcementsEnabled:true,announcementChannelId:channel,welcomeChannelId:channel,nicknameSync:true,honeypotEnabled:true,honeypotChannelId:channel,staffLogChannelId:channel,membershipRoleIds:[role]};
  expect((await configPut(req('config','PUT',{revision:0,settings}))).status).toBe(200);
  expect((await configPut(req('config','PUT',{revision:0,settings}))).status).toBe(409);
  expect((await heartbeat(req('heartbeat','POST',{guildId:guild,appliedRevision:1,botVersion:'test',health:'healthy',metadata:{roles:[],channels:[]}},true))).status).toBe(200);
  const state=await (await configGet(req('config'))).json();expect(state.data).toMatchObject({revision:1,appliedRevision:1,health:'healthy'});
  session.id=member;expect((await configPut(req('config','PUT',{revision:1,settings}))).status).toBe(403);session.id=admin;
});
test('commands persist claims and acknowledgements, reject stale tokens, and replay terminal results safely',async()=>{
  const queued=await (await queue(req('commands','POST',{requestKey:'integration-command-1',kind:'welcome.test',payload:{}}))).json();expect(queued.data.status).toBe('pending');
  const claimed=await (await claim(req('commands/claim','POST',{},true))).json();expect(claimed.data.status).toBe('running');
  const result={claimToken:claimed.data.claimToken,generation:claimed.data.generation,success:true,result:{}};
  expect((await complete(req('complete','POST',{...result,claimToken:'stale'},true),ctx(queued.data.id))).status).toBe(409);
  expect((await complete(req('complete','POST',result,true),ctx(queued.data.id))).status).toBe(200);
  expect((await complete(req('complete','POST',result,true),ctx(queued.data.id))).status).toBe(200);
  expect(await prisma.discordCommand.count({where:{requestKey:'integration-command-1'}})).toBe(1);
});
test('evidence captures bytes, automatic expiry is recoverable, restore and indefinite marking protect against purge, manual purge removes bytes',async()=>{
  const now=new Date();
  const created=await (await caseCreate(req('cases','POST',{triggerId:'990000000000000010',guildId:guild,memberId:discordId,roleIds:[],configRevision:1,occurredAt:now.toISOString()},true))).json();expect(created.data.action).toBe('ban');
  const upload={caseId:created.data.id,messageId:'990000000000000011',channelId:channel,authorId:discordId,sentAt:now.toISOString(),content:'evidence text',attachments:[{name:'proof.txt',contentType:'text/plain',dataBase64:Buffer.from('proof').toString('base64')}]};
  const response=await evidenceCreate(req('evidence','POST',upload,true));expect(response.status).toBe(201);expect((await evidenceCreate(req('evidence','POST',upload,true))).status).toBe(201);const saved=(await response.json()).data;
  const download = (index = '0') => attachment(req('evidence/'+saved.id+'/attachments/'+index), {params:Promise.resolve({id:String(saved.id),index})});
  const list = await evidenceList(req('evidence?caseId='+created.data.id));
  expect(list.status).toBe(200);
  expect((await list.json()).data[0].attachments).toEqual([{name:'proof.txt',contentType:'text/plain'}]);
  const file = await download();
  expect(file.headers.get('cache-control')).toBe('private, no-store');
  expect(file.headers.get('content-disposition')).toBe('attachment');
  expect(await file.text()).toBe('proof');
  expect((await download('10')).status).toBe(400);
  expect((await download('1')).status).toBe(404);
  session.id=member;
  expect((await download()).status).toBe(403);
  session.id=admin;
  const original=await prisma.discordEvidence.findUniqueOrThrow({where:{id:saved.id}});
  const expiry=new Date(original.expiresAt!.getTime()+1);await maintainDiscordEvidence(expiry);
  let row=await prisma.discordEvidence.findUniqueOrThrow({where:{id:saved.id}});expect(row.content).toBe('evidence text');expect(row.deletedAt).toEqual(expiry);expect(row.recoverUntil!.getTime()-expiry.getTime()).toBe(RECOVERY_MS);
  expect((await evidenceAction(req('evidence','PATCH',{version:row.version,action:'restore'}),ctx(row.id))).status).toBe(200);
  row=await prisma.discordEvidence.findUniqueOrThrow({where:{id:row.id}});
  expect((await evidenceAction(req('evidence','PATCH',{version:row.version,action:'indefinite'}),ctx(row.id))).status).toBe(200);
  await maintainDiscordEvidence(new Date(expiry.getTime()+2*RECOVERY_MS));row=await prisma.discordEvidence.findUniqueOrThrow({where:{id:row.id}});expect(row.purgedAt).toBeNull();expect(row.indefinite).toBe(true);
  session.id=member;expect((await evidenceList(req('evidence'))).status).toBe(403);session.id=admin;
  const deleted=await evidenceAction(req('evidence','PATCH',{version:row.version,action:'delete'}),ctx(row.id));expect(deleted.status).toBe(200);
  row=await prisma.discordEvidence.findUniqueOrThrow({where:{id:row.id}});
  expect((await download()).status).toBe(200);
  await prisma.discordEvidence.update({where:{id:row.id},data:{recoverUntil:new Date(0)}});
  expect((await download()).status).toBe(404);
  await maintainDiscordEvidence(row.recoverUntil!);const purged=await prisma.discordEvidence.findUniqueOrThrow({where:{id:row.id}});expect(purged.content).toBeNull();expect(purged.attachments).toBeNull();expect(purged.purgedAt).not.toBeNull();
  expect((await download()).status).toBe(404);
  expect((await evidenceCreate(req('evidence','POST',upload,true))).status).toBe(409);
});
test('retention extends active evidence across multiple pages without reducing existing deadlines',async()=>{
  const revision=(await (await configGet(req('config'))).json()).data.revision;
  expect((await retentionPatch(req('retention','PATCH',{revision,retention:{mode:'days',days:30}}))).status).toBe(200);
  const mc=await prisma.discordModerationCase.findFirstOrThrow();
  const item=await prisma.discordEvidence.create({data:{caseId:mc.id,messageId:'990000000000000019',channelId:channel,authorId:discordId,sentAt:new Date(),content:'keep',expiresAt:new Date(Date.now()+30*86400000)}});
  expect((await retentionPatch(req('retention','PATCH',{revision:revision+1,retention:{mode:'days',days:7}}))).status).toBe(200);
  expect((await prisma.discordEvidence.findUniqueOrThrow({where:{id:item.id}})).expiresAt).toEqual(item.expiresAt);
  const capturedAt = new Date('2024-02-28T15:00:00.123Z');
  const expiresAt = new Date('2024-03-06T15:00:00.123Z');
  const base = {caseId:mc.id,channelId:channel,authorId:discordId,sentAt:capturedAt,capturedAt,expiresAt};
  await prisma.discordEvidence.createMany({data:[
    ...Array.from({length:205},(_,i)=>({...base,messageId:String(BigInt('990000000000001000') + BigInt(i))})),
    {...base,messageId:'990000000000001300',deletedAt:capturedAt},
    {...base,messageId:'990000000000001301',indefinite:true,expiresAt:null},
    {...base,messageId:'990000000000001302',deletedAt:capturedAt,purgedAt:capturedAt},
  ]});
  expect((await retentionPatch(req('retention','PATCH',{revision:revision+2,retention:{mode:'days',days:14}}))).status).toBe(200);
  expect(await prisma.discordEvidence.count({where:{capturedAt,version:2,expiresAt:new Date('2024-03-13T15:00:00.123Z')}})).toBe(205);
  expect(await prisma.discordEvidence.count({where:{capturedAt,version:1}})).toBe(3);
  expect(await prisma.discordEvidence.findUniqueOrThrow({where:{id:item.id}})).toMatchObject({expiresAt:item.expiresAt,version:1});
});
test('website and Discord name updates share compare-and-set revision without storing rank prefix',async()=>{
  session.id=member;
  expect((await websiteProfile(new Request('http://localhost/api/users/me',{method:'PATCH',body:JSON.stringify({username:'Website name'})}),ctx(member))).status).toBe(200);session.id=admin;
  expect((await memberName(req('name','PATCH',{nameRevision:0,username:'Stale name'},true),{params:Promise.resolve({discordId})})).status).toBe(409);
  expect((await memberName(req('name','PATCH',{nameRevision:1,username:'Moderator correction',actorDiscordId:guild},true),{params:Promise.resolve({discordId})})).status).toBe(200);
  expect((await prisma.user.findUniqueOrThrow({where:{id:member}})).nameRevision).toBe(2);
});
test('member interactions enforce capacity, ownership, signup cancellation replay and availability cutoff despite bot superadmin',async()=>{
  const orbat=await prisma.orbat.create({data:{name:'Discord integration operation',createdById:admin,startsAtUtc:new Date(Date.now()+86400000),endsAtUtc:new Date(Date.now()+90000000)}});
  const squad=await prisma.squad.create({data:{name:'Discord squad',orbatId:orbat.id,orderIndex:0}});
  const slot=await prisma.slot.create({data:{orbatId:orbat.id,squadId:squad.id,orderIndex:0,maxSignups:1}});
  const other = await prisma.orbat.create({data:{name:'Different operation'}});
  const create = (operation = orbat.id, key = 'discord-signup-1') =>
    signupCreate(req('signup','POST',{slotId:slot.id},true,key),mc(operation));
  expect((await create(other.id,'wrong-operation')).status).toBe(422);
  const created = await create();
  expect(created.status).toBe(201);
  const signup = (await created.json()).data;
  const second=await prisma.slot.create({data:{orbatId:orbat.id,squadId:squad.id,orderIndex:1,maxSignups:1}});
  const move = (signupId = signup.id) => signupMove(req('signup','PATCH',{signupId,slotId:second.id},true,'discord-move-1'),mc(orbat.id));
  const cancel = (operation = orbat.id) => signupDelete(req('signup','DELETE',{signupId:signup.id},true,'discord-cancel-1'),mc(operation));
  const foreign = await prisma.signup.create({data:{slotId:second.id,userId:admin}});
  expect((await move(foreign.id)).status).toBe(403);
  expect((await cancel(other.id)).status).toBe(403);
  await prisma.signup.delete({where:{id:foreign.id}});
  const moved = await move();
  expect(moved.status).toBe(200);
  const movedSignup = (await moved.json()).data;
  expect((await cancel()).status).toBe(200);
  await prisma.slot.deleteMany({where:{orbatId:orbat.id}});
  const replay = await create();
  expect(replay.status).toBe(201);
  expect((await replay.json()).data).toEqual(signup);
  expect((await (await move()).json()).data).toEqual(movedSignup);
  expect((await cancel()).status).toBe(200);
  expect((await cancel(other.id)).status).toBe(409);
  expect((await create(other.id)).status).toBe(409);
  expect((await create(orbat.id,'fresh-after-removal')).status).toBe(422);
  expect(await prisma.botEvent.count({where:{aggregateId:String(orbat.id),type:'orbat.signup_changed'}})).toBe(3);
  await prisma.orbat.update({where:{id:orbat.id},data:{startsAtUtc:new Date(Date.now()-90000000),endsAtUtc:new Date(Date.now()-86400000)}});
  expect((await memberAvailability(req('availability','PATCH',{status:'absent'},true),mc(orbat.id))).status).toBe(409);
});

test('automatic renders use confirmed announcement content after cancellation or failure',async()=>{
  const orbat = await prisma.orbat.create({data:{name:'Announcement receipt'}});
  const messageId = '990000000000000090';
  const token = await prisma.botToken.findUniqueOrThrow({where:{token:'discord-admin-integration'}});
  await prisma.discordAnnouncement.create({data:{orbatId:orbat.id,channelId:channel,messageId,missionText:'Confirmed',mention:role}});
  const current = async () => (await (await render(req('render','GET',undefined,true),ctx(orbat.id))).json()).data.content.missionText;
  for (const outcome of ['cancelled','failed','succeeded']) {
    const input = {requestKey:'refresh-'+outcome,action:'refresh',channelId:channel,missionText:outcome,mention:'none'};
    const queued = await announce(req('announce','POST',input),ctx(orbat.id));
    expect(queued.status).toBe(202);
    const id = (await queued.json()).data.id;
    const credentials = {claimToken:'test-refresh',generation:1};
    await prisma.discordCommand.update({where:{id},data:{...credentials,status:'running',claimedBy:token.id,leaseUntil:new Date(Date.now()+300000)}});
    expect(await prisma.discordAnnouncement.findUniqueOrThrow({where:{orbatId:orbat.id}})).toMatchObject({missionText:'Confirmed',mention:role});
    if (outcome==='cancelled') {
      await prisma.userPermission.updateMany({where:{userId:admin},data:{value:0}});
      try { expect((await renew(req('lease','POST',credentials,true),ctx(id))).status).toBe(409); }
      finally { await prisma.userPermission.updateMany({where:{userId:admin},data:{value:1}}); }
    } else {
      const success = outcome==='succeeded';
      const result = success ? {channelId:channel,messageId} : {};
      expect((await complete(req('complete','POST',{...credentials,success,result},true),ctx(id))).status).toBe(200);
    }
    expect(await current()).toBe(outcome==='succeeded' ? outcome : 'Confirmed');
  }
  expect(await prisma.discordAnnouncement.findUniqueOrThrow({where:{orbatId:orbat.id}})).toMatchObject({mention:'none'});
});
