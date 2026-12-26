import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdir, copyFile, readFile, writeFile, readdir, rm, mkdtemp } from 'node:fs/promises';
import { gallery } from '../server/projects.mjs';
import { config as mediaConfig } from '../api/project-media.mjs';

const root = new URL('../',import.meta.url);
const contents = path => readFile(new URL(path,root),'utf8');
const assets = ['index.html','main.js','profile.webp','projects-ui.js','projects.css','style.css'];

test('build output includes only required public assets and fails on unrelated files', async t => {
  const fixture = await mkdtemp(join(tmpdir(),'portfolio-build-'));
  t.after(()=>rm(fixture,{recursive:true,force:true}));
  await mkdir(join(fixture,'scripts'));
  for (const path of [...assets,'scripts/build.mjs']) {
    await copyFile(new URL(path,root),join(fixture,path));
  }
  await writeFile(join(fixture,'.env.local'),'local only');
  const run = () => promisify(execFile)(process.execPath,['scripts/build.mjs'],{cwd:fixture});
  await run();
  await run();
  const output = join(fixture,'public');
  assert.deepEqual((await readdir(output)).sort(),assets);
  for (const path of assets) {
    assert.deepEqual(await readFile(join(output,path)),await readFile(new URL(path,root)));
  }
  const extra = join(output,'private.txt');
  await writeFile(extra,'private');
  await assert.rejects(run(),/Unexpected file in public/);
  assert.equal(await readFile(extra,'utf8'),'private');
});

test('the static CSP permits the exact analytics bootstrap and no inline event handlers',async () => {
  const html = await contents('index.html');
  const inline = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const digest = createHash('sha256').update(inline).digest('base64');
  const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.ok(policy.includes("'sha256-"+digest+"'"));
  assert.doesNotMatch(policy,/unsafe-inline|unsafe-eval/);
  assert.doesNotMatch(html,/\son\w+\s*=/i);
  assert.match(await contents('projects/index.html'),/default-src 'none'/);
});

test('only the media route opts into cancellation, before the generic projects rewrite',async () => {
  const {functions,rewrites,headers} = JSON.parse(await contents('vercel.json'));
  assert.deepEqual(functions,{'api/project-media.mjs':{supportsCancellation:true}});
  assert.equal(mediaConfig.supportsResponseStreaming,true);
  assert.ok(rewrites.findIndex(r=>r.source==='/projects/media') < rewrites.findIndex(r=>r.source==='/projects/:action'));
  assert.equal(rewrites.find(r=>r.source==='/projects/media').destination,'/api/project-media');
  assert.ok(headers[0].headers.some(h=>h.key==='X-Content-Type-Options'&&h.value==='nosniff'));
  const html = gallery([{thumbnail:'media/pic.jpg'}]);
  assert.match(html,/src="\/projects-ui\.js\?v=\d+" defer/);
});
