import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import handler from '../api/projects.mjs';
import { gallery, safePath, sessionActive, shuffle } from '../server/projects.mjs';

test('approval, single-use entry, private gallery and deadlines', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('create role anon; create role authenticated; create role service_role; create schema storage; create table storage.buckets(id text,name text,public boolean)');
  await db.exec(await readFile(new URL('../server/schema.sql',import.meta.url),'utf8'));
  const origin = 'https://test.example';
  Object.assign(process.env,{PROJECTS_ORIGIN:origin,PROJECTS_SECRET:'k'.repeat(32),SUPABASE_URL:'https://db.example',SUPABASE_SERVICE_ROLE_KEY:'service',RESEND_API_KEY:'mail',PROJECTS_FROM:'from@example.org',PROJECTS_OWNER:'owner@example.org'});
  const messages = [];
  const nativeFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = nativeFetch; });
  globalThis.fetch = async (url,opts) => {
    if (url.endsWith('/emails')) {
      messages.push(JSON.parse(opts.body));
      return Response.json({});
    }
    if (url.endsWith('/projects.json')) return Response.json([{title:'Test project',media:[{path:'media/test.gif'}]}]);
    const rpc = url.split('/rpc/')[1];
    assert.ok(['request_projects','approve_project_request','consume_project_invite'].includes(rpc));
    const args = Object.values(JSON.parse(opts.body));
    const sql = 'select * from public.'+rpc+'('+args.map((_,i)=>'$'+(i+1)).join(',')+')';
    const {rows} = await db.query(sql,args);
    return Response.json(rpc === 'approve_project_request' ? rows : rows[0][rpc]);
  };
  async function call(method,action,body={},cookie='') {
    const url = new URL(action,'https://test.example');
    const req = {url:url.pathname+url.search,query:{action:url.pathname.split('/')[2]},method,headers:{origin,cookie},body};
    const res = {headers:{},setHeader(k,v){this.headers[k]=v},writeHead(s,h){this.statusCode=s;Object.assign(this.headers,h)},end(s){this.text=s}};
    await handler(req,res);
    return res;
  }
  const applicant = {email:'guest@example.org',name:'Guest'};
  assert.equal((await call('GET','/projects/media?file=media/test.gif')).statusCode,403);
  await call('POST','/projects/request',applicant);
  await call('POST','/projects/request',applicant);
  assert.equal(messages.length,1);
  assert.deepEqual(messages[0].to,['owner@example.org']);
  const token = messages[0].text.split('token=')[1];
  await call('GET','/projects/approve?token='+token);
  assert.equal(messages.length,1);
  await call('POST','/projects/approve',{token});
  assert.deepEqual(messages[1].to,[applicant.email]);
  const invite = messages[1].text.split('token=')[1];
  assert.equal((await call('GET','/projects/enter?token='+invite)).statusCode,200);
  await db.exec("update project_requests set approved_at = now() - interval '3 hours'");
  assert.equal((await call('POST','/projects/enter',{token:invite})).statusCode,410);
  await db.exec("update project_requests set approved_at = now() - interval '2 hours 59 minutes'");
  const entry = await call('POST','/projects/enter',{token:invite});
  assert.equal(entry.statusCode,303);
  const cookie = entry.headers['Set-Cookie'];
  assert.match(cookie,/Max-Age=86400/);
  assert.equal((await call('POST','/projects/enter',{token:invite})).statusCode,410);
  const galleryHtml = (await call('GET','/projects',{},cookie)).text;
  const requestHtml = (await call('GET','/projects')).text;
  assert.match(galleryHtml,/Test project/);
  assert.doesNotMatch(requestHtml,/Test project/);
  for (const html of [requestHtml, galleryHtml]) {
    assert.match(html,/<nav class="site-nav"[^>]*><a href="https:\/\/k-moeto\.github\.io\/">プロフィール<\/a><a href="\/projects" aria-current="page">プロジェクト<\/a><\/nav>/);
  }
  const end = Number(cookie.split('=')[1].split('.')[0]);
  assert.equal(sessionActive(process.env.PROJECTS_SECRET,cookie,end-1),true);
  assert.equal(sessionActive(process.env.PROJECTS_SECRET,cookie,end),false);
});

test('media and project fields render safely, random order preserves items', () => {
  const html = gallery([{title:'<test>',client:'Client',role:'Role',description:'Text',media:[{path:'media/x.gif'},{path:'media/x.mp4'}]}]);
  assert.match(html,/&lt;test&gt;/);
  assert.match(html,/<button[^>]*aria-controls="project-0"/);
  assert.match(html,/<dialog[^>]*id="project-0"[^>]*aria-labelledby="project-0-title"/);
  assert.match(html,/<video controls/);
  assert.match(html,/<img loading/);
  const withCover = gallery([{title:'Cover',thumbnail:'media/cover.webp',media:[{path:'media/clip.mp4'}]}]);
  assert.match(withCover,/<button[^>]*><img[^>]*media%2Fcover.webp[^>]*><\/button>/);
  assert.match(withCover,/<video[^>]*media%2Fclip.mp4/);
  assert.match(gallery([{title:'No media'}]),/<span>No media<\/span>/);
  assert.equal(safePath('media/../projects.json'),false);
  const items = [1,2,3,4];
  assert.deepEqual(shuffle(items).sort(),items);
});

test('thumbnail proportions are limited to the supported project settings', () => {
  for (const ratio of ['4:3', '1:1', '3:4']) {
    assert.ok(gallery([{thumbnailRatio: ratio}]).includes('data-thumbnail-ratio="'+ratio+'"'));
  }
  for (const ratio of [undefined, '16:9', '2:1', {}, '"><script>']) {
    assert.doesNotMatch(gallery([{thumbnailRatio: ratio}]), /data-thumbnail-ratio/);
  }
});
