import { createHash } from 'node:crypto';
import { catalog } from './projects.mjs';
import { readLimited } from './services.mjs';

let current;
async function readCatalog(api) {
  const response = await api.object('projects.json');
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error('Manifest unavailable');
  }
  const data = await readLimited(response, 2 * 1024 * 1024);
  const version = createHash('sha256').update(data).digest('hex').slice(0,16);
  return {...catalog(JSON.parse(data.toString('utf8'))), version};
}

// The gallery and media routes can run in different instances. A version from
// newer HTML can trigger a refresh, but never grants permission by itself.
export async function loadCatalog(api, {refresh = false, version} = {}) {
  if (current?.storage !== api.storage) current = {storage:api.storage};
  const state = current;
  if (state.pending) return state.pending;
  const fresh = !refresh && state.expires > Date.now();
  if (fresh && (state.rechecked || !/^[a-f0-9]{16}$/.test(version) || version === state.value.version)) {
    return state.value;
  }
  state.expires = 0;
  state.pending = readCatalog(api);
  try {
    const value = await state.pending;
    // A stale tab or unknown revision can trigger at most one redundant read per TTL.
    state.rechecked = fresh && state.value.version === value.version;
    state.value = value;
    state.expires = Date.now()+10_000;
    return state.value;
  } finally {
    state.pending = null;
  }
}
