import { readFile } from 'node:fs/promises';

// Match Vite's existing ?raw imports when exercising the real app entry in Node.
export async function load(url, context, next) {
  if (!url.endsWith('.html?raw')) return next(url, context);
  return { format: 'module', shortCircuit: true,
    source: `export default ${JSON.stringify(await readFile(new URL(url.slice(0, -4)), 'utf8'))};` };
}
