import standardwebhooks from 'standardwebhooks';
import { invitation } from '../server/decision-mail.mjs';
import { services, settings, tokenDigest } from '../server/services.mjs';

export const config = { api: { bodyParser: false } };
const maxBytes = 256 * 1024;

function rawBody(req) {
  // Vercel's Node helpers may have already consumed the IncomingMessage.
  // They replay the original bytes through data/end events, not its async iterator.
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.once('error', reject);
    req.once('aborted', () => reject(new Error('Incomplete webhook')));
    req.on('data', chunk => {
      if (size > maxBytes) return;
      size += Buffer.byteLength(chunk);
      if (size > maxBytes) {
        chunks.length = 0;
        resolve(null);
        return;
      }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    req.on('end', () => {
      if (size <= maxBytes) resolve(Buffer.concat(chunks, size));
    });
  });
}

function address(value) {
  if (typeof value !== 'string' || /[\r\n]/.test(value)) return null;
  const match = /^(?:[^<>]*<([^<>]+)>|([^<>]+))$/.exec(value.trim());
  return match ? (match[1] ?? match[2]).trim().toLowerCase() : null;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).end();
  }
  const config = settings();
  if (!config?.webhookSecret || !config.domain) return res.status(503).end();
  const {webhookSecret, domain, owner, origin, key} = config;
  if (Number(req.headers['content-length']) > maxBytes) return res.status(413).end();

  let event;
  try {
    // Verify the original bytes. Re-serializing JSON changes the signed message.
    const bytes = await rawBody(req);
    if (bytes === null) return res.status(413).end();
    event = new standardwebhooks.Webhook(webhookSecret).verify(bytes, {
      'webhook-id': req.headers['svix-id'],
      'webhook-timestamp': req.headers['svix-timestamp'],
      'webhook-signature': req.headers['svix-signature']
    });
  } catch {
    return res.status(401).end();
  }

  if (event?.type !== 'email.received') return res.status(204).end();
  const {subject, from, to} = event.data ?? {};
  if (typeof subject !== 'string' || address(from) !== owner.toLowerCase() ||
      !Array.isArray(to) || !to.some(a => address(a) === 'projects@'+domain)) {
    return res.status(204).end();
  }
  const match = /^Projects (許可|拒否) ([A-Za-z0-9_-]{43})$/.exec(subject);
  if (!match) return res.status(204).end();

  const digest = tokenDigest(match[2]);
  const {approve, removePending, send} = services(config);
  try {
    if (match[1] === '拒否') {
      await removePending(digest);
    } else {
      const request = await approve(digest);
      if (request) {
        const text = 'Muse から以下の内容を送信してください。\n\n宛先：'+request.email+
          '\n件名：Projects の閲覧が承認されました\n\n'+invitation(origin, key, request);
        await send(owner, 'Projects 閲覧許可：Muse 送信用のご案内', text, 'decision-'+request.id);
      }
    }
    return res.status(204).end();
  } catch {
    // Let Resend retry. The approval deadline and outgoing idempotency key stay stable.
    return res.status(502).end();
  }
}
