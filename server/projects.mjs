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
export const thumbnailWidths = [480, 800, 1200, 1680];

export function gallery(projects) {
  if (!projects.length) return '<p>公開中のプロジェクトはありません。</p>';
  // Each composition fills two 12-column rows with five landscape frames.
  const compositions = [[8, 4, 3, 6, 3], [3, 5, 4, 5, 7], [5, 7, 4, 3, 5]];
  const sizes = compositions[Math.floor(Math.random() * compositions.length)];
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
    const columns = sizes[index % sizes.length];
    const coverSrc = coverUrl + '&amp;size=thumb';
    const candidates = thumbnailWidths.map(width => coverSrc + '&amp;w=' + width + ' ' + width + 'w').join(', ');
    const displaySize = 'auto, (max-width: 600px) ' + (columns >= 6 ? 100 : 50) + 'vw, min(' +
      Math.ceil(columns / 12 * 100) + 'vw, ' + Math.ceil(860 * columns / 12) + 'px)';
    const thumbnail = !cover ? '<span>'+title+'</span>'
      : /\.(mp4|webm|mov)$/i.test(cover)
        ? '<video autoplay loop muted playsinline preload="metadata" aria-hidden="true" src="'+coverUrl+'#t=0.1"></video>'
        : '<img loading="lazy" alt="" src="'+coverSrc+'" srcset="'+candidates+'" sizes="'+displaySize+'">';
    const legacy = !project.year && String(project.description ?? '').match(/^(\d{4})年(?:[\s　]+|$)([\s\S]*)$/);
    const details = {...project, year: project.year || legacy?.[1], description: legacy ? legacy[2] : project.description};
    const fields = ['client','year','role','description'].filter(k => details[k]).map(k => '<dt>'+k+'</dt><dd>'+escape(details[k])+'</dd>').join('');
    const urls = Array.isArray(project.links) ? project.links : [];
    const links = [...new Set(urls)].filter(url =>
      typeof url === 'string' && /^https?:\/\//i.test(url) && URL.canParse(url)
    ).map(url => '<a href="'+escape(url)+'" target="_blank" rel="noopener noreferrer">'+escape(url)+'</a>').join('<br>');
    const related = links ? '<dt>関連リンク</dt><dd>'+links+'</dd>' : '';
    const media = assets.map(m => {
      const src = '/projects/media?file=' + encodeURIComponent(m.path);
      return /\.(mp4|webm|mov)$/i.test(m.path)
        ? '<video controls muted playsinline preload="none" aria-label="'+escape(m.alt)+'" data-src="'+src+'"></video>'
        : '<img loading="lazy" alt="'+escape(m.alt)+'" decoding="async" data-src="'+src+(preview(m.path) ? '&amp;size=detail' : '')+'">';
    }).join('');
    const coverTag = !cover ? 'span' : /\.(mp4|webm|mov)$/i.test(cover) ? 'video' : 'img';
    const caption = [details.year, project.title].filter(Boolean).map(escape).join(' · ');
    return '<figure class="work-print" data-size="'+columns+'">'+
      '<span class="work-tag" aria-hidden="true" data-tag-open="&lt;'+coverTag+'&gt;"></span>'+
      '<button type="button" class="project-thumb"'+ratio+' aria-haspopup="dialog" aria-controls="'+id+'" aria-label="'+title+'">'+thumbnail+'</button>' +
      (caption ? '<figcaption>'+caption+'</figcaption>' : '')+'</figure>'+
      '<dialog class="project-dialog" id="'+id+'" aria-labelledby="'+id+'-title">'+
      '<button type="button" class="project-close" autofocus aria-label="閉じる">×</button>'+
      '<article class="project"><h2 id="'+id+'-title"><span data-randomize>'+title+'</span></h2><dl class="project-fields">'+fields+related+'</dl><div class="project-media">'+media+'</div></article></dialog>';
  });
  return '<section class="works-gallery" aria-label="作品一覧"><div class="project-grid">'+cards.join('')+'</div></section><script src="/projects-ui.js" defer></script>';
}
