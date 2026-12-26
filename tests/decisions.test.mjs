import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Readable } from 'node:stream';
import standardwebhooks from 'standardwebhooks';
import handler from '../api/project-decisions.mjs';
import { decisionLinks } from '../server/decision-mail.mjs';
import { configure } from './helpers.mjs';

const secret = 'whsec_'+Buffer.alloc(32,4).toString('base64');
const domain = 'demo.resend.app';
const owner = 'owner@example.com';
const env = {RESEND_WEBHOOK_SECRET:secret, PROJECTS_OWNER:owner, PROJECTS_INBOUND_DOMAIN:domain};
const token = 'A'.repeat(43);
const [approve, reject] = decisionLinks(domain,token).map(l => new URL(l.href).searchParams.get('subject'));
const request = {approved_at:'2026-12-01T00:00:00Z',id:'00000000-0000-4000-8000-000000000001',email:'guest@example.com'};

async function receive(data = {}, options = {}) {
  const body = options.raw ?? JSON.stringify({
    type:'email.received', data:{subject:approve,from:owner,to:['projects@'+domain],...data}
  },null,2);
  const now = options.now ?? new Date();
  const bytes = Buffer.from(body);
  const req = Readable.from([bytes.subarray(0,23),bytes.subarray(23)]);
  if (options.replay) {
    // Model the Vercel Node helper: the original stream is exhausted and
    // data/end listeners read a separate copy of the exact incoming bytes.
    const replay = new PassThrough();
    for await (const chunk of req) replay.write(chunk);
    replay.end();
    const on = req.on.bind(req);
    req.on = (name, listener) => ['data','end'].includes(name)
      ? replay.on(name,listener) : on(name,listener);
    req.read = replay.read.bind(replay);
  }
  req.method = options.method ?? 'POST';
  req.headers = {
    'svix-id':'msg_1',
    'svix-timestamp':String(Math.floor(now/1000)),
    'svix-signature':options.signature ?? new standardwebhooks.Webhook(secret).sign('msg_1',now,body),
    ...options.headers
  };
  const res = {headers:{},setHeader(k,v){this.headers[k]=v;},status(n){this.code=n;return this;},end(){}};
  await handler(req,res);
  assert.equal(res.headers['Cache-Control'],'private, no-store');
  return res.code;
}

test('signed decision emails approve or reject only the matching pending request',async t => {
  configure(t,env);
  const calls = [];
  t.mock.method(globalThis,'fetch',async (url,opts) => {
    calls.push([url,opts]);
    return Response.json(url.includes('/rpc/') ? [request] : []);
  });
  assert.equal(await receive({from:'Owner <OWNER@example.com>'}),204);
  const message = JSON.parse(calls[1][1].body);
  assert.deepEqual(message.to,[owner]);
  assert.match(message.text,/guest@example.com/);
  assert.match(message.text,/https:\/\/test\.example\/projects\/enter\?token=/);
  assert.equal(calls[1][1].headers['Idempotency-Key'],'decision-'+request.id);
  assert.equal(await receive({subject:reject}),204);
  assert.equal(calls[2][1].method,'DELETE');
  assert.match(calls[2][0],/approved_at=is.null/);
  assert.equal(calls.length,3);
});

test('Vercel can replay a signed raw webhook through events after parsing the stream',async t => {
  configure(t,env);
  const fetch = t.mock.method(globalThis,'fetch',async () => Response.json([]));
  assert.equal(await receive({subject:reject},{replay:true}),204);
  assert.equal(fetch.mock.callCount(),1);
  assert.equal(fetch.mock.calls[0].arguments[1].method,'DELETE');
  assert.equal(await receive({subject:reject},{replay:true,signature:'invalid'}),401);
  assert.equal(fetch.mock.callCount(),1);
});

test('unsigned, stale, malformed or misaddressed webhooks cannot reach upstream services',async t => {
  configure(t,env);
  const fetch = t.mock.method(globalThis,'fetch',()=>assert.fail('unexpected request'));
  assert.equal(await receive({},{method:'GET'}),405);
  assert.equal(await receive({},{signature:'invalid'}),401);
  assert.equal(await receive({},{now:new Date(Date.now()-3600_000)}),401);
  assert.equal(await receive({},{raw:'x'.repeat(256*1024+1)}),413);
  assert.equal(await receive({},{headers:{'content-length':'262145'}}),413);
  for (const event of [null,{}, {type:'email.received'}, {type:'email.received',data:null}, {type:'email.sent'}]) {
    assert.equal(await receive({},{raw:JSON.stringify(event)}),204);
  }
  for (const data of [
    {from:'other@example.org'}, {from:[owner]}, {from:'user <other@example.org> <owner@example.com>'},
    {subject:[approve]}, {subject:'Re: '+approve}, {to:null}, {to:'projects@'+domain},
    {to:['projects@wrong.example.org']}, {to:[null]}, {from:null}
  ]) assert.equal(await receive(data),204);
  assert.equal(fetch.mock.callCount(),0);
});

test('missing secrets, malformed approvals and upstream failures do not produce invitations',async t => {
  configure(t,env);
  let calls = 0;
  t.mock.method(globalThis,'fetch',async () => {
    calls++;
    if (calls === 1) return new Response(null,{status:502});
    if (calls === 2) throw new TypeError('upstream unavailable');
    if (calls === 3) return Response.json([{id:'invalid'}]);
    return Response.json([]);
  });
  assert.equal(await receive(),502);
  assert.equal(await receive({subject:reject}),502);
  assert.equal(await receive(),502);
  assert.equal(await receive(),204);
  process.env.PROJECTS_SECRET = 'short';
  assert.equal(await receive(),503);
  assert.equal(calls,4);
});
