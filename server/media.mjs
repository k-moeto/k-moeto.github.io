import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { safePath } from './projects.mjs';
import { loadCatalog } from './catalog.mjs';
import { MediaError, preview, previewOptions } from './previews.mjs';

const types = {gif:'image/gif', mp4:'video/mp4', mov:'video/quicktime', webm:'video/webm'};

function validRange(range) {
  if (typeof range !== 'string') return false;
  const match = /^bytes=(\d{0,16})-(\d{0,16})$/i.exec(range);
  if (!match || !(match[1] || match[2])) return false;
  const [, start, end] = match;
  return Number.isSafeInteger(Number(start)) && Number.isSafeInteger(Number(end)) &&
    (!start ? Number(end) > 0 : !end || Number(start) <= Number(end));
}

function mediaHeaders(res, type) {
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; sandbox");
}

async function streamOriginal(api, path, range, res, signal) {
  if (range !== undefined && !validRange(range)) throw new MediaError(416);
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timeout = setTimeout(abort, 60_000).unref();
  try {
    const asset = await api.object(path, {range, signal:AbortSignal.any([signal, controller.signal])});
    if (asset.status === 416) {
      await asset.body?.cancel();
      const contentRange = asset.headers.get('content-range');
      if (/^bytes \*\/\d+$/.test(contentRange)) res.setHeader('Content-Range', contentRange);
      throw new MediaError(416);
    }
    if (asset.status !== 200 && asset.status !== 206) {
      await asset.body?.cancel();
      throw new MediaError([400, 404].includes(asset.status) ? 404 : 502);
    }
    res.statusCode = asset.status;
    mediaHeaders(res, types[path.split('.').pop().toLowerCase()]);
    for (const name of ['content-range', 'accept-ranges']) {
      if (asset.headers.has(name)) res.setHeader(name, asset.headers.get(name));
    }
    if (!asset.headers.has('content-encoding') && asset.headers.has('content-length')) {
      res.setHeader('Content-Length', asset.headers.get('content-length'));
    }
    if (!asset.body) return res.end();
    const stream = Readable.fromWeb(asset.body);
    stream.on('data', () => timeout.refresh());
    await pipeline(stream, res);
  } finally {
    clearTimeout(timeout);
  }
}

export async function serveMedia(api, params, req, res) {
  const controller = new AbortController();
  const signal = req.signal ? AbortSignal.any([controller.signal, req.signal]) : controller.signal;
  const abort = () => controller.abort();
  res.once('close', abort);
  try {
    if (signal.aborted || res.destroyed || res.writableEnded) return;
    await serveAsset(api, params, req, res, signal);
  } finally {
    res.off('close', abort);
  }
}

async function serveAsset(api, params, req, res, signal) {
  const path = params.get('file');
  if (!safePath(path)) throw new MediaError(404);
  const {covers, details, version} = await loadCatalog(api, {version:params.get('v')});
  if (signal.aborted || res.destroyed || res.writableEnded) return;
  const size = params.get('size');
  // Only expose the representations that the gallery renders. In particular,
  // a missing size must not return an original photograph with its metadata.
  if (size === null) {
    const video = /\.(?:mp4|mov|webm)$/i.test(path) && (covers.has(path) || details.has(path));
    const gif = /\.gif$/i.test(path) && details.has(path);
    if (video || gif) return streamOriginal(api, path, req.headers.range, res, signal);
    throw new MediaError(404);
  }
  const options = previewOptions(path, params);
  if (!options || !(options.thumb ? covers : details).has(path)) throw new MediaError(404);

  const buffer = await preview(api, path, options, signal, version);
  if (signal.aborted || res.destroyed || res.writableEnded) return;
  mediaHeaders(res, 'image/webp');
  res.setHeader('Content-Length', buffer.length);
  if (buffer.length > 4 * 1024 * 1024) {
    // Large animated previews must use a streamed response on Vercel.
    return pipeline(Readable.from([buffer]), res);
  }
  return res.end(buffer);
}
