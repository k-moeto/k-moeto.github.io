import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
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
  await call('POST','/projects/request',{...applicant,organization:'制作部'});
  await call('POST','/projects/request',applicant);
  assert.equal(messages.length,1);
  assert.match(messages[0].text,/Guest（制作部）/);
  assert.deepEqual(messages[0].to,['owner@example.org']);
  const token = messages[0].text.split('token=')[1];
  await call('GET','/projects/approve?token='+token);
  assert.equal(messages.length,1);
  const approval = await call('POST','/projects/approve',{token});
  assert.equal(messages.length,1);
  assert.match(approval.text,/readonly value="guest@example.org"/);
  const invite = approval.text.match(/enter\?token=([^<]+)<\/textarea>/)[1];
  assert.ok((await call('POST','/projects/approve',{token})).text.includes(invite));
  const landing = await call('GET','/projects/enter?token='+invite);
  assert.match(landing.text,/id="project-entry"/);
  assert.doesNotMatch(landing.text,/Projects に入る/);
  await db.exec("update project_requests set approved_at = now() - interval '3 hours'");
  assert.equal((await call('POST','/projects/enter',{token:invite})).statusCode,410);
  await db.exec("update project_requests set approved_at = now() - interval '2 hours 59 minutes'");
  const entry = await call('POST','/projects/enter',{token:invite});
  assert.equal(entry.statusCode,303);
  const cookie = entry.headers['Set-Cookie'];
  assert.match(cookie,/Max-Age=86400/);
  assert.equal((await call('GET','/projects/enter?token='+invite,{},cookie)).headers.Location,'/projects');
  assert.equal((await call('POST','/projects/enter',{token:invite})).statusCode,410);
  const galleryRes = await call('GET','/projects',{},cookie);
  const requestRes = await call('GET','/projects');
  // Native form POSTs need the origin, while URLs containing tokens must stay private.
  assert.equal(requestRes.headers['Referrer-Policy'], 'strict-origin');
  const galleryHtml = galleryRes.text;
  const requestHtml = requestRes.text;
  assert.match(galleryHtml,/Test project/);
  assert.doesNotMatch(requestHtml,/Test project/);
  assert.match(requestRes.headers['Content-Security-Policy'],/default-src 'self'/);
  assert.match(requestHtml,/<p class="access-intro" data-randomize>過去のプロジェクトの閲覧をご希望の方は下記よりお名前とメールアドレスを入力ください。承認後、メールにて閲覧可能なリンクをお送りします。<\/p>/);
  assert.match(requestHtml,/<label><span class="access-label-text" data-randomize>お名前<\/span><input type="text" name="name"/);
  assert.match(requestHtml,/所属（任意）<\/span><input[^>]*name="organization"/);
  assert.match(requestHtml,/<label><span class="access-label-text" data-randomize>メールアドレス<\/span><input[^>]*name="email"/);
  for (const html of [requestHtml, galleryHtml]) {
    assert.match(html,/<title>Projects \| 川西 萌登<\/title>/);
    assert.doesNotMatch(html,/<header>/);
    assert.doesNotMatch(html,/<h1>Projects<\/h1>/);
    assert.match(html,/<nav class="site-nav"[^>]*><a href="https:\/\/k-moeto\.github\.io\/">プロフィール<\/a><span class="site-nav-sep" aria-hidden="true">\/<\/span><a href="\/projects" aria-current="page">プロジェクト<\/a><\/nav>/);
    assert.match(html,/<link rel="stylesheet" href="\/projects\.css\?v=5">/);
    assert.match(html,/<script src="\/main\.js\?v=5" defer><\/script>/);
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
  assert.match(withCover,/cover.webp&amp;size=thumb/);
  for (const width of [480, 800, 1200, 1680]) {
    assert.ok(withCover.includes('w='+width+' '+width+'w'));
  }
  assert.match(withCover,/sizes="auto,/);
  assert.match(withCover,/<video[^>]* data-src="[^"]*media%2Fclip.mp4"/);
  assert.doesNotMatch(withCover,/<video[^>]* src=/);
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

test('main.js randomizes text spans on projects page without profile elements and index.html nav includes separator', async () => {
  const indexHtml = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(indexHtml, /<nav id="projects-nav" class="site-nav"[^>]*>[\s\S]*<a href="\.\/" aria-current="page">プロフィール<\/a>\s*<span class="site-nav-sep" aria-hidden="true">\/<\/span>\s*<a href="https:\/\/k-moeto-portfolio\.vercel\.app\/projects" id="projects-link">プロジェクト<\/a>[\s\S]*<\/nav>/);
  assert.match(indexHtml, /style\.css\?v=4/);
  assert.match(indexHtml, /main\.js\?v=6/);
  assert.doesNotMatch(indexHtml, /<nav[^>]*\bhidden\b/);
  const pending = await readFile(new URL('../projects/index.html', import.meta.url), 'utf8');
  assert.match(pending, /url=https:\/\/k-moeto-portfolio\.vercel\.app\/projects/);

  const mainJs = await readFile(new URL('../main.js', import.meta.url), 'utf8');
  const makeEl = () => ({
    attrs: {},
    classes: new Set(),
    style: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    classList: { add(c) { this._owner.classes.add(c); } },
  });
  const targets = [makeEl(), makeEl(), makeEl()].map(el => { el.classList._owner = el; return el; });
  let listener;
  const context = {
    location: { hostname: 'example.vercel.app' },
    document: {
      addEventListener(event, fn) { if (event === 'DOMContentLoaded') listener = fn; },
      querySelector() { return null; },
      querySelectorAll(selector) { return selector === '[data-randomize]' ? targets : []; }
    }
  };
  vm.runInNewContext(mainJs, context);
  assert.equal(typeof listener, 'function');
  listener();
  for (const el of targets) {
    assert.match(el.attrs['data-tag-open'], /^<[a-z0-9]+>$/);
    assert.match(el.attrs['data-tag-close'], /^<\/[a-z0-9]+>$/);
    assert.ok(el.style.transform.startsWith('rotate('));
    assert.ok(el.classes.size === 1);
  }
});

test('gallery separates legacy years and varies thumbnail sizes', () => {
  const html = gallery([{description:'2024年　作品概要'}, {year:2025, description:'別の作品'}, {description:'2026年'}]);
  assert.match(html, /<dt>year<\/dt><dd>2024<\/dd>/);
  assert.match(html, /<dt>description<\/dt><dd>作品概要<\/dd>/);
  assert.match(html, /<dt>year<\/dt><dd>2025<\/dd>/);
  assert.match(html, /<dt>year<\/dt><dd>2026<\/dd>/);
  assert.equal(new Set(html.match(/data-size="[^"]+"/g)).size, 3);
});

test('related links follow description and empty or unsafe links are omitted', () => {
  const url = 'https://example.org/work?a=1&b=2';
  const html = gallery([{description:'Summary', links:[url, url, 'javascript:alert(1)']}]);
  assert.match(html, /Summary<\/dd><dt>関連リンク<\/dt>/);
  assert.equal(html.match(/href="https:\/\/example.org\/work\?a=1&amp;b=2"/g).length, 1);
  assert.ok(!html.includes('javascript:'));
  assert.ok(!gallery([{links:[]}]).includes('関連リンク'));
});
