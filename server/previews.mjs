import { BodyTooLarge, readLimited } from './services.mjs';
import { thumbnailWidths } from './projects.mjs';

const MiB = 1024 * 1024;
const maxInput = 24 * MiB;
const maxPixels = 40_000_000;

// One cache per warm function. Only completed previews count towards the LRU budget.
// Limit simultaneous native decoders separately, including misses for different files.
export class PreviewCache {
  #items = new Map();
  #jobs = new Map();
  #queue = new Set();
  #active = 0;
  #bytes = 0;

  constructor(maxBytes = 24 * MiB, waitMs = 12_000) {
    this.maxBytes = maxBytes;
    this.waitMs = waitMs;
  }

  async get(key, ttl, load, signal) {
    signal?.throwIfAborted();
    const hit = this.#items.get(key);
    if (hit) {
      this.#items.delete(key);
      if (hit.expires > Date.now()) {
        this.#items.set(key, hit);
        return hit.buffer;
      }
      this.#bytes -= hit.buffer.length;
    }
    let job = this.#jobs.get(key);
    if (!job || job.controller.signal.aborted) {
      if (this.#jobs.size >= 24) throw new Error('Preview queue full');
      job = {controller:new AbortController(), clients:0};
      this.#jobs.set(key, job);
      job.promise = this.#run(key, ttl, load, job.controller.signal).finally(() => {
        if (this.#jobs.get(key) === job) this.#jobs.delete(key);
      });
    }
    // One disconnected browser must not cancel a shared transform for another.
    job.clients++;
    const leave = () => {
      if (--job.clients === 0) job.controller.abort();
    };
    signal?.addEventListener('abort', leave, {once:true});
    try {
      return await job.promise;
    } finally {
      signal?.removeEventListener('abort', leave);
    }
  }

  async #run(key, ttl, load, signal) {
    if (this.#active >= 2) {
      const wait = AbortSignal.any([signal, AbortSignal.timeout(this.waitMs)]);
      await new Promise((resolve, reject) => {
        const cancel = () => {
          this.#queue.delete(resume);
          reject(wait.reason);
        };
        const resume = () => {
          wait.removeEventListener('abort', cancel);
          resolve();
        };
        this.#queue.add(resume);
        wait.addEventListener('abort', cancel, {once:true});
      });
    } else this.#active++;
    try {
      signal.throwIfAborted();
      const buffer = await load(signal);
      signal.throwIfAborted();
      if (buffer.length <= this.maxBytes) {
        while (this.#items.size >= 32 || this.#bytes + buffer.length > this.maxBytes) {
          const oldest = this.#items.keys().next().value;
          this.#bytes -= this.#items.get(oldest).buffer.length;
          this.#items.delete(oldest);
        }
        this.#items.set(key, {buffer, expires: Date.now()+ttl});
        this.#bytes += buffer.length;
      }
      return buffer;
    } finally {
      // Hand this slot directly to the next waiter, even when a conversion failed.
      const next = this.#queue.values().next().value;
      if (next) {
        this.#queue.delete(next);
        next();
      } else this.#active--;
    }
  }
}

const previews = new PreviewCache();

export function previewOptions(path, params) {
  const size = params.get('size');
  if (size !== 'thumb' && size !== 'detail') return null;
  const thumb = size === 'thumb';
  const animated = thumb && /\.gif$/i.test(path);
  if (!animated && !/\.(png|jpe?g|webp|avif)$/i.test(path)) return null;
  const requested = Number(params.get('w'));
  const width = thumb ? (thumbnailWidths.includes(requested) ? requested : 800) : 1440;
  return {thumb, width, animated};
}

function raster(input) {
  const signature = input.toString('latin1', 0, 12);
  return /^\xff\xd8\xff|^\x89PNG\r\n\x1a\n|^GIF8[79]a|^RIFF....WEBP|^....ftyp(?:avif|avis)/s.test(signature);
}

export class MediaError extends Error {
  constructor(status) {
    super('Media unavailable');
    this.status = status;
  }
}

export async function preview(api, path, {thumb, width, animated}, signal, version) {
  const immutable = /\/[a-f0-9]{64}\./.test(path);
  const key = api.storage+path+'?w='+width+'&thumb='+thumb+(immutable ? '' : '&v='+version);
  const ttl = immutable ? 3600_000 : 60_000;
  return previews.get(key, ttl, async jobSignal => {
    const source = await api.object(path, {signal:AbortSignal.any([jobSignal, AbortSignal.timeout(15_000)])});
    if (source.status !== 200) {
      await source.body?.cancel();
      throw new MediaError([400, 404].includes(source.status) ? 404 : 502);
    }
    let input;
    try {
      input = await readLimited(source, maxInput);
    } catch (error) {
      if (error instanceof BodyTooLarge) throw new MediaError(413);
      throw error;
    }
    if (!raster(input)) throw new MediaError(415);
    const {default: sharp} = await import('sharp');
    jobSignal.throwIfAborted();
    try {
      return await sharp(input, {animated, autoOrient:!animated, limitInputPixels:maxPixels})
        .resize({width, withoutEnlargement:true})
        .webp({quality:thumb ? 90 : 82, smartSubsample:thumb, effort:animated ? 2 : 4})
        .timeout({seconds:10})
        .toBuffer();
    } catch {
      // Never reflect unvalidated storage bytes or its Content-Type on a decode failure.
      throw new MediaError(415);
    }
  }, signal);
}
