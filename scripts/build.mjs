import { copyFile, lstat, mkdir, readdir } from 'node:fs/promises';

// Keep the Vercel output independent of local portfolio assets and service code.
const assets = ['index.html', 'main.js', 'style.css', 'projects.css', 'projects-ui.js', 'profile.webp'];
const root = new URL('../', import.meta.url);
const output = new URL('public/', root);
await mkdir(output, {recursive:true});
if (!(await lstat(new URL('public', root))).isDirectory()) throw new Error('Invalid build directory');
for (const item of await readdir(output, {withFileTypes:true})) {
  if (!assets.includes(item.name) || !item.isFile()) {
    throw new Error('Unexpected file in public/. Build in a clean directory.');
  }
}
await Promise.all(assets.map(async name => {
  const source = new URL(name, root);
  if (!(await lstat(source)).isFile()) throw new Error('Invalid public asset: '+name);
  await copyFile(source, new URL(name, output));
}));
