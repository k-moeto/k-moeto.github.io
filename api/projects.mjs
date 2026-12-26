import { randomBytes } from 'node:crypto';
import { invitation, sendRequestNotification } from '../server/decision-mail.mjs';
import { day, escape, sealed, unseal, sessionActive, gallery, shuffle } from '../server/projects.mjs';
import { tokenDigest, tokenPattern, uuidPattern, validEmail } from '../server/services.mjs';
import { loadCatalog } from '../server/catalog.mjs';
import { page, privateEndpoint } from '../server/page.mjs';

function requestForm() {
  const items = [
    '<p class="access-intro" data-randomize>過去のプロジェクトの閲覧をご希望の方は下記よりお名前とメールアドレスを入力ください。承認後、メールにて閲覧可能なリンクをお送りします。</p>',
    '<label><span class="access-label-text" data-randomize>お名前</span><input type="text" name="name" autocomplete="name" maxlength="100" required></label>',
    '<label><span class="access-label-text" data-randomize>所属（任意）</span><input type="text" name="organization" autocomplete="organization" maxlength="100"></label>',
    '<label><span class="access-label-text" data-randomize>メールアドレス</span><input type="email" name="email" autocomplete="email" maxlength="254" required></label>',
  ];
  return '<form class="access-form" method="post" action="/projects/request">' + shuffle(items).join('') + '<button class="request-submit">閲覧を申請する <span aria-hidden="true">↗</span></button></form>';
}
function confirmForm(action, token, label) {
  return '<form class="access-form" method="post" action="/projects/'+action+'"><input type="hidden" name="token" value="'+escape(token)+'"><button>'+label+'</button></form>';
}
const invalid = res => page(res,410,'<p>リンクの期限が切れたか、すでに使用されています。</p><a href="/projects">閲覧を申請する</a>');
const maxFormBytes = 8 * 1024;
const unsafeText = /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u;

