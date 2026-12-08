import { decisionLinks, invitation } from '../server/decision-mail.mjs';
import { randomBytes, createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { day, escape, sealed, unseal, sessionActive, gallery, shuffle, safePath, thumbnailWidths } from '../server/projects.mjs';

const previews = new Map();
const profile = 'https://k-moeto.github.io/';
const siteNav = '<nav class="site-nav" aria-label="ページ切り替え"><a href="'+profile+'">プロフィール</a><span class="site-nav-sep" aria-hidden="true">/</span><a href="/projects" aria-current="page">プロジェクト</a></nav>';
function requestForm() {
  const items = [
    '<p class="access-intro" data-randomize>過去のプロジェクトの閲覧をご希望の方は下記よりお名前とメールアドレスを入力ください。承認後、メールにて閲覧可能なリンクをお送りします。</p>',
    '<label><span class="access-label-text" data-randomize>お名前</span><input type="text" name="name" autocomplete="name" maxlength="100" required></label>',
    '<label><span class="access-label-text" data-randomize>所属（任意）</span><input type="text" name="organization" autocomplete="organization" maxlength="100"></label>',
    '<label><span class="access-label-text" data-randomize>メールアドレス</span><input type="email" name="email" autocomplete="email" maxlength="254" required></label>',
  ];
  return '<form class="access-form" method="post" action="/projects/request">' + shuffle(items).join('') + '<button class="request-submit">閲覧を申請する <span aria-hidden="true">↗</span></button></form>';
}
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const uuidPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function page(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end('<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Projects | 川西 萌登</title><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Serif+JP:wght@400;700&display=swap"><link rel="stylesheet" href="/style.css?v=4"><link rel="stylesheet" href="/projects.css?v=5"></head><body class="projects-page">'+siteNav+'<main id="main-content">'+body+'</main><script src="/main.js?v=5" defer></script></body></html>');
}
function confirmForm(action, token, label) {
  return '<form class="access-form" method="post" action="/projects/'+action+'"><input type="hidden" name="token" value="'+escape(token)+'"><button>'+label+'</button></form>';
}
async function checked(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error('Upstream request failed ('+response.status+')');
  return response;
}
export default async function handler(req, res) {
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('Referrer-Policy','strict-origin');
  res.setHeader('X-Robots-Tag','noindex, nofollow');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  const params = new URL(req.url,'http://localhost').searchParams;
  const action = req.query?.action || params.get('action') || '';
  const { PROJECTS_ORIGIN: origin, PROJECTS_SECRET: key, SUPABASE_URL: db, SUPABASE_SERVICE_ROLE_KEY: service, RESEND_API_KEY: mailKey, PROJECTS_FROM: from, PROJECTS_OWNER: owner } = process.env;
  const invalid = () => page(res,410,'<p>リンクの期限が切れたか、すでに使用されています。</p><a href="/projects">閲覧を申請する</a>');
  const headers = {apikey:service, Authorization:'Bearer '+service};
  const rpc = async (name, body) => (await checked(db+'/rest/v1/rpc/'+name,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body)})).json();
  const storage = db+'/storage/v1/object/authenticated/projects/';
  const send = (to, subject, text, id, html) => checked('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+mailKey,'Content-Type':'application/json','Idempotency-Key':id},body:JSON.stringify({from,to:[to],subject,text,html})});
  try {
    if (!origin || !key || key.length < 32 || !db || !service || !mailKey || !from || !owner) return page(res,503,'<p>閲覧受付の準備中です。</p>');
    if (req.method === 'POST' && req.headers.origin !== origin) return page(res,403,'<p>申請ページから操作してください。</p>');
    const now = Math.floor(Date.now()/1000);
    const active = sessionActive(key,req.headers.cookie,now);
    if (req.method === 'GET') {
      if (!action) {
        if (!active) return page(res,200,requestForm());
        const manifest = await checked(storage+'projects.json',{headers});
        return page(res,200,gallery(await manifest.json()));
      }
      if (action === 'media') {
        if (!active) return page(res,403,'<p>閲覧には入室が必要です。</p>');
        const path = params.get('file');
        if (!safePath(path)) return page(res,404,'<p>ファイルが見つかりません。</p>');
        const size = params.get('size');
        if (['thumb', 'detail'].includes(size) && (/\.(png|jpe?g|webp|avif)$/i.test(path) || (size === 'thumb' && /\.gif$/i.test(path)))) {
          const thumb = size === 'thumb';
          const requestedWidth = Number(params.get('w'));
          const width = thumb ? (thumbnailWidths.includes(requestedWidth) ? requestedWidth : 800) : 1440;
          const cacheKey = size + '/' + width + '/' + path;
          let result = previews.get(cacheKey);
          if (!result || result.expires < Date.now()) {
            const source = await fetch(storage + path, {headers});
            if (!source.ok) return page(res,404,'<p>画像が見つかりません。</p>');
            const input = Buffer.from(await source.arrayBuffer());
            try {
              const {default: sharp} = await import('sharp');
              const animated = thumb && /\.gif$/i.test(path);
              const image = animated ? sharp(input, {animated: true}) : sharp(input).rotate();
              const buffer = await image.resize({
                width, withoutEnlargement: true
              }).webp({quality: thumb ? 90 : 82, smartSubsample: thumb, effort: animated ? 2 : 4}).toBuffer();
              result = {buffer, expires: Date.now() + (/\/[a-f0-9]{64}\./.test(path) ? 3600000 : 60000)};
              if (previews.size >= 32) previews.delete(previews.keys().next().value);
              previews.set(cacheKey, result);
            } catch {
              res.setHeader('Content-Type', source.headers.get('content-type') || 'application/octet-stream');
              return res.end(input);
            }
          }
          res.setHeader('Content-Type','image/webp');
          return res.end(result.buffer);
        }
        if (req.headers.range) headers.Range = req.headers.range;
        const asset = await fetch(storage+path,{headers});
        if (![200,206,416].includes(asset.status)) return page(res,asset.status === 404 || asset.status === 400 ? 404 : 502,'<p>ファイルを読み込めませんでした。</p>');
        res.statusCode = asset.status;
        for (const name of ['content-type','content-range','accept-ranges']) {
          if (asset.headers.has(name)) res.setHeader(name,asset.headers.get(name));
        }
        if (!asset.body) return res.end();
        await pipeline(Readable.fromWeb(asset.body),res);
        return;
      }
      const token = params.get('token');
      if (action === 'approve' && tokenPattern.test(token || '')) return page(res,200,confirmForm(action,token,'閲覧を許可して入室リンクを作る'));
      if (action === 'deny' && tokenPattern.test(token || '')) return page(res,200,confirmForm(action,token,'閲覧申請を拒否する'));
      if (action === 'enter' && uuidPattern.test(unseal(key,'invite',token) || '')) {
        if (active) {
          res.writeHead(303,{Location:'/projects'});
          return res.end();
        }
        return page(res,200,'<form id="project-entry" method="post" action="/projects/enter"><input type="hidden" name="token" value="'+escape(token)+'"><noscript><button>作品を見る</button></noscript></form><script src="/projects-ui.js" defer></script>');
      }
      return invalid();
    }
    if (req.method !== 'POST') return page(res,405,'<p>この操作には対応していません。</p>');
    const body = typeof req.body === 'string' ? Object.fromEntries(new URLSearchParams(req.body)) : req.body || {};
    if (action === 'request') {
      const organization = String(body.organization || '').trim();
      if (organization.length > 100) return page(res,400,'<p>所属は100文字以内で入力してください。</p>'+requestForm());
      const name = String(body.name || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      if (!name || name.length > 100 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return page(res,400,'<p>名前とメールアドレスを確認してください。</p>'+requestForm());
      const token = randomBytes(32).toString('base64url');
      const digest = createHash('sha256').update(token).digest('hex');
      const result = await rpc('request_projects',{recipient:email,digest});
      if (result === 'busy') return page(res,429,'<p>申請が混み合っています。時間をおいてもう一度お試しください。</p>');
      if (result === 'created') {
        try {
          const applicant = name+(organization ? '（'+organization+'）' : '')+' <'+email+'> が閲覧を希望しています。';
          const notifyTo = String(process.env.PROJECTS_NOTIFY_TO || '').trim();
          const domain = process.env.PROJECTS_INBOUND_DOMAIN;
          if (notifyTo) {
            // Muse-mediated flow: the notification (including the approval
            // token) goes to Muse's mailbox, not the owner. Muse must
            // confirm with the owner in chat before using either link.
            // PROJECTS_OWNER stays unchanged and keeps its separate role
            // as the decision-mail sender allowlist in project-decisions.
            const note = '承認・拒否はオーナーに確認してから処理してください。拒否した場合は申請者へ通知されません。';
            const text = [applicant,note,'許可：'+origin+'/projects/approve?token='+token,'拒否：'+origin+'/projects/deny?token='+token].join('\n\n');
            const html = '<p>'+escape(applicant)+'</p><p>'+escape(note)+'</p><p><a href="'+escape(origin+'/projects/approve?token='+token)+'">許可</a>　／　<a href="'+escape(origin+'/projects/deny?token='+token)+'">拒否</a></p>';
            await send(notifyTo,'Projects 閲覧申請',text,digest,html);
          } else if (domain && process.env.RESEND_WEBHOOK_SECRET) {
            const links = decisionLinks(domain,token);
            const note = '許可または拒否を選び、作成されたメールをそのまま送信してください。';
            const text = [applicant,note,...links.map(link => link.decision+'：'+link.href)].join('\n\n');
            const html = '<p>'+escape(applicant)+'</p><p>'+note+'</p>'+links.map(link => '<a href="'+escape(link.href)+'">'+link.decision+'</a>').join('　／　');
            await send(owner,'Projects 閲覧申請',text,digest,html);
          } else {
            await send(owner,'Projects 閲覧申請',applicant+'\n\n'+origin+'/projects/approve?token='+token,digest);
          }
        } catch (error) {
          await checked(db+'/rest/v1/project_requests?approval_hash=eq.'+digest+'&approved_at=is.null',{method:'DELETE',headers});
          throw error;
        }
      }
      return page(res,200,'<p data-randomize>申請を受け付けました。承認後、入室リンクをメールでお送りします。</p>');
    }
    if (action === 'approve' && tokenPattern.test(body.token || '')) {
      const digest = createHash('sha256').update(body.token).digest('hex');
      const [request] = await rpc('approve_project_request',{digest});
      if (!request) return invalid();
      const message = invitation(origin,key,request);
      return page(res,200,'<p>閲覧を承認しました。以下の内容を Muse から申請者に送ってください。</p>'+
        '<div class="access-form"><label>宛先<input type="text" readonly value="'+escape(request.email)+'"></label>'+
        '<label>件名<input type="text" readonly value="Projects の閲覧が承認されました"></label>'+
        '<label>本文<textarea readonly rows="7">'+escape(message)+'</textarea></label></div>');
    }
    if (action === 'deny' && tokenPattern.test(body.token || '')) {
      // Silent rejection: only a still-pending request is removed, and the
      // applicant is never notified. Mirrors the decision-mail rejection.
      const digest = createHash('sha256').update(body.token).digest('hex');
      await checked(db+'/rest/v1/project_requests?approval_hash=eq.'+digest+'&approved_at=is.null',{method:'DELETE',headers});
      return page(res,200,'<p>申請を拒否しました。申請者への通知は送信されません。</p>');
    }
    if (action === 'enter') {
      const id = unseal(key,'invite',body.token);
      if (!uuidPattern.test(id || '') || !await rpc('consume_project_invite',{request_id:id})) return invalid();
      res.setHeader('Set-Cookie','__Host-projects='+sealed(key,'session',String(now+day))+'; Max-Age='+day+'; Path=/; Secure; HttpOnly; SameSite=Lax');
      res.writeHead(303,{Location:'/projects'});
      return res.end();
    }
    return invalid();
  } catch (error) {
    console.error('Projects service error:',error.name);
    if (!res.headersSent) return page(res,503,'<p>処理を完了できませんでした。時間をおいてもう一度お試しください。</p>');
    res.destroy();
  }
}
