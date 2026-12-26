import test from 'node:test';
import assert from 'node:assert/strict';
import { sealed, sessionActive, unseal, gallery, catalog } from '../server/projects.mjs';
import { settings, validEmail } from '../server/services.mjs';
import { call, configure, cookie } from './helpers.mjs';

const id = '00000000-0000-4000-8000-000000000001';
const applicant = {name:'山田 太郎', email:'guest@example.org'};
const token = 'A'.repeat(43);

test('configuration requires trusted HTTP origins and a nonblank key', t => {
  const env = configure(t);
  assert.equal(settings({...env, PROJECTS_ORIGIN:'https://test.example/'}).origin, env.PROJECTS_ORIGIN);
  for (const invalid of [
    {PROJECTS_SECRET:'k'.repeat(31)}, {PROJECTS_SECRET:' '.repeat(40)},
    {PROJECTS_ORIGIN:'http://example.org'}, {SUPABASE_URL:'https://db.example/private'},
    {SUPABASE_URL:'https://user:pass@db.example'}, {PROJECTS_ORIGIN:'null'},
    {SUPABASE_SERVICE_ROLE_KEY:''}, {PROJECTS_NOTIFY_TO:'a@example.org, b@example.org'},
    {PROJECTS_INBOUND_DOMAIN:'example.org?query'}, {PROJECTS_OWNER:'owner'}
  ]) assert.equal(settings({...env, ...invalid}), null);
});

test('request and action endpoints reject foreign origins and unsupported methods before I/O', async t => {
  configure(t);
  const fetch = t.mock.method(globalThis,'fetch',() => assert.fail('unexpected upstream request'));
  for (const action of ['request','approve','deny','enter']) {
    for (const origin of [undefined, 'null', 'https://other.example']) {
      const res = await call('POST','/projects/'+action,{...applicant, token},{origin});
      assert.equal(res.status,403);
      assert.equal(res.headers['set-cookie'],undefined);
    }
  }
  const response = await call('PUT','/projects/request');
  assert.equal(response.status,405);
  assert.equal(response.headers.allow,'GET, POST');
  assert.equal(fetch.mock.callCount(),0);
});

test('form fields must be compact plain text, including when parsed by Vercel', async t => {
  configure(t);
  const fetch = t.mock.method(globalThis,'fetch',() => assert.fail('unexpected request'));
  for (const body of [
    {...applicant,name:['Guest']}, {...applicant,email:[applicant.email]},
    {...applicant,name:'   '}, {...applicant,name:'x'.repeat(101)},
    {...applicant,organization:'Y'.repeat(101)}, {...applicant,organization:{name:'Org'}},
    {...applicant,other:'あ'.repeat(2800)},
    {...applicant,organization:'名古屋\n営業部'}, {...applicant,name:'name\u202e'},
    'name=Guest&name=Guest&email=guest%40example.org',
    'name=Guest%0D%0A&email=guest%40example.org', null, [applicant]
  ]) assert.equal((await call('POST','/projects/request',body)).status,400);
  assert.equal((await call('POST','/projects/approve',{token:[token]})).status,410);
  assert.equal((await call('POST','/projects/request',applicant,{'content-length':'8193'})).status,413);
  assert.equal((await call('POST','/projects/request',applicant,{'content-type':'text/plain'})).status,415);
  assert.equal(fetch.mock.callCount(),0);
  for (const email of ['user@example','guest@@example.org','a@example.org,me','<g@example.org>',
    'guest@example..org','a@-example.org','guest@example.org\n', 'a'.repeat(65)+'@example.org']) {
    assert.equal(validEmail(email),false);
  }
  assert.equal(validEmail('user+projects@a.example.org'),true);
});

