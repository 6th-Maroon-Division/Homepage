import { beforeEach, expect, test, vi } from 'vitest';
const mocks=vi.hoisted(()=>{const model=()=>({findUnique:vi.fn(),findFirst:vi.fn(),findMany:vi.fn(),create:vi.fn(),update:vi.fn()});return {session:vi.fn(),db:{botToken:model(),user:model(),discordModerationCase:model(),discordCommand:model(),discordIntegration:model(),apiAuditLog:model(),$transaction:vi.fn()}};});
vi.mock('@/lib/prisma',()=>({prisma:mocks.db}));
vi.mock('next-auth',()=>({getServerSession:mocks.session}));
vi.mock('@/app/api/auth/[...nextauth]/route',()=>({authOptions:{}}));
import { POST as execute } from '@/app/api/discord/cases/[id]/execution/route';
import { POST as retry } from '@/app/api/discord/cases/[id]/retry/route';
import { GET as detail, PATCH as report } from '@/app/api/discord/cases/[id]/route';
import { defaultSettings } from '@/lib/discord/config';
const guild='100000000000000001',member='100000000000000002',role='100000000000000003';
const mc=()=>({id:1,action:'timeout',status:'pending',guildId:guild,memberId:member,executionVersion:1,releaseRequestedAt:null,releasedAt:null,execution:null,occurredAt:new Date(),configSnapshot:{timeoutHours:24},cleanup:{failed:1}});
const ctx={params:Promise.resolve({id:'1'})};
const req=(body:unknown,bot=true)=>new Request('http://localhost/api/discord/cases/1/execution',{method:'POST',headers:bot?{authorization:'Bearer test-token'}:{},body:JSON.stringify(body)});
const reserve={action:'reserve',requestKey:'case-one:1',version:1,configRevision:1,roleIds:[role]};
const reservation={token:'execution-token',ownerId:9,requestKey:reserve.requestKey,version:1,phase:'reserved'};
beforeEach(()=>{
 vi.resetAllMocks();mocks.session.mockResolvedValue({user:{id:4}});mocks.db.user.findUnique.mockResolvedValue({userPermissions:[{permission:{key:'system:super_admin'},value:1}]});mocks.db.botToken.findFirst.mockResolvedValue({id:9});mocks.db.discordModerationCase.findUnique.mockResolvedValue(mc());mocks.db.discordModerationCase.update.mockImplementation(async({data})=>({...mc(),...data}));mocks.db.discordIntegration.findUnique.mockResolvedValue({revision:1,settings:{settings:{...defaultSettings(),guildId:guild,honeypotEnabled:true,membershipRoleIds:[role]}}});mocks.db.discordCommand.create.mockImplementation(async({data})=>({id:2,status:'pending',generation:1,createdAt:new Date(),updatedAt:new Date(),...data}));mocks.db.$transaction.mockImplementation(async cb=>cb(mocks.db));
});
test('execution credentials are bot-only and fresh policy gates a first reservation',async()=>{
 expect((await execute(req(reserve,false),ctx)).status).toBe(403);
 const response=await execute(req(reserve),ctx);expect(response.status).toBe(200);expect((await response.json()).data).toMatchObject({token:expect.any(String),replay:false,settled:false});
 expect(mocks.db.$transaction).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:'Serializable',timeout:30000});
});
test.each([{releaseRequestedAt:new Date()},{releasedAt:new Date()},{executionVersion:2},{execution:{...reservation,requestKey:'another-key'}},{status:'failed'}])('new execution fails closed for %j',async override=>{
 mocks.db.discordModerationCase.findUnique.mockResolvedValue({...mc(),...override});expect((await execute(req(reserve),ctx)).status).toBe(409);expect(mocks.db.discordModerationCase.update).not.toHaveBeenCalled();
});
test('reservation recovery is replay-only even after release was requested',async()=>{
 mocks.db.discordModerationCase.findUnique.mockResolvedValue({...mc(),releaseRequestedAt:new Date(),executionVersion:2,execution:reservation});
 expect((await (await execute(req(reserve),ctx)).json()).data).toEqual({token:reservation.token,version:1,replay:true,settled:false});expect(mocks.db.discordModerationCase.update).not.toHaveBeenCalled();
 mocks.db.discordModerationCase.findUnique.mockResolvedValue({...mc(),execution:{...reservation,ownerId:99}});expect((await execute(req(reserve),ctx)).status).toBe(409);
});
test('changed exemptions or role classification refuse dispatch',async()=>{
 expect((await execute(req({...reserve,roleIds:[]}),ctx)).status).toBe(409);
 mocks.db.discordIntegration.findUnique.mockResolvedValue({revision:1,settings:{settings:{...defaultSettings(),guildId:guild,honeypotEnabled:true,membershipRoleIds:[role],exemptUserIds:[member]}}});expect((await execute(req(reserve),ctx)).status).toBe(409);
});
test('public case detail hides execution credentials while exposing unresolved state',async()=>{
 mocks.db.discordModerationCase.findUnique.mockResolvedValue({...mc(),execution:reservation});const response=await detail(new Request('http://localhost/api/discord/cases/1',{headers:{authorization:'Bearer test-token'}}),ctx);const data=(await response.json()).data;expect(data.executionPending).toBe(true);expect(data).not.toHaveProperty('execution');expect(JSON.stringify(data)).not.toContain(reservation.token);
});
test('applied reports need the matching reservation and definite settlement cannot overwrite applied outcome',async()=>{
 mocks.db.discordModerationCase.findUnique.mockResolvedValue({...mc(),execution:reservation});
 expect((await report(req({status:'applied'}),ctx)).status).toBe(409);
 mocks.db.discordModerationCase.findUnique.mockResolvedValue({...mc(),execution:{...reservation,phase:'settled',outcome:'applied'}});expect((await execute(req({action:'settle',token:reservation.token}),ctx)).status).toBe(409);
});
test('release preparation refuses unresolved execution and invalid claims',async()=>{
 const command={id:2,kind:'timeout.release',payload:{caseId:1},status:'running',claimedBy:9,claimToken:'claim',generation:1,leaseUntil:new Date(Date.now()+60000)};mocks.db.discordCommand.findUnique.mockResolvedValue(command);
 const input={action:'release',commandId:2,claimToken:'claim',generation:1};mocks.db.discordModerationCase.findUnique.mockResolvedValue({...mc(),releaseRequestedAt:new Date(),execution:reservation});expect((await execute(req(input),ctx)).status).toBe(409);
 mocks.db.discordModerationCase.findUnique.mockResolvedValue({...mc(),releaseRequestedAt:new Date(),execution:{...reservation,phase:'settled',outcome:'applied'}});expect((await execute(req(input),ctx)).status).toBe(200);expect((await execute(req({...input,claimToken:'wrong'}),ctx)).status).toBe(409);
});
test('reviewed retries require both grants and never reset a failed case into autonomous work',async()=>{
 expect((await retry(req({requestKey:'bot-review',action:'punishment',version:1}),ctx)).status).toBe(403);
 mocks.db.discordModerationCase.findUnique.mockResolvedValue({...mc(),status:'failed'});
 mocks.db.user.findUnique.mockResolvedValue({userPermissions:[{permission:{key:'discord:retry'},value:1}]});expect((await retry(req({requestKey:'retry-one',action:'punishment',version:1},false),ctx)).status).toBe(403);
 mocks.db.user.findUnique.mockResolvedValue({userPermissions:[{permission:{key:'system:super_admin'},value:1}]});expect((await retry(req({requestKey:'retry-one',action:'punishment',version:1},false),ctx)).status).toBe(202);expect(mocks.db.discordModerationCase.update).toHaveBeenCalledWith({where:{id:1},data:{executionVersion:2}});expect(mocks.db.discordCommand.create).toHaveBeenCalledWith({data:expect.objectContaining({kind:'moderation.retry',payload:expect.objectContaining({executionVersion:2,reviewedVersion:1})})});
});
test('cleanup review can follow release without changing the punishment window or status',async()=>{
 mocks.db.discordModerationCase.findUnique.mockResolvedValue({...mc(),status:'released',releasedAt:new Date(),releaseRequestedAt:new Date()});expect((await retry(req({requestKey:'cleanup-one',action:'cleanup',version:1},false),ctx)).status).toBe(202);expect(mocks.db.discordModerationCase.update).not.toHaveBeenCalled();
});

