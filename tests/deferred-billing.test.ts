import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { HEART_COST } from "../lib/account/policy.ts";
import { snapshotSchema } from "../lib/platform/snapshot.ts";
const A="11111111-1111-4111-8111-111111111111",B="22222222-2222-4222-8222-222222222222";
const migration=()=>readFile(new URL("../supabase/migrations/202611180001_deferred_billing_and_character_delete.sql",import.meta.url),"utf8");
async function setup(upgrade=true) {
 const db=new PGlite();
 await db.exec(`create role anon;create role authenticated;create role service_role;create schema auth;create schema storage;create table auth.users(id uuid primary key,raw_user_meta_data jsonb default '{}');create function auth.uid() returns uuid language sql as $$select '${A}'::uuid$$;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);`);
 await db.exec(await readFile(new URL("../supabase/migrations/202611170001_accounts.sql",import.meta.url),"utf8"));
 await db.query("insert into auth.users(id) values($1),($2)",[A,B]);
 await db.query("select grant_purchase($1,'a','hearts_100','a'),grant_purchase($2,'b','hearts_100','b')",[A,B]);
 if(upgrade)await db.exec(await migration());
 return db;
}
const wallet=async(db:PGlite,id=A)=>(await db.query<{transferable:number;bonus:number;free_chats:number}>("select transferable,bonus,free_chats from wallets where user_id=$1",[id])).rows[0];
const reserve=(db:PGlite,id:string,kind="character")=>db.query("select reserve_generation_v2($1,$2,$3,'same-input')",[A,id,kind]);
const success=(db:PGlite,id:string)=>db.query("select finish_generation($1,$2,'{\"headers\":{}}'::jsonb,$3,true)",[A,id,`${A}/${id}.jpg`]);

test("purchased characters are saved atomically and earlier purchases are registered without replacing imports", async () => {
 const db = await setup();
 try {
  await db.exec(await readFile(new URL("../supabase/migrations/202611260001_remove_store_buyer_fees.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/202611260003_heart_settlements.sql", import.meta.url), "utf8"));
  await db.query("update wallets set transferable=250 where user_id=$1", [A]);
  const profile = { name: "희진", age: 25, personality: "차분함", concept: "서점의 친구" };
  const makeListing = async (kind = "character") => {
   const id = randomUUID();
   await db.query("insert into store_listings(id,seller_id,kind,title,description,content,storage_path) values($1,$2,$3,'희진','',$4,$5)",
    [id, B, kind, JSON.stringify({ profile, renderStyle: "storybook-gouache", description: "조용한 서점" }), `${B}/${id}.jpg`]);
   return id;
  };
  const buy = (listing: string, id = randomUUID()) => db.query("select buy_store_listing($1,$2,$3)", [A,id,listing]);
  const legacyImported = await makeListing(), legacy = await makeListing();
  const oldDocument = randomUUID();
  await buy(legacyImported);
  await buy(legacy);
  await db.query("insert into documents(id,user_id,title,kind,payload,deleted_at) values($1,$2,'기존 캐릭터','studio',$3,now())",
   [oldDocument, A, JSON.stringify({ art: { listingId: legacyImported }, chat: { archive: ["기존 대화"] } })]);
  await db.exec(await readFile(new URL("../supabase/migrations/202611290003_purchased_characters_and_heart_history.sql", import.meta.url), "utf8"));
  const fresh = await makeListing(), chapter = await makeListing("chapter"), orderId = randomUUID();
  await buy(fresh, orderId);
  await buy(fresh);
  await buy(chapter);
  const docs = (await db.query<{ id:string; payload:unknown; deleted_at:Date|null }>("select id,payload,deleted_at from documents where user_id=$1", [A])).rows;
  assert.equal(docs.length, 3);
  assert.ok(docs.find(doc => doc.id === oldDocument)?.deleted_at);
  const registered = docs.filter(doc => !doc.deleted_at).map(doc => snapshotSchema.parse(doc.payload));
  assert.deepEqual(new Set(registered.map(doc => doc.art.listingId)), new Set([legacy, fresh]));
  const purchased = registered.find(doc => doc.id === orderId)!;
  assert.equal(purchased.art.renderStyle, "storybook-gouache");
  assert.equal(purchased.art.jobId, undefined);
  assert.deepEqual(purchased.chat.committed, []);
  assert.equal((await db.query<{ count: number }>("select count(*)::int as count from heart_ledger where user_id=$1 and reason='store_purchase'", [A])).rows[0]?.count, 4);
  const collision = await makeListing();
  const balance = await wallet(db);
  await assert.rejects(buy(collision, oldDocument), /duplicate key/);
  assert.equal((await db.query("select id from store_orders where listing_id=$1", [collision])).rows.length, 0);
  assert.deepEqual(await wallet(db), balance);
 } finally { await db.close(); }
});

