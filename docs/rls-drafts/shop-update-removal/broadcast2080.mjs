// Run socket.mjs + chain.mjs first. In another process append this to socket.mjs.
// Replays SQL on a synthetic seller and follower through the real app login.
// Every test case rolls back, including inspection immediately before the
// broken audit append. Never contacts a mail system or deletes an account.
import { randomUUID } from "node:crypto";
import { seedSellerProfilePrivateFixture } from "./tools/database-full-chain/scenarios/seller-profile-private-fixture.mjs";

assert.ok(["snapshot", "main"].includes(process.env.TEST_STAGE));
const owner = await connect("ci"), app = await connect("grainline_app_runtime");
const key = "b2080_" + randomUUID().slice(0, 8);
const post = key + "_post", follower = key + "_follower", staff = key + "_staff";
const followerEmail = follower + "@example.test";
const query = (sql, params = []) => app.query(sql, params);
async function one(sql, params = []) {
  const { rows } = await query(sql, params);
  assert.equal(rows.length, 1);
  return rows[0];
}
const actor = id => query("select set_config('app.user_id',$1,true)", [id]);
try {
  assert.deepEqual(await one("select rolsuper,rolbypassrls from pg_roles where rolname=current_user"),
    { rolsuper:false, rolbypassrls:false });
  const maker = await seedSellerProfilePrivateFixture(owner, { suffix:key });
  const makerEmail = "full-chain-" + key + "@example.test";
  await owner.query(`insert into public."User"
    (id,"clerkId",email,name,role,"notificationPreferences","createdAt","updatedAt","termsAcceptedAt","termsVersion","ageAttestedAt")
    values ($1,'user_'||$1,$2,'Fixture follower','USER','{"EMAIL_SELLER_BROADCAST":true}',now(),now(),now(),'2026-01-01',now()),
           ($3,'user_'||$3,$4,'Fixture staff','EMPLOYEE','{}',now(),now(),now(),'2026-01-01',now())`,
    [follower, followerEmail, staff, staff+"@example.test"]);
  await owner.query('insert into public."Follow" (id,"followerId","sellerProfileId","createdAt") values ($1,$2,$3,now())',
    [key, follower, maker.sellerProfileId]);
  await owner.query(`insert into public."SellerBroadcast" (id,"sellerProfileId",message,"sentAt","recipientCount")
    values ($1,$2,'Synthetic update',now(),1)`, [post,maker.sellerProfileId]);

  async function pending(id,email) {
    await actor(id);
    return (await one("select public.grainline_email_outbox_account_deletion_fence($1,$2::text[]) as n",
      [id,[email]])).n;
  }
  async function fences() {
    return [await pending(maker.userId,makerEmail),await pending(follower,followerEmail)];
  }
  async function redactCount() {
    await query("SAVEPOINT inspect_redaction");
    await actor(maker.userId);
    const { n } = await one("select public.grainline_email_outbox_redact_deleted_seller($1) as n",[maker.sellerProfileId]);
    await query("ROLLBACK TO inspect_redaction");
    return n;
  }
  // Only the SQL before audit is evaluated as a counterfactual successful
  // deletion. The real audit call must still fail, undoing all those changes.
  for (const kind of ["pending","claimed","attempt","retryable","rejected","sent"]) {
    await query("BEGIN");
    try {
      const job = randomUUID(), notice = randomUUID();
      const notification = await one(`select public.grainline_notification_create_source_fanout(
        $1,$2,'SELLER_BROADCAST','seller_broadcast',$3,$4) as id`, [notice,follower,post,maker.userId]);
      assert.equal(notification.id,notice);
      const enqueue = await one(`select * from public.grainline_email_outbox_enqueue_legacy(
        $1,$2,$3,'EMAIL_SELLER_BROADCAST','seller_broadcast',1,'seller_broadcast',$4,
        'Fixture subject','<p>Fixture update</p>',$5)`,
        [job,followerEmail,follower,post,"seller-broadcast:"+post+":"+follower]);
      assert.equal(enqueue.jobId,job);
      assert.equal(enqueue.created,true);
      let claim;
      const begin = () => one("select public.grainline_email_outbox_begin_provider_attempt($1,$2::bigint,$3::uuid) as outcome",claim);
      if (kind !== "pending") {
        const row = await one("select * from public.grainline_email_outbox_claim_one($1)",[job]);
        claim = [job,row.claimGeneration,row.claimToken];
        assert.equal(row.jobId,job);
      }
      if (kind !== "pending" && kind !== "claimed") {
        assert.equal((await begin()).outcome,"ready");
        if (kind === "retryable" || kind === "rejected") {
          const failure = await one(`select public.grainline_email_outbox_fail(
            $1,$2::bigint,$3::uuid,$4,'synthetic result') as outcome`, [...claim,"provider_"+kind]);
          assert.equal(failure.outcome,"applied");
        } else if (kind === "sent") {
          const completion = await one(`select public.grainline_email_outbox_complete(
            $1,$2::bigint,$3::uuid,$4) as outcome`,[...claim,randomUUID()]);
          assert.equal(completion.outcome,"applied");
        }
      }
      const before = await fences();
      const open = Number(kind === "attempt" || kind === "retryable");
      assert.deepEqual(before,[open,open]);
      if (kind === "sent") assert.equal(await redactCount(),1);
      await query("SAVEPOINT staff_action");
      await actor(staff);
      const source = await one('select "sellerProfileId","recipientCount" from public."SellerBroadcast" where id=$1',[post]);
      assert.equal((await query('delete from public."SellerBroadcast" where id=$1',[post])).rowCount,1);
      assert.equal((await one("select public.grainline_notification_delete_seller_broadcast($1) as n",[post])).n,1);
      const { n:removed } = await one("select public.grainline_email_outbox_cancel_seller_broadcast($1) as n",[post]);
      assert.equal(removed,Number(kind === "pending" || kind === "retryable"));
      const after = await fences();
      assert.deepEqual(after,[0,Number(kind === "attempt")]);
      if (kind === "claimed") assert.equal((await begin()).outcome,"ineligible");
      if (kind === "sent") assert.equal(await redactCount(),0);
      await actor(staff);
      await assert.rejects(one(`select * from public.grainline_admin_audit_append(
        $1,'DELETE_BROADCAST','SELLER_BROADCAST',$2,null,$3::jsonb)`,
        [staff,post,JSON.stringify(source)]), error => error.code === "42501" &&
          error.message.includes("Admin audit action is not available"));
      await query("ROLLBACK TO staff_action");
      assert.deepEqual(await fences(),before);
      assert.equal((await one('select id from public."SellerBroadcast" where id=$1',[post])).id,post);
      console.log("2080",kind,"fences maker/follower",before.join("/"),"before audit",after.join("/"),
        "cancelled",removed,"42501 rollback restored",kind === "sent" ? "redactable rows 1 to 0" :
        kind === "claimed" ? "begin after removal ineligible" : "");
    } finally {
      await query("ROLLBACK");
    }
  }
} finally {
  await app.end();
  await owner.end();
}