test('normal form posts deliver one escaped notification and do not follow upstream redirects', async t => {
  configure(t,{PROJECTS_NOTIFY_TO:'notify@example.org'});
  const requests = [];
  t.mock.method(globalThis,'fetch', async (url, opts) => {
    requests.push({url,opts,body:JSON.parse(opts.body)});
    return Response.json(url.endsWith('/emails') ? {} : 'created');
  });
  const body = new URLSearchParams({name:'<Guest & Co.>', email:' USER+1@Example.org ', organization:'企画'}).toString();
  assert.equal((await call('POST','/projects/request',body,{'content-type':'application/x-www-form-urlencoded; charset=UTF-8'})).status,200);
  assert.equal(requests.length,2);
  const [db,mail] = requests;
  assert.deepEqual(mail.body.to,['notify@example.org']);
  assert.equal(db.body.recipient,'user+1@example.org');
  assert.match(db.body.digest,/^[a-f0-9]{64}$/);
  assert.equal(mail.opts.headers['Idempotency-Key'],db.body.digest);
  assert.match(mail.body.html,/&lt;Guest &amp; Co\.&gt;（企画）/);
  assert.doesNotMatch(mail.body.html,/<Guest/);
  for (const {opts} of requests) {
    assert.equal(opts.redirect,'error');
    assert.ok(opts.signal instanceof AbortSignal);
  }
});

test('failed notification only removes its pending request, without leaking credentials', async t => {
  configure(t);
  const log = t.mock.method(console,'error',()=>{});
  const requests = [];
  t.mock.method(globalThis,'fetch',async (url,opts) => {
    requests.push({url,opts});
    if (url.endsWith('/emails')) return new Response('sensitive details',{status:502});
    return Response.json(opts.method === 'DELETE' ? [{id}] : 'created');
  });
  const result = await call('POST','/projects/request',applicant);
  assert.equal(result.status,503);
  assert.equal(requests.length,4);
  assert.deepEqual(requests[1].opts.headers,requests[2].opts.headers);
  assert.equal(requests[1].opts.body,requests[2].opts.body);
  const cleanup = new URL(requests[3].url).searchParams;
  assert.equal(cleanup.get('approval_hash'),'eq.'+JSON.parse(requests[0].opts.body).digest);
  assert.equal(cleanup.get('approved_at'),'is.null');
  assert.equal(requests[3].opts.method,'DELETE');
  assert.doesNotMatch(result.text+JSON.stringify(log.mock.calls.map(c=>c.arguments)),/guest@example|sensitive details|Bearer |[a-f0-9]{64}/);
});

test('duplicate requests stay private and overload does not send mail', async t => {
  configure(t);
  t.mock.method(console,'error',()=>{});
  const values = ['duplicate','busy'];
  const fetch = t.mock.method(globalThis,'fetch',async () => Response.json(values.shift()));
  const duplicate = await call('POST','/projects/request',applicant);
  assert.equal(duplicate.status,200);
  assert.match(duplicate.text,/申請を受け付けました/);
  const busy = await call('POST','/projects/request',applicant);
  assert.equal(busy.status,429);
  assert.equal(busy.headers['retry-after'],'60');
  assert.equal(fetch.mock.callCount(),2);
});

test('a lost registration response cleans up only that attempt',async t => {
  configure(t);
  t.mock.method(console,'error',()=>{});
  const calls = [];
  t.mock.method(globalThis,'fetch',async (url,opts) => {
    calls.push({url,opts});
    return opts.method === 'DELETE' ? Response.json([{id}]) : new Response('incomplete');
  });
  assert.equal((await call('POST','/projects/request',applicant)).status,503);
  assert.equal(calls.length,2);
  const digest = JSON.parse(calls[0].opts.body).digest;
  const params = new URL(calls[1].url).searchParams;
  assert.equal(params.get('approval_hash'),'eq.'+digest);
  assert.equal(params.get('approved_at'),'is.null');
});

test('a mail retry keeps its idempotency key and an accepted request survives a closed response body',async t => {
  configure(t);
  const deliveries = [];
  t.mock.method(globalThis,'fetch',async (url,opts) => {
    if (url.includes('/rpc/')) return Response.json('created');
    assert.equal(url,'https://api.resend.com/emails');
    deliveries.push(opts);
    if (deliveries.length === 1) throw new TypeError('Network error');
    return new Response(new ReadableStream({cancel(){ throw new Error('Connection closed'); }}));
  });
  assert.equal((await call('POST','/projects/request',applicant)).status,200);
  assert.equal(deliveries.length,2);
  assert.deepEqual(deliveries[0].headers,deliveries[1].headers);
  assert.equal(deliveries[0].body,deliveries[1].body);
});

