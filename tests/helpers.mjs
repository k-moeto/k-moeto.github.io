import { Writable } from 'node:stream';
import handler from '../api/projects.mjs';
import media from '../api/project-media.mjs';
import { sealed } from '../server/projects.mjs';

export function configure(t, overrides = {}) {
  const defaults = {
    PROJECTS_ORIGIN:'https://test.example', PROJECTS_SECRET:'k'.repeat(32),
    SUPABASE_URL:'https://db.example', SUPABASE_SERVICE_ROLE_KEY:'service',
    RESEND_API_KEY:'mail', PROJECTS_FROM:'from@example.org', PROJECTS_OWNER:'owner@example.org',
    PROJECTS_NOTIFY_TO:'', PROJECTS_INBOUND_DOMAIN:'', RESEND_WEBHOOK_SECRET:''
  };
  const env = {...defaults, ...overrides};
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
    process.env[key] = value;
  }
  return env;
}

export function cookie(expires = Math.floor(Date.now()/1000)+3600) {
  return '__Host-projects='+sealed(process.env.PROJECTS_SECRET, 'session', String(expires));
}

export async function call(method, path, body = {}, headers = {}) {
  const url = new URL(path, process.env.PROJECTS_ORIGIN);
  const req = {
    url:url.pathname+url.search, query:{action:url.pathname.split('/')[2]}, method, body,
    headers:{origin:process.env.PROJECTS_ORIGIN, ...headers}
  };
  const chunks = [];
  const res = new Writable({
    write(chunk, encoding, done) { chunks.push(Buffer.from(chunk)); done(); }
  });
  res.headers = {};
  res.statusCode = 200;
  res.setHeader = (k,v) => { res.headers[k.toLowerCase()] = v; };
  res.writeHead = (status, values) => {
    res.statusCode = status;
    for (const [k,v] of Object.entries(values)) res.setHeader(k,v);
  };
  await (url.pathname === '/projects/media' ? media : handler)(req,res);
  const buffer = Buffer.concat(chunks);
  return {status:res.statusCode, headers:res.headers, buffer, text:buffer.toString()};
}
