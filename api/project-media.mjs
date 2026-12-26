import { sessionActive } from '../server/projects.mjs';
import { page, privateEndpoint } from '../server/page.mjs';
import { serveMedia } from '../server/media.mjs';
import { MediaError } from '../server/previews.mjs';

export const config = { supportsResponseStreaming: true };

// Vercel may cancel this read-only function without interrupting a decision or email.
export default privateEndpoint(async ({req, res, params, config, api}) => {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return page(res,405,'<p>この操作には対応していません。</p>');
  }
  if (!sessionActive(config.key, req.headers.cookie, Math.floor(Date.now()/1000))) {
    return page(res,403,'<p>閲覧には入室が必要です。</p>');
  }
  try {
    await serveMedia(api, params, req, res);
  } catch (error) {
    if (!(error instanceof MediaError) || res.headersSent || res.destroyed || req.signal?.aborted) throw error;
    return page(res, error.status, error.status === 404 ? '<p>ファイルが見つかりません。</p>' : '<p>ファイルを読み込めませんでした。</p>');
  }
});