test("each five paid character policy rejections consume one held charge without exposing the count", async () => {
 const db = await setup();
 try {
  await db.exec(await readFile(new URL("../supabase/migrations/202611290001_character_policy_penalties.sql", import.meta.url), "utf8"));
  await db.query("update wallets set bonus=80,transferable=120 where user_id=$1", [A]);
  const reject = (id: string, owner = A) => db.query("select finish_character_policy_rejection($1,$2,'{}'::jsonb)", [owner,id]);
  const id = randomUUID();
  await reserve(db,id);
  await db.query("select finish_generation($1,$2,null,null,false)",[A,id]);
  await reject(id);
  const other = randomUUID();
  await reserve(db,other,"outfit");
  await assert.rejects(reject(other), /invalid_job/);
  await db.query("select finish_generation($1,$2,null,null,false)",[A,other]);

  for(let strike = 1; strike <= 10; strike++){
   const job = randomUUID();
   await reserve(db,job);
   await reject(job);
   await reject(job);
   if(strike === 4 || strike === 5 || strike === 10){
    const expected = strike === 4 ? [80,120] : strike === 5 ? [30,120] : [0,100];
    const balance = await wallet(db);
    assert.deepEqual([balance.bonus,balance.transferable], expected);
   }
  }
  assert.deepEqual((await db.query("select bonus,transferable from heart_ledger where reason='character_policy_penalty' order by id")).rows,
   [{bonus:-50,transferable:0},{bonus:-30,transferable:-20}]);
  assert.equal((await wallet(db,B)).transferable,100);
  await db.exec("set role authenticated");
  await assert.rejects(db.query("select strike_count from character_policy_strikes"), /permission denied/);
  await assert.rejects(reject(id), /permission denied/);
 } finally { await db.close(); }
});

test("image types share persisted strikes and recover any unpaid balance without spending other job holds", async () => {
 const db = await setup();
 try {
  for (const file of ["202611290001_character_policy_penalties.sql","202611290002_image_policy_penalties.sql"]) {
   await db.exec(await readFile(new URL(`../supabase/migrations/${file}`,import.meta.url),"utf8"));
   if (file.startsWith("202611290001")) {
    const legacy = randomUUID();
    await reserve(db,legacy);
    await db.query("select finish_character_policy_rejection($1,$2,'{}'::jsonb)",[A,legacy]);
   }
  }
  const reject = async (kind:string) => {
   const id = randomUUID();
   await reserve(db,id,kind);
   await db.query("select finish_image_policy_rejection($1,$2,'{}'::jsonb)",[A,id]);
   await db.query("select finish_image_policy_rejection($1,$2,'{}'::jsonb)",[A,id]);
  };
  await db.query("update wallets set bonus=10,transferable=41 where user_id=$1",[A]);
  await reject("character");
  await reject("illustration");
  await reject("outfit");
  assert.deepEqual(await wallet(db),{bonus:10,transferable:41,free_chats:5});
  await db.query("update wallets set free_chats=0 where user_id=$1",[A]);
  const other = randomUUID();
  await reserve(db,other,"chat");
  await reject("outfit");
  assert.deepEqual(await wallet(db),{bonus:2,transferable:0,free_chats:0});
  await db.query("select finish_generation($1,$2,null,null,false)",[A,other]);
  await db.query("update wallets set transferable=transferable+3 where user_id=$1",[A]);
  assert.deepEqual(await wallet(db),{bonus:1,transferable:3,free_chats:0});
  assert.equal((await db.query<{charged:number}>("select sum(-(bonus+transferable))::int as charged from heart_ledger where reason='image_policy_penalty'")).rows[0].charged,50);
  assert.equal((await wallet(db,B)).transferable,100);
  await db.exec("set role authenticated");
  await assert.rejects(db.query("select strike_count,pending_hearts from image_policy_strikes"),/permission denied/);
 } finally { await db.close(); }
});

