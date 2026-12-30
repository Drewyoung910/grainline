import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { assertDisposablePostgresTarget } from "../postgres/adapter.mjs";

export async function provePrivateMessageAttachments({ connectionString, database }) {
  const version = (await database.query("SELECT current_user,current_database(),current_setting('server_version') AS version")).rows[0];
  assert.equal(version.current_user, "ci");
  assert.equal(version.current_database, "grainline_ci");
  assertDisposablePostgresTarget(connectionString, version.version, { expectedMajor: version.version.split(".")[0] });
  const runtimeUrl = new URL(connectionString);
  const runtimeProofPassword = randomUUID();
  runtimeUrl.username = "grainline_app_runtime";
  runtimeUrl.password = runtimeProofPassword;
  await database.query(`ALTER ROLE grainline_app_runtime PASSWORD '${runtimeProofPassword}'`);
  const prefix = `private_${randomUUID().replaceAll("-", "")}`;
  const actor = `${prefix}_a`, recipient = `${prefix}_b`, outsider = `${prefix}_x`, staff = `${prefix}_staff`;
  const conversation = `${prefix}_conversation`, otherConversation = `${prefix}_other`;
  const checks = [];
  const checked = async (label, run) => { await run(); checks.push(label); };
  await database.query(`INSERT INTO public."User" (id,"clerkId",email,name,role,banned,"createdAt","updatedAt")
    VALUES ($1,$1||'_clerk',$1||'@example.test','Artificial sender','USER',false,now(),now()),
      ($2,$2||'_clerk',$2||'@example.test','Artificial recipient','USER',false,now(),now()),
      ($3,$3||'_clerk',$3||'@example.test','Artificial outsider','USER',false,now(),now()),
      ($4,$4||'_clerk',$4||'@example.test','Artificial staff','EMPLOYEE',false,now(),now())`, [actor,recipient,outsider,staff]);
  await database.query(`INSERT INTO public."Conversation" (id,"userAId","userBId","createdAt","updatedAt")
    VALUES ($1,LEAST($2,$3),GREATEST($2,$3),now(),now()),($4,LEAST($2,$5),GREATEST($2,$5),now(),now())`,
  [conversation,actor,recipient,otherConversation,outsider]);

  async function openRuntime(who, applicationName) {
    const client = new pg.Client({ connectionString: runtimeUrl.toString(), application_name: applicationName });
    await client.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await client.query("SET LOCAL statement_timeout='8s'; SET LOCAL lock_timeout='5s'");
      await client.query("SELECT set_config('app.user_id',$1,true)",[who]);
      assert.deepEqual((await client.query("SELECT current_user,session_user")).rows,
        [{current_user:"grainline_app_runtime",session_user:"grainline_app_runtime"}]);
      return client;
    } catch(error) { await client.end(); throw error; }
  }
  async function runtime(who, run, applicationName) {
    const client=await openRuntime(who, applicationName);
    try {
      const value = await run(client);
      await client.query("COMMIT"); return value;
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { await client.end(); }
  }
  async function upload(who=actor, target=conversation, type="image/jpeg", size=100) {
    const key = `messagePrivateImage/${who}_clerk/${target}/${randomUUID()}.jpg`;
    const rows = await runtime(who, db => db.query(
      "SELECT public.grainline_direct_upload_record_private_message($1,$2,$3,$4,$5) AS id",[who,target,key,type,size]));
    return { id:rows.rows[0].id,key };
  }
  const send = (who, source, target=conversation) => runtime(who, db => db.query(
    "SELECT * FROM public.grainline_message_attachment_send($1,$2,$3,'photo.jpg',NULL)",[who,target,source.id]));
  const read = (who, attachmentId, target=conversation) => runtime(who, db => db.query(
    "SELECT * FROM public.grainline_message_attachment_read($1,$2,$3)",[who,target,attachmentId]));
  const countMessages = async () => Number((await database.query('SELECT count(*) FROM public."Message" WHERE "conversationId"=$1',[conversation])).rows[0].count);
  const sendSql="SELECT * FROM public.grainline_message_attachment_send($1,$2,$3,'photo.jpg',NULL)";
  async function waitBlocked(applicationName) {
    for(let attempt=0;attempt<200;attempt++) {
      const waiting=(await database.query("SELECT EXISTS (SELECT FROM pg_stat_activity WHERE application_name=$1 AND cardinality(pg_blocking_pids(pid))>0) AS waiting",[applicationName])).rows[0].waiting;
      if(waiting)return;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.fail(`expected database lock wait: ${applicationName}`);
  }

  const source = await upload();
  let messageId, attachmentId;
  await checked("atomic private claim retains fixed body, metadata and one exclusive lifecycle reference", async () => {
    const result = await send(actor,source);
    assert.equal(result.rows.length,1);
    messageId = result.rows[0].messageId;
    assert.equal(result.rows[0].recipientId,recipient);
    const persisted = (await database.query(`SELECT message.body,message.kind,attachment.id,attachment."directUploadId",upload.status,
      (SELECT count(*)::int FROM public."DirectUploadReference" reference WHERE reference."directUploadId"=upload.id AND reference."releasedAt" IS NULL) AS references
      FROM public."Message" message JOIN public."MessageAttachment" attachment ON attachment."messageId"=message.id
      JOIN public."DirectUpload" upload ON upload.id=attachment."directUploadId" WHERE message.id=$1`,[messageId])).rows[0];
    attachmentId = persisted.id;
    assert.deepEqual(persisted,{body:"Sent an attachment",kind:"file",id:attachmentId,directUploadId:source.id,status:"CLAIMED",references:1});
    assert.deepEqual(Object.keys(result.rows[0]).sort(),["firstResponseSet","messageId","recipientId","sentAt"]);
  });
  await checked("both participants read the private source; foreign users and wrong conversations do not", async () => {
    for (const who of [actor,recipient]) assert.deepEqual((await read(who,attachmentId)).rows,[{key:source.key,contentType:"image/jpeg"}]);
    for (const who of [outsider,staff]) assert.deepEqual((await read(who,attachmentId)).rows,[]);
    assert.deepEqual((await read(actor,attachmentId,otherConversation)).rows,[]);
  });
  await checked("history projection contains bounded metadata but no storage key or URL", async () => {
    const result = await runtime(recipient,db=>db.query("SELECT * FROM public.grainline_message_attachment_metadata($1,$2,$3::text[])",[recipient,conversation,[messageId]]));
    assert.deepEqual(result.rows,[{id:attachmentId,messageId,originalName:"photo.jpg",contentType:"image/jpeg",byteSize:100}]);
    await assert.rejects(runtime(actor,db=>db.query("SELECT * FROM public.grainline_message_attachment_metadata($1,$2,$3::text[])",[actor,conversation,Array(202).fill(messageId)])),error=>error.code==="22023");
  });
  await checked("staff access requires an exact currently unresolved thread report", async () => {
    const report = randomUUID();
    await database.query(`INSERT INTO public."UserReport" (id,"reporterId","reportedId","targetType","targetId",reason,"createdAt") VALUES ($1,$2,$3,'MESSAGE_THREAD',$4,'OTHER',now())`,[report,recipient,actor,conversation]);
    assert.equal((await read(staff,attachmentId)).rows.length,1);
    await database.query('UPDATE public."UserReport" SET resolved=true WHERE id=$1',[report]);
    assert.deepEqual((await read(staff,attachmentId)).rows,[]);
  });
  await checked("runtime cannot read or mutate child rows directly or execute lifecycle internals", async () => {
    for (const sql of ['SELECT * FROM public."MessageAttachment"', 'DELETE FROM public."MessageAttachment"',
      `INSERT INTO public."MessageAttachment" (id) VALUES ('forged')`,
      'SELECT public.grainline_message_attachment_release()', 'SELECT public.grainline_message_attachment_redact()'])
      await assert.rejects(runtime(actor,db=>db.query(sql)),error=>error.code==="42501");
    const posture=(await database.query(`SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='public."MessageAttachment"'::regclass`)).rows[0];
    assert.deepEqual(posture,{relrowsecurity:true,relforcerowsecurity:true});
  });
  await checked("replay, foreign ownership and wrong conversation roll back the provisional Message", async () => {
    const before=await countMessages();
    await assert.rejects(send(actor,source),error=>error.code==="42501");
    const foreign=await upload(recipient);
    await assert.rejects(send(actor,foreign),error=>error.code==="42501");
    const wrongThread=await upload(actor,otherConversation);
    await assert.rejects(send(actor,wrongThread),error=>error.code==="42501");
    assert.equal(await countMessages(),before);
  });
  await checked("concurrent claims produce one attachment and one Message", async () => {
    const fresh=await upload(); const before=await countMessages();
    const outcomes=await Promise.allSettled([send(actor,fresh),send(actor,fresh)]);
    assert.equal(outcomes.filter(result=>result.status==="fulfilled").length,1);
    const refused=outcomes.find(result=>result.status==="rejected");
    assert.equal(refused.reason.code,"42501");
    assert.equal(await countMessages(),before+1);
  });
  await checked("image-only sends share the ordinary atomic optional-email outbox", async () => {
    // Roll back first. A committed job can still throttle the recipient even if the conversation clock is reset.
    const unsent=await upload(); const before=await countMessages();
    let rolledBackId;
    await assert.rejects(runtime(actor,async db=>{
      const sent=(await db.query("SELECT * FROM public.grainline_message_attachment_send($1,$2,$3,'photo.jpg',NULL)",[actor,conversation,unsent.id])).rows[0];
      rolledBackId=sent.messageId;
      const queued=(await db.query("SELECT * FROM public.grainline_conversation_enqueue_message_email($1,$2,$3,$4,'New message','Open the conversation to read and reply')",[actor,sent.messageId,randomUUID(),`${recipient}@example.test`])).rows[0];
      assert.equal(queued.created,true);
      assert.ok(queued.jobId);
      throw Error("synthetic post-enqueue transaction failure");
    }),/synthetic post-enqueue/);
    assert.equal(await countMessages(),before);
    assert.equal((await database.query('SELECT status FROM public."DirectUpload" WHERE id=$1',[unsent.id])).rows[0].status,"VERIFIED");
    assert.equal((await database.query('SELECT "lastMessageEmailSentAt" FROM public."Conversation" WHERE id=$1',[conversation])).rows[0].lastMessageEmailSentAt,null);
    assert.deepEqual((await database.query('SELECT id FROM public."EmailOutbox" WHERE "dedupKey"=$1',[`new-message:${rolledBackId}`])).rows,[]);

    const fresh=await upload(); let sentId;
    await runtime(actor,async db=>{
      const sent=(await db.query("SELECT * FROM public.grainline_message_attachment_send($1,$2,$3,'photo.jpg',NULL)",[actor,conversation,fresh.id])).rows[0];
      sentId=sent.messageId;
      const email=(await db.query("SELECT * FROM public.grainline_conversation_enqueue_message_email($1,$2,$3,$4,'New message','Open the conversation to read and reply')",
        [actor,sentId,randomUUID(),`${recipient}@example.test`])).rows[0];
      assert.equal(email.created,true); assert.ok(email.jobId);
    });
    const job=(await database.query('SELECT "templateName",lane,"userId" FROM public."EmailOutbox" WHERE "dedupKey"=$1',[`new-message:${sentId}`])).rows;
    assert.deepEqual(job,[{templateName:"new_message",lane:"OPTIONAL",userId:recipient}]);
  });
  await checked("private send and the real block operation honor both lock winner orders", async () => {
    for(const blockFirst of [false,true]) {
      const fresh=await upload(), before=await countMessages();
      const first=await openRuntime(blockFirst?recipient:actor,`${prefix}_first`);
      const pendingName=`${prefix}_wait_${blockFirst}`;
      let pending;
      try {
        if(blockFirst) {
          await first.query("SELECT public.grainline_user_block_create($1)",[actor]);
          pending=runtime(actor,db=>db.query(sendSql,[actor,conversation,fresh.id]),pendingName).then(value=>({value}),error=>({error}));
        } else {
          await first.query(sendSql,[actor,conversation,fresh.id]);
          pending=runtime(recipient,db=>db.query("SELECT public.grainline_user_block_create($1)",[actor]),pendingName).then(value=>({value}),error=>({error}));
        }
        await waitBlocked(pendingName); await first.query("COMMIT");
        const outcome=await pending;
        if(blockFirst) assert.equal(outcome.error?.code,"42501"); else assert.equal(outcome.error,undefined);
        assert.equal(await countMessages(),before+(blockFirst?0:1));
      } finally {
        await first.query("ROLLBACK"); await first.end(); await pending;
        await runtime(recipient,db=>db.query("SELECT public.grainline_user_block_remove($1)",[actor]));
      }
    }
  });
  await checked("private claim and the real cleanup lease cannot both win the same source", async () => {
    const cleanupProofPassword = randomUUID();
    const cleanupUrl=new URL(connectionString); cleanupUrl.username="grainline_direct_upload_cleanup_v2";
    cleanupUrl.password=cleanupProofPassword;
    await database.query(`ALTER ROLE grainline_direct_upload_cleanup_v2 PASSWORD '${cleanupProofPassword}'`);
    async function worker() {
      const client=new pg.Client({connectionString:cleanupUrl.toString()});await client.connect();
      assert.deepEqual((await client.query("SELECT current_user,session_user")).rows,
        [{current_user:"grainline_direct_upload_cleanup_v2",session_user:"grainline_direct_upload_cleanup_v2"}]);
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");return client;
    }
    const source=await upload(), before=await countMessages();
    await database.query('UPDATE public."DirectUpload" SET "cleanupAfter"=timestamp \'1900-01-01\' WHERE id=$1',[source.id]);
    const cleanup=await worker();let pending;
    try {
      const leased=await cleanup.query("SELECT * FROM public.grainline_direct_upload_cleanup_lease(1)");
      assert.equal(leased.rows[0]?.id,source.id);assert.equal(leased.rows[0]?.storageClass,"PRIVATE");
      const pendingName=`${prefix}_cleanup_wait`;
      pending=runtime(actor,db=>db.query(sendSql,[actor,conversation,source.id]),pendingName).then(value=>({value}),error=>({error}));
      await waitBlocked(pendingName);await cleanup.query("COMMIT");
      assert.equal((await pending).error?.code,"42501");assert.equal(await countMessages(),before);
    } finally {await cleanup.query("ROLLBACK");await cleanup.end();await pending;}

    const winner=await upload();
    await database.query('UPDATE public."DirectUpload" SET "cleanupAfter"=public.grainline_direct_upload_utc_now()+interval \'2 seconds\' WHERE id=$1',[winner.id]);
    const sending=await openRuntime(actor,`${prefix}_send_winner`);const skipped=await worker();
    try {
      await sending.query(sendSql,[actor,conversation,winner.id]);
      await database.query("SELECT pg_sleep(2.1)");
      assert.equal((await skipped.query("SELECT * FROM public.grainline_direct_upload_cleanup_lease(20)")).rows.some(row=>row.id===winner.id),false);
      await skipped.query("ROLLBACK");await sending.query("COMMIT");
      await skipped.query("BEGIN");
      assert.equal((await skipped.query("SELECT * FROM public.grainline_direct_upload_cleanup_lease(20)")).rows.some(row=>row.id===winner.id),false);
      assert.equal((await database.query('SELECT status FROM public."DirectUpload" WHERE id=$1',[winner.id])).rows[0].status,"CLAIMED");
    } finally {await sending.query("ROLLBACK");await skipped.query("ROLLBACK");await sending.end();await skipped.end();}
  });
  await checked("unscanned files, oversize metadata and inactive recipients fail closed", async () => {
    await assert.rejects(upload(actor,conversation,"application/pdf"),error=>error.code==="23514");
    await assert.rejects(upload(actor,conversation,"image/jpeg",8388609),error=>error.code==="23514");
    const fresh=await upload(); const before=await countMessages();
    await database.query('UPDATE public."User" SET banned=true WHERE id=$1',[recipient]);
    try { await assert.rejects(send(actor,fresh),error=>error.code==="42501"); }
    finally { await database.query('UPDATE public."User" SET banned=false WHERE id=$1',[recipient]); }
    assert.equal(await countMessages(),before);
  });
  await checked("the real account-deletion redactor removes private links and schedules private cleanup", async () => {
    const effect=randomUUID(), token=randomUUID();
    await database.query(`INSERT INTO public."AccountDeletionSideEffect"
      (id,"userId",kind,"dedupKey",payload,status,attempts,"claimGeneration","claimToken","processingStartedAt","createdAt","updatedAt")
      VALUES ($1,$2::text,'LOCAL_ANONYMIZE','account-delete:local:'||$2::text,'{}','PROCESSING',1,1,$3,now(),now(),now())`,[effect,actor,token]);
    await runtime(actor,db=>db.query("SELECT * FROM public.grainline_message_redact_for_account_deletion($1,$2,1,$3::uuid)",[effect,actor,token]));
    assert.deepEqual((await read(recipient,attachmentId)).rows,[]);
    const row=(await database.query(`SELECT upload.status,upload."cleanupAfter" IS NOT NULL AS cleanup,
      (SELECT count(*)::int FROM public."MessageAttachment" WHERE "messageId"=$1) AS attachments,
      (SELECT count(*)::int FROM public."DirectUploadReference" WHERE "directUploadId"=upload.id AND "releasedAt" IS NULL) AS references
      FROM public."DirectUpload" upload WHERE id=$2`,[messageId,source.id])).rows[0];
    assert.deepEqual(row,{status:"VERIFIED",cleanup:true,attachments:0,references:0});
  });
  return { checks, productionConnected:false, postgresMajor:version.version.split(".")[0] };
}
