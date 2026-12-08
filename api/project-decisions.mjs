import standardwebhooks from 'standardwebhooks';
import { createHash } from 'node:crypto';
import { invitation } from '../server/decision-mail.mjs';

export const config = { api: { bodyParser: false } };

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const { RESEND_WEBHOOK_SECRET:secret, PROJECTS_INBOUND_DOMAIN:domain, PROJECTS_OWNER:owner,
    SUPABASE_URL:db, SUPABASE_SERVICE_ROLE_KEY:service, PROJECTS_ORIGIN:origin,
    PROJECTS_SECRET:key, RESEND_API_KEY:mailKey, PROJECTS_FROM:from } = process.env;
  if (!secret || !domain) return res.status(503).end();
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += Buffer.byteLength(chunk);
    if (size > 256 * 1024) return res.status(413).end();
    chunks.push(Buffer.from(chunk));
  }
  let event;
  try {
    event = new standardwebhooks.Webhook(secret).verify(Buffer.concat(chunks),{
      'webhook-id': req.headers['svix-id'],
      'webhook-timestamp': req.headers['svix-timestamp'],
      'webhook-signature': req.headers['svix-signature']
    });
  } catch {
    return res.status(401).end();
  }
  if (event.type !== 'email.received') return res.status(204).end();
  const { subject, from:sender, to } = event.data;
  const address = (/<([^<>]+)>$/.exec(sender)?.[1] ?? sender).trim().toLowerCase();
  const match = /^Projects (許可|拒否) ([A-Za-z0-9_-]{43})$/.exec(subject);
  if (!match || address !== owner.toLowerCase() || !to.some(a=>a.toLowerCase()==='projects@'+domain)) return res.status(204).end();
  const digest = createHash('sha256').update(match[2]).digest('hex');
  const headers = { apikey:service, Authorization:'Bearer '+service, 'Content-Type':'application/json' };
  if (match[1] === '拒否') {
    // Only a pending request can be denied; a repeated delivery is a no-op.
    const result = await fetch(db+'/rest/v1/project_requests?approval_hash=eq.'+digest+'&approved_at=is.null',{method:'DELETE',headers});
    return res.status(result.ok ? 204 : 502).end();
  }
  const result = await fetch(db+'/rest/v1/rpc/approve_project_request',{method:'POST',headers,body:JSON.stringify({digest})});
  if (!result.ok) return res.status(502).end();
  const [request] = await result.json();
  if (!request) return res.status(204).end();
  const sent = await fetch('https://api.resend.com/emails',{method:'POST',headers:{
    Authorization:'Bearer '+mailKey,'Content-Type':'application/json','Idempotency-Key':'decision-'+request.id
  },body:JSON.stringify({from,to:[owner],subject:'Projects 閲覧許可：Muse 送信用のご案内',
    text:'Muse から以下の内容を送信してください。\n\n宛先：'+request.email+'\n件名：Projects の閲覧が承認されました\n\n'+invitation(origin,key,request)})});
  return res.status(sent.ok ? 204 : 502).end();
}
