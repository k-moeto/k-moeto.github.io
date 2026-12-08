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
  if (!projects.length) return '<p>公開中のプロジェクトはありません。</p>';
  const sizes = shuffle(["small", "medium", "large"]);
  const cards = shuffle(projects).map((project, index) => {
    const id = 'project-' + index;
    const title = escape(project.title);
    const assets = (project.media || []).filter(m => safePath(m.path));
    const cover = safePath(project.thumbnail) ? project.thumbnail : assets[0]?.path;
    const ratio = ['4:3', '1:1', '3:4'].includes(project.thumbnailRatio)
      ? ' data-thumbnail-ratio="'+project.thumbnailRatio+'"'
      : '';
    const coverUrl = '/projects/media?file=' + encodeURIComponent(cover);
    const preview = path => /\.(png|jpe?g|webp|avif)$/i.test(path);
    const thumbnail = !cover ? '<span>'+title+'</span>'
      : /\.(mp4|webm|mov)$/i.test(cover)
        ? '<video autoplay loop muted playsinline preload="metadata" aria-hidden="true" src="'+coverUrl+'#t=0.1"></video>'
        : '<img loading="lazy" alt="" src="'+coverUrl+(preview(cover) ? '&amp;size=thumb' : '')+'">';
    const legacy = !project.year && String(project.description ?? '').match(/^(\d{4})年(?:[\s　]+|$)([\s\S]*)$/);
    const details = {...project, year: project.year || legacy?.[1], description: legacy ? legacy[2] : project.description};
    const fields = ['client','year','role','description'].filter(k => details[k]).map(k => '<dt>'+k+'</dt><dd>'+escape(details[k])+'</dd>').join('');
    const media = assets.map(m => {
      const src = '/projects/media?file=' + encodeURIComponent(m.path);
      return /\.(mp4|webm|mov)$/i.test(m.path)
        ? '<video controls muted playsinline preload="none" aria-label="'+escape(m.alt)+'" data-decoding="async" data-src="'+src+(preview(m.path) ? '&amp;size=detail' : '')+'"></video>'
        : '<img loading="lazy" alt="'+escape(m.alt)+'" decoding="async" data-src="'+src+(preview(m.path) ? '&amp;size=detail' : '')+'">';
    }).join('');
    return '<button type="button" class="project-thumb" data-size="'+sizes[index % sizes.length]+'"'+ratio+' aria-haspopup="dialog" aria-controls="'+id+'" aria-label="'+title+'">'+thumbnail+'</button>'+
      '<dialog class="project-dialog" id="'+id+'" aria-labelledby="'+id+'-title">'+
      '<button type="button" class="project-close" autofocus aria-label="閉じる">×</button>'+
      '<article class="project"><h2 id="'+id+'-title">'+title+'</h2><dl class="project-fields">'+fields+'</dl><div class="project-media">'+media+'</div></article></dialog>';
  });
  return '<div class="project-grid">'+cards.join('')+'</div><script src="/projects-ui.js" defer></script>';
}
