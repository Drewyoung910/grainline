// The SQL itself is exercised by the disposable socket harness. Test the
// actual verifier's checkpoint comparisons here with isolated catalog rows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { watchShopAccess } from './access.mjs';

const prior={'public.audit(text)':'beforeA','public.cancel(text)':'beforeB'};
const applied={'public.audit(text)':'afterA','public.cancel(text)':'afterB'};
function fixture() {
  const names=['Listing','ListingVariantGroup','ListingVariantOption','Photo','Order','AdminAuditLog',
    'SellerBroadcast','Notification','User','EmailOutbox','SellerProfile','Review','BlogComment','BlogPost'];
  const roles=['grainline_app_runtime','grainline_staff_read_runtime'].map((rolname,i)=>({
    oid:i+10,rolname,rolcanlogin:true,rolsuper:false,rolbypassrls:false,
  }));
  const tables=Array.from({length:60},(_,i)=>({oid:i+1,relname:names[i]??'t'+i,relowner:1,
    relkind:'r',relacl:null,relrowsecurity:true,relforcerowsecurity:true}));
  const rows={
    roles,relations:tables,
    columns:tables.map(t=>({attrelid:t.oid,attnum:1,attname:'id',attacl:null})),
    columnAccess:tables.flatMap(t=>roles.map(r=>({attrelid:t.oid,attnum:1,oid:r.oid,privileges:[false]}))),
    effective:tables.flatMap(t=>roles.map(r=>({oid:t.oid,rolname:r.rolname,tab:[false]}))),
    policies:[{oid:1,details:{polrelid:1,polqual:'actor'}}],
    routines:Array.from({length:101},(_,i)=>({oid:i+1,target:Object.keys(prior)[i]??null,
      proowner:1,proacl:'runtime=X',app:true,staff:false,hash:Object.values(prior)[i]??'fixed'})),
  };
  const db={async query(q,params) {
    if(q.includes('inet_server_addr'))return {rows:[{current_user:'ci',session_user:'ci',local:true,major:17,network:''}]};
    if(q.includes('pg_proc'))assert.deepEqual(params,[Object.keys(prior)]);
    const key=['roles','relations','columns','columnAccess','effective','policies','routines'][
      ['rolcanlogin','relowner','attacl','has_column_privilege','has_table_privilege','pg_policy','pg_proc'].findIndex(k=>q.includes(k))];
    if(!key)assert.match(q,/pg_auth_members|pg_namespace|pg_default_acl|pg_trigger/);
    return {rows:structuredClone(rows[key]??[])};
  }};
  const install=bodies=>rows.routines.slice(0,2).forEach(r=>{r.hash=bodies[r.target]});
  return {db,rows,install};
}

test('only pinned replacements, exact rollback and reapply pass',async()=>{
  const {db,install}=fixture();
  const verify=await watchShopAccess(db,prior,applied);
  install(applied); await verify('applied');
  install(prior); await verify('rolled-back');
  install(applied); await verify('applied');
  await assert.rejects(verify('applied'),/unexpected shop access checkpoint/);
});

for(const [label,change] of Object.entries({
  'table grant':r=>r.relations[6].relacl='runtime=w',
  'column grant':r=>r.columns[6].attacl='runtime=w',
  'policy predicate':r=>r.policies[0].details.polqual='true',
  'runtime effective table privilege':r=>r.effective[0].tab[0]=true,
  'staff effective column privilege':r=>r.columnAccess[1].privileges[0]=true,
  'RLS flag':r=>r.relations[6].relforcerowsecurity=false,
  'routine grant':r=>r.routines[0].proacl='public=X',
  'routine owner':r=>r.routines[0].proowner=2,
  'routine OID':r=>r.routines[0].oid=999,
  'unexpected routine body':r=>r.routines[2].hash='different',
})) test('rejects '+label+' drift at each checkpoint',async()=>{
  const {db,rows,install}=fixture();
  const verify=await watchShopAccess(db,prior,applied);
  for(const stage of ['applied','rolled-back','applied']) {
    install(stage==='applied'?applied:prior);
    const clean=structuredClone(rows);
    change(rows);
    await assert.rejects(verify(stage),/shop update access changed/);
    Object.assign(rows,clean);
    await verify(stage);
  }
});

test('rejects stale bodies at application and reversal',async()=>{
  const {db,install}=fixture();
  const verify=await watchShopAccess(db,prior,applied);
  await assert.rejects(verify('applied'),/public.audit/);
  install(applied); await verify('applied');
  await assert.rejects(verify('rolled-back'),/public.audit/);
});
