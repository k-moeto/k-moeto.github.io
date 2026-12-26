import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import handler from '../api/projects.mjs';

test('notification goes to PROJECTS_NOTIFY_TO and deny silently removes the pending request', async t => {
  const origin = 'https://test.example';
  Object.assign(process.env, {
    PROJECTS_ORIGIN: origin, PROJECTS_SECRET: 'k'.repeat(32),
    SUPABASE_URL: 'https://db.example', SUPABASE_SERVICE_ROLE_KEY: 'service',
    RESEND_API_KEY: 'mail', PROJECTS_FROM: 'from@example.org',
    PROJECTS_OWNER: 'owner@example.org', PROJECTS_NOTIFY_TO: 'muse@example.org',
  });
  t.after(() => { delete process.env.PROJECTS_NOTIFY_TO; });
  const messages = [];
  const deleted = [];
  const pending = new Map();
  const nativeFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = nativeFetch; });
  globalThis.fetch = async (url, opts = {}) => {
    if (url.endsWith('/emails')) { messages.push(JSON.parse(opts.body)); return Response.json({}); }
    if (url.includes('/rest/v1/project_requests')) {
      assert.equal(opts.method, 'DELETE');
      deleted.push(url);
      const digest = new URL(url).searchParams.get('approval_hash')?.replace('eq.', '');
      assert.equal(opts.headers.Prefer, 'return=representation');
      assert.equal(new URL(url).searchParams.get('select'), 'id');
      assert.match(new URL(url).searchParams.get('requested_at'), /^gt\./);
      if (pending.get(digest) !== 'pending') return Response.json([]);
      pending.delete(digest);
      return Response.json([{id:'00000000-0000-4000-8000-000000000001'}]);
    }
    const rpc = url.split('/rpc/')[1];
    const args = JSON.parse(opts.body);
    if (rpc === 'request_projects') { pending.set(args.digest, 'pending'); return Response.json('created'); }
    if (rpc === 'approve_project_request') {
      if (pending.get(args.digest) !== 'pending') return Response.json([]);
      pending.set(args.digest, 'approved');
      return Response.json([{ id: '00000000-0000-4000-8000-000000000001', email: 'guest@example.org', approved_at: new Date().toISOString() }]);
    }
    throw new Error('unexpected fetch: ' + url);
  };
  async function call(method, action, body = {}) {
    const url = new URL(action, 'https://test.example');
    const req = { url: url.pathname + url.search, query: { action: url.pathname.split('/')[2] }, method, headers: { origin }, body };
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, writeHead(s, h) { this.statusCode = s; Object.assign(this.headers, h); }, end(s) { this.text = s; } };
    await handler(req, res);
    return res;
  }

  // Request 1: notified to Muse, not the owner; denied silently.
  await call('POST', '/projects/request', { email: 'guest@example.org', name: 'Guest', organization: 'Org' });
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0].to, ['muse@example.org']);
  assert.match(messages[0].text, /Guest（Org） <guest@example\.org>/);
  const denyToken = messages[0].text.match(/deny\?token=([A-Za-z0-9_-]{43})/)[1];
  const approveToken = messages[0].text.match(/approve\?token=([A-Za-z0-9_-]{43})/)[1];
  assert.equal(denyToken, approveToken);
  const digest = createHash('sha256').update(denyToken).digest('hex');
  assert.equal(pending.get(digest), 'pending');
  const confirm = await call('GET', '/projects/deny?token=' + denyToken);
  assert.match(confirm.text, /閲覧申請を拒否する/);
  const denied = await call('POST', '/projects/deny', { token: denyToken });
  assert.match(denied.text, /申請を拒否しました/);
  assert.equal(pending.has(digest), false);
  assert.equal(deleted.length, 1);
  assert.equal((await call('POST', '/projects/deny', {token:denyToken})).statusCode, 410);
  // No mail to the applicant, and approval after denial no longer works.
  assert.equal(messages.length, 1);
  const lateApprove = await call('POST', '/projects/approve', { token: approveToken });
  assert.equal(lateApprove.statusCode, 410);

  // Request 2: approval still works through the notified link.
  await call('POST', '/projects/request', { email: 'guest2@example.org', name: 'Guest2' });
  assert.equal(messages.length, 2);
  assert.deepEqual(messages[1].to, ['muse@example.org']);
  const token2 = messages[1].text.match(/approve\?token=([A-Za-z0-9_-]{43})/)[1];
  const approval = await call('POST', '/projects/approve', { token: token2 });
  assert.match(approval.text, /guest@example\.org/);
  assert.match(approval.text, /enter\?token=/);
  assert.equal((await call('POST', '/projects/deny', {token:token2})).statusCode, 410);
  assert.equal(pending.get(createHash('sha256').update(token2).digest('hex')), 'approved');
});