function formData(req) {
  let body;
  try {
    // Vercel may parse request.body lazily and throw on malformed JSON.
    body = req.body;
  } catch {
    return null;
  }
  if (typeof body === 'string') {
    if (Buffer.byteLength(body) > maxFormBytes) return null;
    const fields = new URLSearchParams(body);
    body = Object.fromEntries(fields);
    if (fields.size !== Object.keys(body).length) return null;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  if (keys.length > 8) return null;
  let bytes = 0;
  for (const key of keys) {
    const value = body[key];
    if (typeof value !== 'string' || key.length > 32 || unsafeText.test(value)) return null;
    bytes += Buffer.byteLength(key) + Buffer.byteLength(value);
    if (bytes > maxFormBytes) return null;
  }
  return body;
}

async function requestAccess(res, body, config, api) {
  const organization = body.organization?.trim() ?? '';
  if (organization.length > 100) return page(res,400,'<p>所属は100文字以内で入力してください。</p>'+requestForm());
  const name = body.name?.trim();
  const email = body.email?.trim().toLowerCase();
  if (!name || name.length > 100 || !validEmail(email)) {
    return page(res,400,'<p>名前とメールアドレスを確認してください。</p>'+requestForm());
  }
  const token = randomBytes(32).toString('base64url');
  const digest = tokenDigest(token);
  let result;
  try {
    result = await api.rpc('request_projects',{recipient:email,digest});
    if (result === 'created') {
      const applicant = name+(organization ? '（'+organization+'）' : '')+' <'+email+'> が閲覧を希望しています。';
      await sendRequestNotification(config, api.send, applicant, token, digest);
    } else if (result !== 'duplicate' && result !== 'busy') {
      throw new Error('Unexpected request response');
    }
  } catch (error) {
    // Creation can commit before its response is lost. Only clean up this
    // attempt's random digest and only if it is still awaiting approval.
    await api.removePending(digest);
    throw error;
  }
  if (result === 'busy') {
    res.setHeader('Retry-After', '60');
    return page(res,429,'<p>申請が混み合っています。時間をおいてもう一度お試しください。</p>');
  }
  return page(res,200,'<p data-randomize>申請を受け付けました。承認後、入室リンクをメールでお送りします。</p>');
}

async function getProjects(req, res, action, params, key, api) {
  const active = sessionActive(key, req.headers.cookie, Math.floor(Date.now()/1000));
  if (!action) {
    if (!active) return page(res,200,requestForm());
    const {projects, version} = await loadCatalog(api, {refresh:true});
    return page(res,200,gallery(projects, version));
  }
  if (action === 'media') {
    if (!active) return page(res,403,'<p>閲覧には入室が必要です。</p>');
    // Keep old direct API links working without bundling image codecs in this function.
    params.delete('action');
    res.writeHead(307, {Location:'/projects/media?'+params});
    return res.end();
  }
  const token = params.get('token');
  if (action === 'approve' && tokenPattern.test(token || '')) return page(res,200,confirmForm(action,token,'閲覧を許可して入室リンクを作る'));
  if (action === 'deny' && tokenPattern.test(token || '')) return page(res,200,confirmForm(action,token,'閲覧申請を拒否する'));
  if (action === 'enter' && uuidPattern.test(unseal(key,'invite',token) || '')) {
    if (active) {
      res.writeHead(303,{Location:'/projects'});
      return res.end();
    }
    return page(res,200,'<form id="project-entry" method="post" action="/projects/enter"><input type="hidden" name="token" value="'+escape(token)+'"><noscript><button>作品を見る</button></noscript></form><script src="/projects-ui.js?v=2" defer></script>');
  }
  return invalid(res);
}

async function postProjects(req, res, action, config, api) {
  if (req.headers.origin !== config.origin) return page(res,403,'<p>申請ページから操作してください。</p>');
  if (Number(req.headers['content-length']) > maxFormBytes) return page(res,413,'<p>名前とメールアドレスを確認してください。</p>');
  const type = req.headers['content-type']?.split(';')[0].toLowerCase().trim();
  if (type && !['application/x-www-form-urlencoded','application/json'].includes(type)) {
    return page(res,415,'<p>この操作には対応していません。</p>');
  }
  const body = formData(req);
  if (!body) return action === 'request' ? page(res,400,'<p>名前とメールアドレスを確認してください。</p>'+requestForm()) : invalid(res);
  if (action === 'request') return requestAccess(res, body, config, api);
  const {key, origin} = config;
  if (action === 'enter') {
    const id = unseal(key,'invite',body.token);
    if (!uuidPattern.test(id || '')) return invalid(res);
    const consumed = await api.rpc('consume_project_invite',{request_id:id});
    if (consumed !== true) return invalid(res);
    const expires = Math.floor(Date.now()/1000)+day;
    res.setHeader('Set-Cookie','__Host-projects='+sealed(key,'session',String(expires))+'; Max-Age='+day+'; Path=/; Secure; HttpOnly; SameSite=Lax');
    res.writeHead(303,{Location:'/projects'});
    return res.end();
  }
  if (!tokenPattern.test(body.token || '')) return invalid(res);
  const digest = tokenDigest(body.token);
  if (action === 'approve') {
    const request = await api.approve(digest);
    if (!request) return invalid(res);
    const message = invitation(origin,key,request);
    return page(res,200,'<p>閲覧を承認しました。以下の内容を Muse から申請者に送ってください。</p>'+
      '<div class="access-form"><label>宛先<input type="text" readonly value="'+escape(request.email)+'"></label>'+
      '<label>件名<input type="text" readonly value="Projects の閲覧が承認されました"></label>'+
      '<label>本文<textarea readonly rows="7">'+escape(message)+'</textarea></label></div>');
  }
  if (action === 'deny') {
    if (!await api.removePending(digest)) return invalid(res);
    return page(res,200,'<p>申請を拒否しました。申請者への通知は送信されません。</p>');
  }
  return invalid(res);
}

export default privateEndpoint(async ({req, res, params, config, api}) => {
  const action = req.query?.action || params.get('action') || '';
  if (req.method === 'GET') return getProjects(req, res, action, params, config.key, api);
  if (req.method === 'POST' && action !== 'media') return postProjects(req, res, action, config, api);
  res.setHeader('Allow', action === 'media' ? 'GET' : 'GET, POST');
  return page(res,405,'<p>この操作には対応していません。</p>');
});
