import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { EventEmitter } from 'node:events';
import sharp from 'sharp';
import { call, configure, cookie } from './helpers.mjs';
import { loadCatalog } from '../server/catalog.mjs';
import { loadCatalog as otherInstance } from '../server/catalog.mjs?gallery';
import { gallery } from '../server/projects.mjs';
import { serveMedia } from '../server/media.mjs';
import { BodyTooLarge, readLimited } from '../server/services.mjs';
import { PreviewCache } from '../server/previews.mjs';

const media = (file, params = '', headers = {}) =>
  call('GET','/projects/media?file='+encodeURIComponent(file)+params,{}, {cookie:cookie(), ...headers});
function storage(t, host, projects, asset) {
  configure(t,{SUPABASE_URL:'https://'+host+'.example'});
  const calls = [];
  t.mock.method(globalThis,'fetch',async (url,opts) => {
    const path = url.split('/authenticated/projects/')[1];
    calls.push({path,opts});
    if (path === 'projects.json') return Response.json(projects);
    return asset(path,opts);
  });
  return calls;
}

test('authentication and the publication allowlist precede storage reads, even for cached photos',async t => {
  const jpg = await sharp({create:{width:4,height:4,channels:3,background:'blue'}}).jpeg().toBuffer();
  const projects = [{thumbnail:'media/cover.jpg',media:[{path:'media/photo.jpg'}]}];
  const calls = storage(t,'allowlist',projects,()=>new Response(jpg));
  const path = 'media/cover.jpg';
  for (const value of ['',cookie(100),'__Host-projects=invalid']) {
    assert.equal((await media(path,'&size=thumb',{cookie:value})).status,403);
  }
  assert.equal((await call('POST','/projects/media?action=request',{name:'Guest',email:'guest@example.org'})).status,405);
  assert.equal((await media('other/file.jpg','&size=thumb')).status,404);
  assert.equal(calls.length,0);
  for (const [file,variant] of [[path,''],[path,'&size=detail'],['media/photo.jpg','&size=thumb'],
    ['media/photo.jpg','&size=other'],['media/photo.jpg',''],['media/unpublished.mp4','']]) {
    assert.equal((await media(file,variant)).status,404);
  }
  assert.deepEqual(calls.map(c=>c.path),['projects.json']);
  assert.equal((await media(path,'&size=thumb')).status,200);
  assert.equal((await media(path,'&size=thumb',{cookie:''})).status,403);
  projects.length = 0;
  await call('GET','/projects',{}, {cookie:cookie()});
  assert.equal((await media(path,'&size=thumb')).status,404);
  assert.deepEqual(calls.map(c=>c.path),['projects.json',path,'projects.json']);
});

test('parallel thumbnail requests share work, sizes stay bounded, metadata is stripped', async t => {
  const input = await sharp({create:{width:1700,height:850,channels:3,background:'#99aabb'}})
    .withExif({IFD0:{Artist:'fixture'}}).jpeg().toBuffer();
  assert.ok((await sharp(input).metadata()).exif);
  const path = 'media/large.jpeg';
  const calls = storage(t,'resize',[{media:[{path}]}],()=>new Response(input));
  const results = await Promise.all(Array.from({length:12},()=>media(path,'&size=thumb&w=480')));
  for (const result of results) {
    assert.equal(result.status,200);
    assert.equal(result.headers['content-type'],'image/webp');
    assert.equal(result.headers['cache-control'],'private, no-store');
    assert.equal(result.headers['content-length'],result.buffer.length);
    assert.deepEqual(result.buffer,results[0].buffer);
  }
  assert.deepEqual(calls.map(c=>c.path),['projects.json',path]);
  const meta = await sharp(results[0].buffer).metadata();
  assert.deepEqual([meta.width,meta.height,meta.format,meta.exif],[480,240,'webp',undefined]);
  const detail = await media(path,'&size=detail&w=20');
  assert.equal((await sharp(detail.buffer).metadata()).width,1440);
  const fallback = await media(path,'&size=thumb&w=40000');
  assert.equal((await sharp(fallback.buffer).metadata()).width,800);
  await media(path,'&size=thumb&w=800');
  assert.equal(calls.length,4);
});

test('direct media links retain authentication and redirect to the read-only handler',async t => {
  configure(t);
  const path = '/projects?action=media&file=media%2Fcover.jpg&size=thumb';
  assert.equal((await call('GET',path)).status,403);
  const res = await call('GET',path,{}, {cookie:cookie()});
  assert.equal(res.status,307);
  assert.equal(res.headers.location,'/projects/media?file=media%2Fcover.jpg&size=thumb');
});