test('rejects malformed, missing and stale execution requests before dispatch', async () => {
  for (const body of [{action:'other'}, {action:'release'}, {...reserve, version:0}, {...reserve, commandId:0}]) {
    expect((await execute(req(body),ctx)).status).toBe(422);
  }
  expect((await execute(req({...reserve,commandId:2}),ctx)).status).toBe(409);
  mocks.db.discordModerationCase.findUnique.mockResolvedValue(null);
  expect((await execute(req(reserve),ctx)).status).toBe(404);
  expect(mocks.db.discordModerationCase.update).not.toHaveBeenCalled();
});

test('only the reservation owner may report failure or settle a definite rejection', async () => {
  mocks.db.discordModerationCase.findUnique.mockResolvedValue({...mc(), execution:reservation});
  expect((await report(req({status:'failed',executionToken:'wrong'}),ctx)).status).toBe(409);
  const settle = (token: string) => execute(req({action:'settle',token}),ctx);
  expect((await settle('wrong')).status).toBe(409);
  expect(mocks.db.discordModerationCase.update).not.toHaveBeenCalled();
  expect((await settle(reservation.token)).status).toBe(200);
  const {execution} = mocks.db.discordModerationCase.update.mock.lastCall![0].data;
  expect(execution).toMatchObject({phase:'settled',outcome:'not_applied'});
  mocks.db.discordModerationCase.findUnique.mockResolvedValue({...mc(),execution});
  expect((await settle(reservation.token)).status).toBe(200);
});