test("mixed hearts pay for stories and store purchases while only transferable hearts can be settled", async () => {
 const db = await setup();
 try {
  for (const file of ["202611260001_remove_store_buyer_fees.sql", "202611260003_heart_settlements.sql", "202611260004_settlement_cancellation_and_notices.sql"]) {
   await db.exec(await readFile(new URL(`../supabase/migrations/${file}`, import.meta.url), "utf8"));
  }
  const existing = randomUUID();
  await db.query("select reserve_story_generation($1,$2,'existing')", [A,existing]);
  await db.exec(await readFile(new URL("../supabase/migrations/202611270002_story_generation_twenty_hearts.sql", import.meta.url), "utf8"));
  await db.query("select reserve_story_generation($1,$2,'existing')", [A,existing]);
  assert.deepEqual((await db.query("select held_bonus,held_transferable from generation_jobs where id=$1", [existing])).rows[0],
   { held_bonus:0, held_transferable:10 });
  await db.query("select finish_generation($1,$2,null,null,false)", [A,existing]);
  await db.query("update wallets set transferable=14,bonus=5 where user_id=$1", [A]);
  await assert.rejects(db.query("select reserve_story_generation($1,$2,'below-cost')", [A,randomUUID()]), /insufficient_hearts/);
  await db.query("update wallets set transferable=15,bonus=5 where user_id=$1", [A]);
  const job = randomUUID();
  await db.query("select reserve_story_generation($1,$2,'mixed')", [A,job]);
  const holds = (await db.query("select held_bonus,held_transferable from generation_jobs where id=$1", [job])).rows[0];
  assert.deepEqual(holds, { held_bonus:5, held_transferable:HEART_COST.story - 5 });
  await db.query("select finish_generation($1,$2,$3::jsonb,null,true)", [A,job,JSON.stringify({events:[{type:"chapter",text:"완성된 소설",state:{chapter:1}},{type:"done"}]})]);
  assert.deepEqual(await wallet(db), {transferable:0,bonus:0,free_chats:5});

  await db.query("update wallets set transferable=5,bonus=20 where user_id=$1", [A]);
  const blueJob = randomUUID();
  await db.query("select reserve_story_generation($1,$2,'blue-first')", [A,blueJob]);
  assert.deepEqual((await db.query("select held_bonus,held_transferable from generation_jobs where id=$1", [blueJob])).rows[0],
   {held_bonus:HEART_COST.story,held_transferable:0});
  await db.query("select finish_generation($1,$2,null,null,false)", [A,blueJob]);

  await db.query("update wallets set transferable=5,bonus=5 where user_id=$1", [A]);
  const listing = (await db.query<{id:string}>("insert into store_listings(seller_id,kind,title,description,content) values($1,'chapter','story','','{}') returning id", [B])).rows[0].id;
  await db.query("select buy_listing($1,$2,$3)", [A,randomUUID(),listing]);
  assert.deepEqual(await wallet(db,B), {transferable:105,bonus:3,free_chats:5});

  const requestId = randomUUID();
  const settle = (consent = true, amount = 500, id = requestId) => db.query("select request_heart_settlement($1,$2,'2099-01-10',$3,'테스트 은행','0123456789','테스트',$4)", [A,id,amount,consent]);
  await db.query("update wallets set bonus=1000 where user_id=$1", [A]);
  await assert.rejects(settle(), /insufficient_settlement_hearts/);
  await db.query("update wallets set transferable=500,bonus=5 where user_id=$1", [A]);
  const hold = randomUUID();
  await reserve(db,hold);
  await assert.rejects(settle(), /hearts_in_use/);
  await db.query("select finish_generation($1,$2,null,null,false)", [A,hold]);
  await assert.rejects(settle(false), /settlement_consent_required/);
  await assert.rejects(settle(true,501), /invalid_settlement_amount/);
  await db.exec("alter role service_role bypassrls; set role service_role");
  await settle(); await settle();
  const rows = (await db.query("select hearts,amount_won::int,account_number from heart_settlements")).rows;
  assert.deepEqual(rows, [{hearts:500,amount_won:1000,account_number:"0123456789"}]);
  await db.exec("reset role");
  assert.deepEqual(await wallet(db), {transferable:0,bonus:5,free_chats:5});
  assert.deepEqual((await db.query("select transferable,bonus from heart_ledger where reason='settlement_request'")).rows, [{transferable:-500,bonus:0}]);
  const cancel = (owner = A) => db.query("select cancel_heart_settlement($1,$2)", [owner,requestId]);
  await assert.rejects(cancel(B), /settlement_not_found/);
  await db.query("update heart_settlements set payout_on='2000-01-10' where id=$1", [requestId]);
  await assert.rejects(cancel(), /settlement_cancel_closed/);
  await db.query("update heart_settlements set payout_on='2099-01-10' where id=$1", [requestId]);
  await cancel(); await cancel();
  assert.deepEqual(await wallet(db), {transferable:500,bonus:5,free_chats:5});
  assert.equal((await db.query("select id from heart_settlements where cancelled_at is not null")).rows.length, 1);
  assert.deepEqual((await db.query("select transferable,bonus from heart_ledger where reason='settlement_cancelled'")).rows, [{transferable:500,bonus:0}]);

  const paidId = randomUUID();
  await settle(true, 500, paidId);
  await db.exec(await readFile(new URL("../supabase/migrations/202611270001_settlement_completion.sql", import.meta.url), "utf8"));
  const complete = (id: string, operator = B) => db.query<{ completed_at: Date }>("select complete_heart_settlement($1,$2) as completed_at", [id,operator]);
  await db.exec("set role service_role");
  await assert.rejects(complete(requestId), /settlement_already_cancelled/);
  const paid = (await complete(paidId)).rows[0].completed_at;
  assert.ok(paid instanceof Date);
  assert.deepEqual((await complete(paidId, A)).rows[0].completed_at, paid);
  assert.deepEqual((await db.query("select completed_at,completed_by,cancelled_at from heart_settlements where id=$1", [paidId])).rows,
   [{completed_at:paid,completed_by:B,cancelled_at:null}]);
  await assert.rejects(db.query("select cancel_heart_settlement($1,$2)", [A,paidId]), /settlement_already_completed/);
  await db.exec("reset role");
  assert.deepEqual(await wallet(db), {transferable:0,bonus:5,free_chats:5});
  assert.equal((await db.query("select reference from heart_ledger where reason='settlement_cancelled'")).rows.length, 1);
  await db.exec("set role service_role");
  await db.query("insert into notices(title,body) values('공지','내용')");
  assert.equal((await db.query("select id from notices")).rows.length, 1);
  await db.exec("set role authenticated");
  await assert.rejects(db.query("select * from heart_settlements"), /permission denied/);
  await assert.rejects(settle(), /permission denied/);
  await assert.rejects(cancel(), /permission denied/);
  await assert.rejects(complete(paidId), /permission denied/);
  await assert.rejects(db.query("insert into notices(title,body) values('공지','내용')"), /permission denied/);
 } finally { await db.close(); }
});