test('only a positive boolean from the database can issue a session', async t => {
  const env = configure(t);
  const invite = sealed(env.PROJECTS_SECRET,'invite',id);
  let outcome;
  const fetch = t.mock.method(globalThis,'fetch',async () => Response.json(outcome));
  for (outcome of [null, [], {}, 'false', 1, false]) {
    const res = await call('POST','/projects/enter',{token:invite});
    assert.equal(res.status,410);
    assert.equal(res.headers['set-cookie'],undefined);
  }
  for (const malformed of [invite+'.extra',[invite],null,cookie(),'x'.repeat(1000)]) {
    assert.equal((await call('POST','/projects/enter',{token:malformed})).status,410);
  }
  assert.equal(fetch.mock.callCount(),6);
  outcome = true;
  const accepted = await call('POST','/projects/enter',{token:invite});
  assert.equal(accepted.status,303);
  assert.equal(accepted.headers.location,'/projects');
  assert.match(accepted.headers['set-cookie'],/^__Host-projects=[^;]+; Max-Age=86400; Path=\/; Secure; HttpOnly; SameSite=Lax$/);
  assert.equal(sessionActive(env.PROJECTS_SECRET,cookie(101),100),true);
  assert.equal(sessionActive(env.PROJECTS_SECRET,cookie(100),100),false);
  assert.equal(unseal(env.PROJECTS_SECRET,'session',invite),null);
});

test('bad approval data cannot issue invitations', async t => {
  configure(t);
  t.mock.method(console,'error',()=>{});
  let value;
  t.mock.method(globalThis,'fetch',async () => Response.json(value));
  const row = {id, approved_at:new Date().toISOString(), email:applicant.email};
  for (value of [null, {}, [row,row], [{...row,id:'x'}], [{...row,email:'x'}], [{...row,approved_at:'invalid'}]]) {
    const res = await call('POST','/projects/approve',{token});
    assert.equal(res.status,503);
    assert.doesNotMatch(res.text,/enter\?token=/);
  }
});

test('approval pages are non-cacheable, restricted to same-origin forms and non-mutating', async t => {
  configure(t);
  const fetch = t.mock.method(globalThis,'fetch',() => assert.fail('GET must not make a decision'));
  for (const action of ['approve','deny']) {
    const {headers,status,text} = await call('GET','/projects/'+action+'?token='+token);
    assert.equal(status,200);
    assert.match(text,/input type="hidden" name="token"/);
    assert.equal(headers['cache-control'],'private, no-store');
    assert.equal(headers['referrer-policy'],'strict-origin');
    assert.equal(headers['x-frame-options'],'DENY');
    assert.equal(headers['cross-origin-resource-policy'],'same-origin');
    assert.equal(headers['x-content-type-options'],'nosniff');
    assert.match(headers['content-security-policy'],/form-action 'self'; frame-ancestors 'none'/);
  }
  assert.equal(fetch.mock.callCount(),0);
});

test('catalog ignores malformed media and the gallery emits only safe links', () => {
  const data = catalog([null, false, {title:'<Title>', thumbnail:'media/cover.png',
    media:[null,{path:'media/test.mp4'},{path:'unpublished.txt'}],
    links:['https://user:pass@example.org/', 'https://example.org/a\nb','https://example.org/path']},
    {media:'invalid'}]);
  assert.deepEqual([...data.covers],['media/cover.png']);
  assert.deepEqual([...data.details],['media/test.mp4']);
  const html = gallery(data.projects);
  assert.match(html,/&lt;Title&gt;/);
  assert.match(html,/https:\/\/example.org\/path/);
  assert.doesNotMatch(html,/user:pass|unpublished|example.org\/a/);
  assert.throws(() => catalog({}),TypeError);
  assert.throws(() => catalog(Array(1025).fill({})),RangeError);
  assert.throws(() => gallery([{description:'&'.repeat(850000)}]),RangeError);
});
