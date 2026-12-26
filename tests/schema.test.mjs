import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const digest = n => n.toString(16).padStart(64,'0');
const schema = await readFile(new URL('../server/schema.sql',import.meta.url),'utf8');

async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('create role anon; create role authenticated; create role service_role bypassrls; create schema storage; create table storage.buckets(id text primary key, name text, public boolean)');
  await db.exec(schema);
  return db;
}

test('schema is safe to reapply, preserves data, and limits roles', async t => {
  const db = await setup(t);
  await db.query("select public.request_projects('member@example.org',$1)",[digest(1)]);
  await db.exec("update storage.buckets set public = true where id = 'projects'");
  await db.exec(schema);
  assert.deepEqual((await db.query('select public from storage.buckets')).rows,[{public:false}]);
  assert.deepEqual((await db.query('select email from public.project_requests')).rows,[{email:'member@example.org'}]);

  for (const role of ['anon','authenticated','service_role']) {
    const allowed = role === 'service_role';
    const result = await db.query(
      "select has_table_privilege($1,'public.project_requests','select,insert,update,delete') as access,"+
      "has_function_privilege($1,'public.request_projects(text,text)','execute') as request,"+
      "has_function_privilege($1,'public.approve_project_request(text)','execute') as approve,"+
      "has_function_privilege($1,'public.consume_project_invite(uuid)','execute') as consume",[role]);
    assert.deepEqual(result.rows,[{access:allowed,request:allowed,approve:allowed,consume:allowed}]);
  }
  await db.exec('set role anon');
  await assert.rejects(db.query('select * from public.project_requests'),{code:'42501'});
  await assert.rejects(db.query('select public.approve_project_request($1)',[digest(1)]),{code:'42501'});
});

test('approval and retry windows are independent, and only one invite claim succeeds', async t => {
  const db = await setup(t);
  await db.exec('set role service_role');
  const approve = async n => (await db.query('select * from public.approve_project_request($1)',[digest(n)])).rows;
  const claim = async id => (await db.query('select public.consume_project_invite($1) as ok',[id])).rows[0].ok;
  await db.query("insert into public.project_requests(email,approval_hash,requested_at) values "+
    "('late@example.org',$1, now()-interval '7 days'), ('active@example.org',$2,now()-interval '6 days 23 hours 50 minutes')",
    [digest(1),digest(2)]);
  assert.deepEqual(await approve(1),[]);
  const [approval] = await approve(2);
  assert.equal(approval.email,'active@example.org');
  const {rows:[original]} = await db.query("update public.project_requests set requested_at = now()-interval '7 days 10 minutes', approved_at = now()-interval '20 minutes' where id=$1 returning id,email,approved_at",[approval.id]);
  assert.deepEqual(await approve(2),[original]);
  assert.deepEqual(await Promise.all([claim(approval.id),claim(approval.id)]),[true,false]);
  assert.deepEqual(await approve(2),[]);
});

test('duplicate handling, global quota, expiry and retention', async t => {
  const db = await setup(t);
  await db.exec('set role service_role');
  const request = async (n, value = digest(n)) =>
    (await db.query('select public.request_projects($1,$2) as outcome',['guest'+n+'@example.org',value])).rows[0].outcome;
  await assert.rejects(request(1,'invalid'),{code:'22023'});
  assert.equal(await request(1),'created');
  assert.equal(await request(1,digest(99)),'duplicate');
  await db.exec("update public.project_requests set requested_at = now()-interval '15 days'");
  for (let i=2; i<=31; i++) assert.equal(await request(i),'created');
  assert.equal(await request(32),'busy');
  assert.equal(await request(2,digest(99)),'busy');
  assert.equal((await db.query('select * from public.project_requests')).rows.length,30);
  await db.exec("update public.project_requests set requested_at = now()-interval '61 minutes'");
  assert.equal(await request(2,digest(99)),'created');
});