test("a story checkpoint retains its payload across workers and is private and exclusively leased", async () => {
 const db = await setup();
 try {
  await db.exec(await readFile(new URL("../supabase/migrations/202611230002_story_draft_checkpoints.sql", import.meta.url), "utf8"));
  const fingerprint = "a".repeat(64), first = randomUUID(), next = randomUUID();
  const claim = async (user: string, lease: string) => (await db.query<{ draft: unknown }>(
   "select claim_story_draft($1,$2,$3) as draft", [user, fingerprint, lease])).rows[0].draft;
  await db.exec("alter role service_role bypassrls");
  await db.exec("set role service_role");
  assert.deepEqual(await claim(A, first), {});
  assert.equal(await claim(A, next), null);
  const saved = { scenes: [{ prose: "완료된 장면" }, null, null], calls: { scene_write: 1 } };
  await db.query("update story_draft_checkpoints set payload=$1,lease=null,lease_until=null where user_id=$2 and lease=$3",
    [JSON.stringify(saved), A, first]);
  assert.deepEqual(await claim(A, next), saved);
  assert.deepEqual(await claim(B, next), {});
  await db.exec("set role authenticated");
  await assert.rejects(db.query("select payload from story_draft_checkpoints"), /permission denied/);
  await assert.rejects(claim(A, first), /permission denied/);
 } finally { await db.close(); }
});

