// Measures what an application pays: bundled, minified and gzipped with esbuild.
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

const LIMIT = 8 * 1024; // The goal for the core.
const all = (...names) => names.map((name) => `export * from './dist/${name}.js';`).join('');
const cases = {
  'core (everything)': [LIMIT, all('index')],
  createNullTracer: [LIMIT, `export { createNullTracer } from './dist/index.js';`],
  'isNullish only': [200, `export { isNullish } from './dist/index.js';`],
  'proxy only': [2048, all('proxy')],
  'core + proxy': [LIMIT + 2048, all('index', 'proxy')],
  'core + console': [LIMIT + 1024, all('index', 'console')],
  'core + tools': [LIMIT + 2048, all('index', 'tools')],
};

let failed = false;
for (const [name, [limit, contents]] of Object.entries(cases)) {
  const result = await build({
    stdin: { contents, resolveDir: process.cwd() },
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2020',
    platform: 'browser', // Fails if the library needs a Node.js module.
    write: false,
    logLevel: 'error',
  });
  const code = result.outputFiles[0].contents;
  const gzip = gzipSync(code, { level: 9 }).length;
  if (gzip > limit) failed = true;
  console.log(`${name.padEnd(18)} ${code.length} B minified, ${gzip} B gzip (limit ${limit})`);
}
if (failed) {
  console.error('The bundle is too large.');
  process.exitCode = 1;
}