const review = (action = 'punishment', version = 1) =>
  retry(req({requestKey:'review-key',action,version},false),ctx);
test('rejects invalid reviews and missing cases',async () => {
  expect((await review('other')).status).toBe(422);
  expect((await review('cleanup',0)).status).toBe(422);
  mocks.db.discordModerationCase.findUnique.mockResolvedValue(null);
  expect((await review()).status).toBe(404);
});
test('review replay is bound to the same action, case and version', async () => {
  const prior = {id:2,kind:'moderation.retry',payload:{caseId:1,reviewedVersion:1},requestedBy:4,createdAt:new Date(),updatedAt:new Date()};
  mocks.db.discordCommand.findUnique.mockResolvedValue(prior);
  expect((await review()).status).toBe(202);
  expect((await review('cleanup')).status).toBe(409);
  expect((await review('punishment',2)).status).toBe(409);
  mocks.db.discordCommand.findUnique.mockResolvedValue({...prior,payload:{...prior.payload,caseId:2}});
  expect((await review()).status).toBe(409);
  expect(mocks.db.discordCommand.create).not.toHaveBeenCalled();
});
test('reviews require a failed action, current policy and no competing retry', async () => {
  expect((await review()).status).toBe(409);
  mocks.db.discordModerationCase.findUnique.mockResolvedValue({...mc(),cleanup:{failed:0}});
  expect((await review('cleanup')).status).toBe(409);
  mocks.db.discordModerationCase.findUnique.mockResolvedValue({...mc(),status:'failed'});
  mocks.db.discordCommand.findFirst.mockResolvedValueOnce({id:3});
  expect((await review()).status).toBe(409);
  mocks.db.discordIntegration.findUnique.mockResolvedValue(null);
  expect((await review()).status).toBe(409);
  expect(mocks.db.discordCommand.create).not.toHaveBeenCalled();
});