test("image checkpoints are private and reset on a changed input or new attempt", async () => {
 const db = await setup();
 try {
  await db.exec(await readFile(new URL("../supabase/migrations/202611250001_image_generation_checkpoints.sql", import.meta.url), "utf8"));
  await db.exec("alter role service_role bypassrls; set role service_role");
  const scope = "character:default", attempt = randomUUID();
  const claim = async (user: string, fingerprint: string, id = attempt) => (await db.query<{saved: unknown}>(
    "select claim_image_checkpoint($1,$2,$3,$4,$5) as saved",[user,scope,fingerprint.repeat(64),id,randomUUID()])).rows[0].saved;
  const saved = {approved:true,brief:{title:"완료한 설명"}};
  const release = () => db.query("update image_generation_checkpoints set payload=$1, lease=null, lease_until=null where user_id=$2 and scope=$3", [saved,A,scope]);
  assert.deepEqual(await claim(A,"a"),{});
  assert.equal(await claim(A,"b"),null);
  await release(); assert.deepEqual(await claim(A,"a"),saved);
  assert.deepEqual(await claim(B,"a"),{});
  await release(); assert.deepEqual(await claim(A,"b"),{});
  await release(); assert.deepEqual(await claim(A,"a"),{});
  await release(); assert.deepEqual(await claim(A,"a",randomUUID()),{});
  await db.exec("set role authenticated");
  await assert.rejects(db.query("select payload from image_generation_checkpoints"), /permission denied/);
 } finally { await db.close(); }
});

