// Run socket.mjs + chain.mjs first. In another process append this to socket.mjs.
// Replays SQL on a synthetic seller and follower through the real app login.
// Every test case rolls back, including inspection immediately before the
// broken audit append. Never contacts a mail system or deletes an account.
import { randomUUID } from "node:crypto";
import { seedSellerProfilePrivateFixture } from "./tools/database-full-chain/scenarios/seller-profile-private-fixture.mjs";

import { watchShopAccess } from "./docs/rls-drafts/shop-update-removal/access.mjs";
import { PRIVILEGE_RELEASES } from "./scripts/privilege-release-catalog.mjs";
import { classifyPrivilegeReleaseFunctions } from "./scripts/privilege-release-production-inspect.mjs";

// Supplemental disposable check, after the original activation and any mail postchecks.
// The caller declares the reviewed health version. Never infer it from the rows.
async function shopUpdatePostflight(client, healthVersion) {
  assert.ok(["historical", "060"].includes(healthVersion), "unknown health checkpoint");
  const release = PRIVILEGE_RELEASES.email_service_v1;
  const health = "public.grainline_email_service_ops_health(timestamp without time zone,timestamp without time zone)";
  const cancel = "public.grainline_email_outbox_cancel_seller_broadcast(text)";
  const audit = "public.grainline_admin_audit_append(text,text,text,text,text,jsonb)";
  assert.equal(release.functions[health], "78cc50d4b586d3af14b98cf84a9daeaf1ab24b7688c87afa3b259d692a68c3fc");
  assert.equal(release.functions[cancel], "8c0fc3a6975c1d4735741ae58062b4e55b3674ff2b898bbd17f2f951285a7f63");
  const prior = {
    ...release.functions,
    [audit]: "fa6a7a107def4c7bb173b3fa82b7aa8c81fb201160e56886af1774f52d0ed5f5",
    [health]: healthVersion === "060"
      ? "a59424af24cfcb2fbbb0f81595eac7752ebb4b24c39aefe0d4dfcd342f7949c4"
      : release.functions[health],
  };
  const applied = {
    ...prior,
    [audit]: "980d7fdc34d77223fbbb901278cf5ee76f67171e2636607a82843b6e0a8c9615",
    [cancel]: "0427afb517b9ecabbeb93059b4fc723da59384bfe0c5df374badcc1089645eb5",
  };
  const functionSignatures = [...Object.keys(prior), ...release.ownerOnlyFunctions].sort();
  assert.equal(functionSignatures.length, 32);
  async function inspect(functions) {
    const rows = (await client.query(`
      WITH expected(signature) AS (
        SELECT pg_catalog.unnest($1::text[])
      )
      SELECT expected.signature,
             routine.oid IS NOT NULL AS exists,
             routine.prosrc AS source,
             routine.prosecdef AS security_definer,
             routine.proconfig AS configuration,
             owner.rolsuper OR owner.rolbypassrls AS owner_bypasses_rls,
             EXISTS (
               SELECT 1
                 FROM pg_catalog.aclexplode(coalesce(
                        routine.proacl,
                        pg_catalog.acldefault('f', routine.proowner)
                      )) AS acl
                WHERE acl.grantee = 0
                  AND acl.privilege_type = 'EXECUTE'
             ) AS public_execute,
             pg_catalog.has_function_privilege(runtime_role.oid, routine.oid, 'EXECUTE') AS runtime_execute
        FROM expected
        LEFT JOIN pg_catalog.pg_proc AS routine
          ON routine.oid = pg_catalog.to_regprocedure(expected.signature)
        LEFT JOIN pg_catalog.pg_roles AS owner ON owner.oid = routine.proowner
        CROSS JOIN pg_catalog.pg_roles AS runtime_role
       WHERE runtime_role.rolname = 'grainline_app_runtime'
       ORDER BY expected.signature COLLATE "C"
    `, [functionSignatures])).rows;
    return classifyPrivilegeReleaseFunctions(rows, { ...release, functions }, "successor");
  }
  const unchanged = rows => rows.filter(entry => entry.signature !== audit && entry.signature !== cancel);
  const baseline = unchanged(await inspect(prior));
  const pins = functions => ({ [audit]: functions[audit], [cancel]: functions[cancel] });
  const verifyAccess = await watchShopAccess(client, pins(prior), pins(applied));
  return async stage => {
    assert.ok(["applied", "rolled-back"].includes(stage), "unknown shop update checkpoint");
    assert.deepEqual(unchanged(await inspect(stage === "applied" ? applied : prior)), baseline);
    await verifyAccess(stage);
  };
}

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
  const file = name => fs.readFileSync(process.env.A1_DIRECTORY + "/" + name + ".sql","utf8");
  const verifyAfter = await shopUpdatePostflight(owner, "historical");
  await owner.query(file("migration"));
  await verifyAfter("applied");
  const cancel = id => one('select public.grainline_email_outbox_cancel_seller_broadcast($1) as n',[id]);
  const meta = { sellerProfileId:maker.sellerProfileId, recipientCount:1 };
  async function audit({by=staff, action="DELETE_BROADCAST", type="SELLER_BROADCAST", target=post,
    reason=null, metadata=meta}={}) {
    return one("select * from public.grainline_admin_audit_append($1,$2,$3,$4,$5,$6::jsonb)",
      [by,action,type,target,reason,JSON.stringify(metadata)]);
  }
  await query("BEGIN");
  for (const [user, operation] of [
    [follower,()=>cancel(post)], [follower,()=>audit({by:follower})],
    [staff,()=>audit({action:"UNEXPECTED_ACTION"})], [staff,()=>audit({target:post+"gone"})],
    [staff,()=>audit({type:"USER"})], [staff,()=>audit({reason:"Synthetic update"})],
    [staff,()=>audit({metadata:{...meta,message:"Synthetic update"}})],
    [staff,()=>audit({metadata:{...meta,recipientCount:2}})],
    [staff,()=>audit({metadata:{...meta,sellerProfileId:post}})],
  ]) {
    await actor(user);
    await query("SAVEPOINT deny");
    await assert.rejects(operation,e=>e.code==="42501");
    await query("ROLLBACK TO deny");
  }
  await query("ROLLBACK");
  console.log("A1 denied nonstaff, unknown actions, wrong targets, text and forged counts");
  for (const kind of ["none","pending","claimed","attempt","retryable","rejected","sent"]) {
    await query("BEGIN");
    try {
      const job = randomUUID(), notice = randomUUID();
      let claim;
      const begin = () => one("select public.grainline_email_outbox_begin_provider_attempt($1,$2::bigint,$3::uuid) as outcome",claim);
      const notification = await one(`select public.grainline_notification_create_source_fanout(
        $1,$2,'SELLER_BROADCAST','seller_broadcast',$3,$4) as id`, [notice,follower,post,maker.userId]);
      assert.equal(notification.id,notice);
      if (kind!=="none") {
        const enqueue = await one(`select * from public.grainline_email_outbox_enqueue_legacy(
          $1,$2,$3,'EMAIL_SELLER_BROADCAST','seller_broadcast',1,'seller_broadcast',$4,
          'Fixture subject','<p>Fixture update</p>',$5)`,
          [job,followerEmail,follower,post,"seller-broadcast:"+post+":"+follower]);
        assert.equal(enqueue.jobId,job);
        assert.equal(enqueue.created,true);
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
      }
      const active=kind==="attempt"||kind==="retryable";
      assert.deepEqual(await fences(),active?[1,1]:[0,0]);
      await actor(staff);
      const {n}=await cancel(post);
      if(active) {
        assert.equal(n,-1);
        assert.deepEqual(await fences(),[1,1]);
        assert.equal((await one('select count(*)::int as n from public."SellerBroadcast" where id=$1',[post])).n,1);
        console.log("A1",kind,"refused before removal, maker and follower fences retained");
        continue;
      }
      assert.equal(n,Number(kind==="pending"),kind);
      const entry=await audit();
      assert.equal((await query('delete from public."SellerBroadcast" where id=$1',[post])).rowCount,1);
      assert.equal((await one("select public.grainline_notification_delete_seller_broadcast($1) as n",[post])).n,1);
      assert.equal((await cancel(post)).n,-2);
      if(kind==="claimed") assert.equal((await begin()).outcome,"already_terminal");
      // Commit synthetic rows only in this private, disposable cluster so
      // the separate owner connection can inspect the exact retained data.
      await query("COMMIT");
      const log=(await owner.query('select * from public."AdminAuditLog" where id=$1',[entry.id])).rows[0];
      assert.deepEqual(log.metadata,{...meta,actorKind:"staff"});
      assert.equal(log.reason,null);
      assert.equal(log.targetId,post);
      assert.equal(log.action,"DELETE_BROADCAST");
      const rows=(await owner.query('select * from public."EmailOutbox" where id=$1',[job])).rows;
      assert.equal(rows.length,Number(kind!=="none"&&kind!=="pending"));
      if(rows.length) {
        assert.equal(rows[0].subject,"Shop update removed");
        assert.equal(rows[0].html,"[Shop update removed]");
        assert.equal(rows[0].claimToken,null);
        if(kind==="sent") {
          assert.equal(rows[0].status,"SENT");
          assert.ok(rows[0].providerMessageId);
        }
        if(kind==="claimed") assert.equal(rows[0].status,"SKIPPED");
      }
      console.log("A1",kind,"removed, exact audit, no outstanding email content");
      await owner.query('delete from public."EmailOutbox" where id=$1',[job]);
      await owner.query('insert into public."SellerBroadcast" (id,"sellerProfileId",message,"sentAt","recipientCount") values ($1,$2,\'Synthetic update\',now(),1)', [post,maker.sellerProfileId]);
    } finally {
      await query("ROLLBACK");
    }
  }
  // Verify both orders of the transaction-level maker lock with real app
  // sessions. The isolated owner inspects only waiting relationships.
  const worker=await connect("grainline_app_runtime");
  const observeBlock=async (waiter,locker)=>{
    for(let attempt=0;attempt<120;attempt++) {
      const result=await owner.query("select $2::integer=ANY(pg_blocking_pids($1)) as blocked",[waiter.processID,locker.processID]);
      if (result.rows[0].blocked) return;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.fail("Expected the second transaction to wait for the first");
  };
  try {
    const job=randomUUID();
    const enqueue=id=>worker.query(`select * from public.grainline_email_outbox_enqueue_legacy(
      $1,$2,$3,'EMAIL_SELLER_BROADCAST','seller_broadcast',1,'seller_broadcast',$4,
      'Fixture subject','<p>Fixture update</p>',$5)`,
      [id,followerEmail,follower,post,"seller-broadcast:"+post+":"+follower]);
    assert.equal((await enqueue(job)).rows[0].created,true);
    const claim=(await worker.query("select * from public.grainline_email_outbox_claim_one($1)",[job])).rows[0];
    const keys=[job,claim.claimGeneration,claim.claimToken];
    await worker.query("BEGIN");
    assert.equal((await worker.query("select public.grainline_email_outbox_begin_provider_attempt($1,$2::bigint,$3::uuid) as outcome",keys)).rows[0].outcome,"ready");
    await query("BEGIN");
    await actor(staff);
    const blockedDelete=cancel(post);
    await observeBlock(app,worker);
    await worker.query("COMMIT");
    assert.equal((await blockedDelete).n,-1);
    assert.deepEqual(await fences(),[1,1]);
    await query("COMMIT");
    assert.equal((await worker.query("select public.grainline_email_outbox_complete($1,$2::bigint,$3::uuid,$4) as outcome",[...keys,randomUUID()])).rows[0].outcome,"applied");
    await query("BEGIN");
    await actor(staff);
    assert.equal((await cancel(post)).n,0);
    await audit();
    assert.equal((await query('delete from public."SellerBroadcast" where id=$1',[post])).rowCount,1);
    const blockedEnqueue=enqueue(randomUUID());
    await observeBlock(worker,app);
    await query("COMMIT");
    assert.equal((await blockedEnqueue).rows[0].outcome,"source_ineligible");
    console.log("A1 two runtime clients, send wins then removal wins. Both interleavings serialized.");
    await owner.query('insert into public."SellerBroadcast" (id,"sellerProfileId",message,"sentAt","recipientCount") values ($1,$2,\'Synthetic update\',now(),1)', [post,maker.sellerProfileId]);
  } finally {
    await worker.end();
  }
  await owner.query(file("rollback"));
  await verifyAfter("rolled-back");
  await query("BEGIN");
  await actor(staff);
  await assert.rejects(audit(),e=>e.code==="42501" && /action is not available/.test(e.message));
  await query("ROLLBACK");
  await owner.query(file("migration"));
  await verifyAfter("applied");
  console.log("A1",process.env.TEST_STAGE,"rollback verified and candidate reapplied");
} finally {
  await app.end();
  await owner.end();
}
