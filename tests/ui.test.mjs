import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const projectScript = await readFile(new URL('../projects-ui.js',import.meta.url),'utf8');
const mainScript = await readFile(new URL('../main.js',import.meta.url),'utf8');

test('opening an invitation in a background tab waits for visibility and submits only once', () => {
  const document = new EventTarget();
  let submitted = 0;
  document.visibilityState = 'hidden';
  document.getElementById = () => ({requestSubmit(){ submitted++; }});
  document.querySelectorAll = () => [];
  vm.runInNewContext(projectScript,{document});
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(submitted,0);
  document.visibilityState = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(submitted,1);
});

test('form tokens are removed from history while the rest of the URL is preserved', () => {
  const document = new EventTarget();
  const profile = {complete:true,naturalWidth:0};
  const history = {state:{page:2},replaceState(state,title,url){ this.url = url; }};
  const location = {href:'https://test.example/projects/approve?token=private&lang=ja#request'};
  document.querySelector = selector => selector === '.profile-img' ? profile :
    selector.startsWith('form input') ? {} : null;
  document.querySelectorAll = () => [];
  vm.runInNewContext(mainScript,{document,location,history,URL});
  document.dispatchEvent(new Event('DOMContentLoaded'));
  assert.equal(history.url.href,'https://test.example/projects/approve?lang=ja#request');
  assert.equal(profile.src,'https://placehold.co/220x220/cccccc/ffffff?text=Photo');
});

test('dialog media starts on demand, retries a failed load on reopen and stops on close', () => {
  const observers = [];
  class IntersectionObserver {
    constructor(callback) {
      this.callback = callback;
      this.targets = new Set();
      observers.push(this);
    }
    observe(target) { this.targets.add(target); }
    unobserve(target) { this.targets.delete(target); }
    disconnect() { this.targets.clear(); }
    show(target) {
      assert.ok(this.targets.has(target));
      this.callback([{target, isIntersecting:true}]);
    }
  }
  const thumb = new EventTarget();
  const dialog = new EventTarget();
  const close = new EventTarget();
  const video = new EventTarget();
  const src = '/projects/media?file=media%2Ftest.mp4';
  Object.assign(video,{
    dataset:{src}, paused:true,
    matches:selector=>selector==='video',
    hasAttribute(key) { return key==='data-src' && this.dataset.src!==undefined; },
    removeAttribute(key) { if (key==='data-src') delete this.dataset.src; else delete this[key]; },
    play() { this.paused = false; return Promise.resolve(); },
    pause() { this.paused = true; }
  });
  const media = {children:[video],querySelectorAll(selector) {
    return selector==='video'||video.hasAttribute('data-src') ? [video] : [];
  }};
  Object.assign(dialog,{
    open:false, dataset:{},
    querySelector:selector=>selector==='.project-close'?close:media,
    showModal(){ this.open = true; },
    close(){ this.open = false; this.dispatchEvent(new Event('close')); }
  });
  thumb.getAttribute = () => 'project-0';
  thumb.focus = () => { thumb.focused = true; };
  const document = {getElementById:id=>id==='project-0'?dialog:null, querySelectorAll:()=>[thumb]};
  vm.runInNewContext(projectScript,{document,IntersectionObserver});
  assert.equal(observers.length,0);
  thumb.dispatchEvent(new Event('click'));
  assert.equal(video.src,undefined);
  observers[1].show(video);
  assert.equal(video.src,src);
  video.dispatchEvent(new Event('error'));
  assert.equal(video.src,undefined);
  assert.equal(video.dataset.src,src);
  assert.ok(observers.every(o=>o.targets.size===0));

  close.dispatchEvent(new Event('click'));
  thumb.dispatchEvent(new Event('click'));
  observers[3].show(video);
  observers[2].show(video);
  assert.equal(video.src,src);
  assert.equal(video.paused,false);
  assert.equal(video.muted,true);
  close.dispatchEvent(new Event('click'));
  assert.equal(video.paused,true);
  assert.equal(thumb.focused,true);
  assert.ok(observers.every(o=>o.targets.size===0));
});