test("reservations leave balances unchanged; successful persisted output debits once and failures never debit",async()=>{
 const db=await setup();try{
  const first=randomUUID(),second=randomUUID();const before=await wallet(db);
  await reserve(db,first);await reserve(db,second);assert.deepEqual(await wallet(db),before);
  await assert.rejects(reserve(db,randomUUID()),/hearts_in_use/);
  await assert.rejects(db.query("select finish_generation($1,$2,'{\"processing\":true}'::jsonb,null,true)",[A,first]),/invalid_result/);
  assert.deepEqual(await wallet(db),before);
  assert.equal((await db.query("select * from heart_ledger where reference like 'generation:%'")).rows.length,0);
  await success(db,first);assert.equal((await wallet(db)).transferable,50);
  await success(db,first);assert.equal((await wallet(db)).transferable,50);
  await db.query("select finish_generation($1,$2,null,null,false)",[A,second]);
  await db.query("select finish_generation($1,$2,null,null,false)",[A,first]);assert.equal((await wallet(db)).transferable,50);
  assert.equal((await db.query("select * from heart_ledger where reference like 'generation:%'")).rows.length,1);
  assert.equal((await db.query("select * from heart_ledger where reference like 'refund:%'")).rows.length,0);
 }finally{await db.close();}
});
test("free conversation quota is held without decrement and expired jobs release capacity without credits",async()=>{
 const db=await setup();try{
  const ids=Array.from({length:6},()=>randomUUID());for(const id of ids)await reserve(db,id,"chat");
  assert.equal((await wallet(db)).free_chats,5);assert.equal((await wallet(db)).transferable,100);
  const holds=(await db.query<{f:number;t:number}>("select sum(held_free)::int f,sum(held_transferable)::int t from generation_jobs")).rows[0];assert.deepEqual(holds,{f:5,t:2});
  await assert.rejects(db.query("select finish_generation($1,$2,'{\"events\":[{\"type\":\"done\"}]}'::jsonb,null,true)",[A,ids[0]]),/invalid_result/);
  await db.query("select finish_generation($1,$2,$3::jsonb,null,true)",[A,ids[0],JSON.stringify({events:[{type:"delta",text:"반가워"},{type:"done"}]})]);
  assert.equal((await wallet(db)).free_chats,4);
  await db.query("update generation_jobs set created_at=now()-interval '16 minutes' where status='reserved'");await db.query("select expire_generations($1)",[A]);
  assert.deepEqual(await wallet(db),{transferable:100,bonus:0,free_chats:4});
  assert.equal((await db.query("select * from generation_jobs where status='reserved'")).rows.length,0);
 }finally{await db.close();}
});
test("store purchases cannot consume generation holds and commit the entitlement with the debit",async()=>{
 const db=await setup();try{
  await db.exec(await readFile(new URL("../supabase/migrations/202611260001_remove_store_buyer_fees.sql",import.meta.url),"utf8"));
  const ids=[randomUUID(),randomUUID()];for(const id of ids)await reserve(db,id);
  const listing=(await db.query<{id:string}>("insert into store_listings(seller_id,kind,title,description,content) values($1,'character','책방 친구','','{}') returning id",[B])).rows[0].id;
  const novel=(await db.query<{id:string}>("insert into store_listings(seller_id,kind,title,description,content) values($1,'chapter','책방 이야기','','{}') returning id",[B])).rows[0].id;
  await assert.rejects(db.query("select buy_store_listing($1,$2,$3)",[A,randomUUID(),listing]),/hearts_in_use/);
  assert.equal((await db.query("select * from store_orders")).rows.length,0);
  await db.query("select finish_generation($1,$2,null,null,false)",[A,ids[0]]);
  const characterOrder=randomUUID(), chapterOrder=randomUUID();
  await db.query("select buy_store_listing($1,$2,$3)",[A,characterOrder,listing]);
  await db.query("select buy_listing($1,$2,$3)",[A,chapterOrder,novel]);
  await db.query("select buy_store_listing($1,$2,$3)",[A,randomUUID(),novel]);
  assert.equal((await wallet(db)).transferable,60);
  assert.equal((await wallet(db,B)).transferable,133);
  await success(db,ids[1]);assert.equal((await wallet(db)).transferable,10);
  assert.deepEqual((await db.query("select base_price,buyer_fee,seller_fee from store_orders order by base_price desc")).rows,[
   {base_price:30,buyer_fee:0,seller_fee:5},{base_price:10,buyer_fee:0,seller_fee:2},
  ]);
  assert.deepEqual((await db.query("select transferable from heart_ledger where reference=any($1) order by transferable",
   [[`buy:${characterOrder}`,`buy:${chapterOrder}`,`sell:${characterOrder}`,`sell:${chapterOrder}`]])).rows,
   [-30,-10,8,25].map(transferable=>({transferable})));
  assert.equal((await db.query<{allowed:boolean}>("select has_function_privilege('authenticated','public.buy_store_listing(uuid,uuid,uuid)','execute') as allowed")).rows[0].allowed,false);
 }finally{await db.close();}
});
test("in-flight legacy prepaid jobs refund exactly once after migration and old reserve calls adopt version two",async()=>{
 const db=await setup(false);try{
  const id=randomUUID();await db.query("select reserve_generation($1,$2,'character','old')",[A,id]);assert.equal((await wallet(db)).transferable,50);
  await db.exec(await migration());await db.query("select finish_generation($1,$2,null,null,false)",[A,id]);await db.query("select finish_generation($1,$2,null,null,false)",[A,id]);assert.equal((await wallet(db)).transferable,100);
  const next=randomUUID();await db.query("select reserve_generation($1,$2,'character','new')",[A,next]);assert.equal((await wallet(db)).transferable,100);
  await success(db,next);assert.equal((await wallet(db)).transferable,50);
  assert.equal((await db.query("select * from heart_ledger where reference like 'refund:%'")).rows.length,1);
 }finally{await db.close();}
});
test("deleting a character hides only its owner's graph, stops sales and preserves buyers and ledger",async()=>{
 const db=await setup();try{
  const char=randomUUID(),novel=randomUUID(),other=randomUUID(),job=randomUUID();
  const payload={id:char,art:{jobId:job},story:{documentId:novel}};
  for(const [id,owner,kind,data]of[[char,A,"studio",payload],[novel,A,"chapter",payload],[other,B,"studio",{id:other}]] as const)await db.query("insert into documents(id,user_id,title,kind,payload) values($1,$2,'work',$3,$4::jsonb)",[id,owner,kind,JSON.stringify(data)]);
  const listing=(await db.query<{id:string}>("insert into store_listings(seller_id,kind,title,description,content) values($1,'character','친구','',$2::jsonb) returning id",[A,JSON.stringify({imageJobId:job,profile:{name:"친구"}})])).rows[0].id;
  const book=(await db.query<{id:string}>("insert into store_listings(seller_id,kind,title,description,content) values($1,'chapter','완결 소설','',$2::jsonb) returning id",[A,JSON.stringify({novel:{id:novel,title:"완결 소설",chapters:5},text:"공개된 원고"})])).rows[0].id;
  await db.query("select buy_listing($1,$2,$3)",[B,randomUUID(),listing]);await db.query("select buy_listing($1,$2,$3)",[B,randomUUID(),book]);const paid=await wallet(db,B);
  await assert.rejects(db.query("select delete_character($1,$2)",[B,char]),/invalid_document/);
  await db.query("select delete_character($1,$2)",[A,char]);await db.query("select delete_character($1,$2)",[A,char]);
  assert.equal((await db.query("select * from documents where user_id=$1 and deleted_at is null",[A])).rows.length,0);
  assert.equal((await db.query("select * from documents where id=$1 and deleted_at is null",[other])).rows.length,1);
  assert.equal((await db.query<{active:boolean}>("select active from store_listings where id=$1",[listing])).rows[0].active,false);
  assert.equal((await db.query<{active:boolean;content:{text:string}}>("select active,content from store_listings where id=$1",[book])).rows[0].active,false);
  assert.equal((await db.query<{content:{text:string}}>("select content from store_listings where id=$1",[book])).rows[0].content.text,"공개된 원고");
  assert.equal((await db.query("select * from store_orders where buyer_id=$1",[B])).rows.length,2);assert.deepEqual(await wallet(db,B),paid);
  for(const fn of ['reserve_generation_v2(uuid,uuid,text,text)','delete_character(uuid,uuid)'])assert.equal((await db.query<{ok:boolean}>("select has_function_privilege('authenticated',$1,'execute') ok",['public.'+fn])).rows[0].ok,false);
 }finally{await db.close();}
});