test('animated GIF thumbnails preserve timing, and the detail GIF streams unchanged', async t => {
  const input = await sharp(Buffer.concat([Buffer.alloc(18,0),Buffer.alloc(18,255)]),{
    raw:{width:3,height:4,channels:3,pageHeight:2}
  }).gif({delay:[100,150],loop:0}).toBuffer();
  const path = 'media/animated.gif';
  storage(t,'animation',[{media:[{path}]}],()=>new Response(input,{headers:{'Content-Type':'application/octet-stream'}}));
  const thumb = await media(path,'&size=thumb');
  const meta = await sharp(thumb.buffer,{animated:true}).metadata();
  assert.deepEqual([meta.format,meta.pages,meta.delay,meta.loop],['webp',2,[100,150],0]);
  const detail = await media(path);
  assert.equal(detail.headers['content-type'],'image/gif');
  assert.deepEqual(detail.buffer,input);
});

test('media reads only relay valid single byte ranges and use safe response headers',async t => {
  const path = 'media/demo.mp4';
  const calls = storage(t,'ranges',[{media:[{path}]}],(file,options) => {
    if (options.headers.Range === 'bytes=30-') {
      return new Response(null,{status:416,headers:{'Content-Range':'bytes */10'}});
    }
    return new Response('3456',{status:206,headers:{
      'Content-Range':'bytes 3-6/10','Accept-Ranges':'bytes','Content-Length':'4',
      'Content-Type':'text/html','Set-Cookie':'unexpected=1','Cache-Control':'public'
    }});
  });
  const result = await media(path,'',{range:'bytes=3-6'});
  assert.equal(result.status,206);
  assert.equal(result.text,'3456');
  assert.equal(calls[1].opts.headers.Range,'bytes=3-6');
  assert.equal(calls[1].opts.redirect,'error');
  assert.equal(result.headers['content-type'],'video/mp4');
  assert.equal(result.headers['content-length'],'4');
  assert.equal(result.headers['accept-ranges'],'bytes');
  assert.equal(result.headers['content-range'],'bytes 3-6/10');
  assert.equal(result.headers['set-cookie'],undefined);
  assert.match(result.headers['content-security-policy'],/sandbox/);
  assert.equal(result.headers['cache-control'],'private, no-store');
  const invalid = await media(path,'',{range:'bytes=30-'});
  assert.equal(invalid.status,416);
  assert.equal(invalid.headers['content-range'],'bytes */10');
  for (const range of ['items=0-1','bytes=-','bytes=-0','bytes=5-1','bytes=1-2,3-4']) {
    assert.equal((await media(path,'',{range})).status,416);
  }
  assert.equal(calls.length,3);
});

test('invalid or oversized preview data is not reflected or cached', async t => {
  const path = 'media/input.jpg';
  const payloads = [
    new Response('<b>unexpected</b>',{headers:{'content-type':'text/html'}}),
    new Response(Buffer.from([255,216,255,10,2])),
    new Response('too large',{headers:{'content-length':String(25*1024*1024)}}),
    new Response(null,{status:404}),new Response(null,{status:500})
  ];
  storage(t,'broken',[{media:[{path}]}],()=>payloads.shift());
  for (const status of [415,415,413,404,502]) {
    const result = await media(path,'&size=thumb');
    assert.equal(result.status,status);
    assert.doesNotMatch(result.text,/unexpected|too large/);
  }
  await assert.rejects(readLimited(new Response('123456'),5),BodyTooLarge);
});

test('manifest errors fail closed and do not poison later requests', async () => {
  const pending = [Response.json([{thumbnail:'media/p.png'}]),new Response(null,{status:503}),Response.json([])];
  const api = {storage:'changes/',object:()=>pending.shift()};
  assert.equal((await loadCatalog(api)).covers.size,1);
  await assert.rejects(loadCatalog(api,{refresh:true}));
  assert.equal((await loadCatalog(api)).covers.size,0);
});

