import { services, settings } from './services.mjs';

const profile = 'https://k-moeto.github.io/';
const siteNav = '<nav class="site-nav" aria-label="ページ切り替え"><a href="'+profile+'">プロフィール</a><span class="site-nav-sep" aria-hidden="true">/</span><a href="/projects" aria-current="page">プロジェクト</a></nav>';

export function page(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end('<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Projects | 川西 萌登</title><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Serif+JP:wght@400;700&display=swap"><link rel="stylesheet" href="/style.css?v=4"><link rel="stylesheet" href="/projects.css?v=5"></head><body class="projects-page">'+siteNav+'<main id="main-content">'+body+'</main><script src="/main.js?v=7" defer></script></body></html>');
}

export function privateEndpoint(route) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('Referrer-Policy','strict-origin');
    res.setHeader('X-Robots-Tag','noindex, nofollow');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; frame-src 'none'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    try {
      const config = settings();
      if (!config) return page(res,503,'<p>閲覧受付の準備中です。</p>');
      const api = services(config);
      const params = new URL(req.url,'http://localhost').searchParams;
      return await route({req, res, params, config, api});
    } catch (error) {
      if (res.destroyed || res.writableEnded || req.signal?.aborted) return;
      if (res.headersSent) return res.destroy();
      console.error('Projects service error:', error?.name);
      return page(res,503,'<p>処理を完了できませんでした。時間をおいてもう一度お試しください。</p>');
    }
  };
}
