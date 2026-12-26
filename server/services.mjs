import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

export const uuidPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
export const tokenDigest = token => createHash('sha256').update(token).digest('hex');

function originOf(value) {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return null;
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
  return url.origin;
}

function validDomain(domain) {
  return domain.length <= 253 && domain.includes('.') &&
    domain.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part));
}

export function validEmail(email) {
  if (typeof email !== 'string' || email.length > 254) return false;
  const [local, domain, extra] = email.split('@');
  return extra === undefined && !!domain && local.length <= 64 &&
    /^[a-z0-9.!#$%&'*+/=?^_\x60{}|~-]+$/i.test(local) &&
    !local.startsWith('.') && !local.endsWith('.') && !local.includes('..') && validDomain(domain);
}

// Both endpoints use the same trust boundary, including key length and destination checks.
export function settings(env = process.env) {
  const origin = originOf(env.PROJECTS_ORIGIN);
  const db = originOf(env.SUPABASE_URL);
  const key = env.PROJECTS_SECRET;
  const service = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const mailKey = env.RESEND_API_KEY?.trim();
  const from = env.PROJECTS_FROM?.trim();
  const owner = env.PROJECTS_OWNER?.trim();
  const notifyTo = env.PROJECTS_NOTIFY_TO?.trim();
  const domain = env.PROJECTS_INBOUND_DOMAIN?.trim().toLowerCase();
  const webhookSecret = env.RESEND_WEBHOOK_SECRET?.trim();
  if (!origin || !db || !key || key.trim().length < 32 || !service || !mailKey ||
      !from || /[\r\n]/.test(from) || !validEmail(owner) ||
      (notifyTo && !validEmail(notifyTo)) || (domain && !validDomain(domain))) return null;
  return {origin, db, key, service, mailKey, from, owner, notifyTo, domain, webhookSecret};
}

export class BodyTooLarge extends Error {}

export async function readLimited(response, limit) {
  const length = response.headers.get('content-length');
  if (Number(length) > limit) {
    await response.body?.cancel().catch(() => {});
    throw new BodyTooLarge();
  }
  // For an uncompressed object of known length, fill one buffer directly.
  // A compressed Content-Length does not describe the decoded fetch stream.
  const output = !response.headers.has('content-encoding') && /^\d+$/.test(length)
    ? Buffer.alloc(Number(length)) : null;
  const chunks = [];
  let total = 0;
  if (response.body) {
    for await (const chunk of response.body) {
      if (total + chunk.byteLength > limit) throw new BodyTooLarge();
      if (output) output.set(chunk, total);
      else chunks.push(chunk);
      total += chunk.byteLength;
    }
  }
  if (output && total !== output.length) throw new Error('Truncated response');
  return output ?? Buffer.concat(chunks, total);
}

async function checked(url, options) {
  const response = await fetch(url, {...options, redirect:'error', signal:AbortSignal.timeout(10_000)});
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    const error = new Error('Upstream request failed');
    error.status = response.status;
    throw error;
  }
  return response;
}

async function json(response) {
  return JSON.parse((await readLimited(response, 16 * 1024)).toString('utf8'));
}

export function services({db, service, mailKey, from}) {
  const headers = {apikey:service, Authorization:'Bearer '+service};
  const storage = db+'/storage/v1/object/authenticated/projects/';

  async function rpc(name, args) {
    return json(await checked(db+'/rest/v1/rpc/'+name, {
      method:'POST', headers:{...headers, 'Content-Type':'application/json'},
      body:JSON.stringify(args)
    }));
  }

  async function approve(digest) {
    const rows = await rpc('approve_project_request', {digest});
    if (!Array.isArray(rows) || rows.length > 1) throw new Error('Unexpected approval response');
    if (!rows.length) return null;
    const row = rows[0];
    if (typeof row?.id !== 'string' || !uuidPattern.test(row.id) || !validEmail(row.email) ||
        typeof row.approved_at !== 'string' || !Number.isFinite(Date.parse(row.approved_at))) {
      throw new Error('Invalid approval response');
    }
    return row;
  }

  async function removePending(digest) {
    const cutoff = new Date(Date.now() - 7 * 86400_000).toISOString();
    const query = new URLSearchParams({approval_hash:'eq.'+digest, approved_at:'is.null',
      requested_at:'gt.'+cutoff, select:'id'});
    const response = await checked(db+'/rest/v1/project_requests?'+query, {
      method:'DELETE', headers:{...headers, Prefer:'return=representation'}
    });
    const rows = await json(response);
    if (!Array.isArray(rows) || rows.length > 1) throw new Error('Unexpected deletion response');
    return rows.length === 1;
  }

  async function send(to, subject, text, id, html) {
    const options = {
      method:'POST', headers:{Authorization:'Bearer '+mailKey, 'Content-Type':'application/json',
        'Idempotency-Key':id}, body:JSON.stringify({from, to:[to], subject, text, html})
    };
    // Retry only mail, with the same idempotency key and payload. An invitation
    // claim must never be repeated after an ambiguous response.
    const deliver = () => checked('https://api.resend.com/emails', options);
    const response = await deliver().catch(async error => {
      if (error.status && error.status < 500) throw error;
      await delay(150);
      return deliver();
    });
    // A successful acceptance remains valid even if the response stream closes.
    await response.body?.cancel().catch(() => {});
  }

  function object(path, {range, signal} = {}) {
    return fetch(storage+path, {
      headers:range ? {...headers, Range:range} : headers,
      signal:signal ?? AbortSignal.timeout(15_000), redirect:'error'
    });
  }

  return {rpc, approve, removePending, send, object, storage};
}