test('bounded reads check declared lengths, streamed bytes and decompression independently', async () => {
  const declared = n => ({headers:{'content-length':String(n)}});
  const chunks = () => new ReadableStream({start(controller) {
    controller.enqueue(Buffer.from('abc'));
    controller.enqueue(Buffer.from('def'));
    controller.close();
  }});
  assert.equal((await readLimited(new Response(chunks(),declared(6)),6)).toString(),'abcdef');
  await assert.rejects(readLimited(new Response(chunks(),declared(7)),10),/Truncated/);
  await assert.rejects(readLimited(new Response(chunks(),declared(5)),10),RangeError);
  await assert.rejects(readLimited(new Response(chunks()),5),BodyTooLarge);
  const decoded = new Response(chunks(),{headers:{'content-length':'3','content-encoding':'gzip'}});
  assert.equal((await readLimited(decoded,6)).toString(),'abcdef');
});

test('new gallery versions refresh a different media instance without trusting client-supplied paths', async () => {
  let path = 'media/old.mp4';
  let reads = 0;
  const api = {storage:'published/', object:() => {
    reads++;
    return Response.json([{media:[{path}]}]);
  }};
  const old = await loadCatalog(api);
  path = 'media/new.mp4';
  const {projects, version} = await otherInstance(api,{refresh:true});
  const html = gallery(projects,version);
  assert.match(html,/<video autoplay[^>]*loading="lazy"/);
  assert.ok(html.includes('/projects/media?v='+version+'&amp;file=media%2Fnew.mp4'));
  assert.notEqual(old.version,version);
  const updated = await Promise.all(Array.from({length:5},()=>loadCatalog(api,{version})));
  assert.ok(updated.every(c=>c.details.has(path) && !c.details.has('media/old.mp4')));
  assert.equal(reads,3);
  for (const stale of [old.version, 'a'.repeat(16), 'b'.repeat(16)]) {
    assert.equal((await loadCatalog(api,{version:stale})).version,version);
  }
  assert.equal(reads,4);
});

test('cache evicts least recently used previews by bytes and drops failed jobs', async () => {
  const cache = new PreviewCache(4);
  let reads = 0;
  const load = async () => { reads++; return Buffer.alloc(2); };
  for (const key of ['a','b','a','c','a']) await cache.get(key,60_000,load);
  assert.equal(reads,3);
  await cache.get('b',60_000,load);
  assert.equal(reads,4);
  await assert.rejects(cache.get('failed',60_000,async()=>{throw new Error('temporary');}));
  await cache.get('failed',60_000,load);
  await cache.get('short',0,load);
  await cache.get('short',0,load);
  assert.equal(reads,7);
});

test('concurrent preview work is bounded and expired or abandoned jobs never start', async () => {
  const cache = new PreviewCache(1000,20);
  let running = 0;
  let peak = 0;
  let release;
  const gate = new Promise(resolve => {release = resolve;});
  async function load() {
    peak = Math.max(peak,++running);
    await gate;
    running--;
    return Buffer.alloc(1);
  }
  const first = cache.get('a',1000,load);
  const second = cache.get('b',1000,load);
  const controller = new AbortController();
  const skip = cache.get('c',1000,()=>assert.fail('cancelled job started'),controller.signal);
  controller.abort();
  await assert.rejects(skip,{name:'AbortError'});
  const timeout = cache.get('d',1000,()=>assert.fail('expired job started'));
  await Promise.all([assert.rejects(timeout,{name:'TimeoutError'}),delay(30)]);
  const third = cache.get('e',1000,load);
  release();
  await Promise.all([first,second,third]);
  assert.equal(peak,2);
  assert.equal(running,0);
});

test('one cancelled viewer does not cancel another viewer’s preview', async () => {
  const cache = new PreviewCache();
  const first = new AbortController();
  const second = new AbortController();
  let calls = 0;
  async function load(signal) {
    calls++;
    await delay(5);
    signal.throwIfAborted();
    return Buffer.from('ok');
  }
  const a = cache.get('shared',1000,load,first.signal);
  const b = cache.get('shared',1000,load,second.signal);
  first.abort();
  assert.deepEqual(await Promise.all([a,b]),[Buffer.from('ok'),Buffer.from('ok')]);
  assert.equal(calls,1);
});

test('disconnect during a catalog lookup does not start private media downloads',async () => {
  const res = new EventEmitter();
  const api = {storage:'disconnect/', object(file) {
    assert.equal(file,'projects.json');
    res.emit('close');
    return Response.json([{media:[{path:'media/demo.mp4'}]}]);
  }};
  await serveMedia(api,new URLSearchParams('file=media/demo.mp4'),{headers:{}},res);
  assert.equal(res.listenerCount('close'),0);
});
