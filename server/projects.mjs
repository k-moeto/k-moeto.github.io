import { createHmac, timingSafeEqual } from 'node:crypto';

export const day = 86400;
export function sign(key, purpose, value) {
  return createHmac('sha256', key).update(purpose + '/' + value).digest('base64url');
}
export function sealed(key, purpose, value) {
  return value + '.' + sign(key, purpose, value);
}
export function unseal(key, purpose, token) {
  const [value, signature, extra] = String(token || '').split('.');
  if (!value || !signature || extra !== undefined) return null;
  const expected = Buffer.from(sign(key, purpose, value));
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected) ? value : null;
}
export function sessionActive(key, cookie, now) {
  const token = /(?:^|;\s*)__Host-projects=([^;]+)/.exec(cookie || '')?.[1];
  return Number(unseal(key, 'session', token)) > now;
}
export function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
export function shuffle(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
export function safePath(path) {
  return typeof path === 'string' && /^media\/(?:[\w-]+\/)*[\w.-]+\.(?:jpg|jpeg|png|webp|avif|gif|mp4|webm|mov)$/i.test(path);
}
export function gallery(projects) {
  return shuffle(projects).map(project => {
    const fields = ['client','role','description'].map(k => '<dt>'+k+'</dt><dd>'+escape(project[k])+'</dd>').join('');
    const media = (project.media || []).filter(m => safePath(m.path)).map(m => {
      const src = '/projects/media?file=' + encodeURIComponent(m.path);
      return /\.(mp4|webm|mov)$/i.test(m.path)
        ? '<video controls playsinline preload="metadata" aria-label="'+escape(m.alt)+'" src="'+src+'"></video>'
        : '<img loading="lazy" alt="'+escape(m.alt)+'" src="'+src+'">';
    }).join('');
    return '<article class="project"><h2>'+escape(project.title)+'</h2><dl class="project-fields">'+fields+'</dl><div class="project-media">'+media+'</div></article>';
  }).join('') || '<p>公開中のプロジェクトはありません。</p>';
}
