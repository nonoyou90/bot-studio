/* sendgo - (c) 2026 Mohamed Sami. All rights reserved.
   Proprietary and confidential. No copying, reuse, redistribution or
   derivative work without his written permission. See LICENSE. */
/* Builds the sendgo page: minifies the JS and the inline CSS, stamps the cache
   version into the service worker, and writes the files that ship.
   Usage: node build.mjs [outDir]  (default ./dist) */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] || join(here, 'dist');

/* The stamp is a build number, not a clock reading. A time stamp sorted wrong:
   a build made at 15:16 read as older than one made at 16:45 the same day, and
   a phone could not tell which one it was running. The number only ever goes
   up, and it is kept in build-number.txt so the next build continues from it. */
const buildFile = join(here, 'build-number.txt');
let buildNumber = 0;
try { buildNumber = parseInt((await readFile(buildFile, 'utf8')).trim(), 10); } catch (error) { buildNumber = 0; }
if (!Number.isFinite(buildNumber) || buildNumber < 0) buildNumber = 0;
buildNumber += 1;
const version = process.env.SENDGO_VERSION || `sendgo-${buildNumber}`;

const minifyJs = (file) => esbuild.build({
  entryPoints: [join(here, file)], bundle: false, write: false, minify: true,
  charset: 'utf8', target: 'es2017', legalComments: 'none', format: 'iife'
}).then((r) => r.outputFiles[0].text);

const minifyCss = (css) => esbuild.transform(css, { loader: 'css', minify: true, charset: 'utf8' })
  .then((r) => r.code);

const inlineCore = process.env.SENDGO_INLINE_CORE === '1';
const appJs = await minifyJs('composer-app.js');
const screensJs = await minifyJs('composer-screens.js');
const registerJs = await minifyJs('sw-register.js');
const xlsxJs = await minifyJs('xlsx.js');
// The core ships inside composer.html, so it is not a separate precached file.
let swSource = await readFile(join(here, 'sw.js'), 'utf8');
if (inlineCore) swSource = swSource.replace(/\s*'\.\/composer-app\.js[^']*',/, '');
const swJs = (await esbuild.transform(swSource, { minify: true, charset: 'utf8', target: 'es2017', legalComments: 'none' }))
  .code.replaceAll('__VERSION__', version);

let html = await readFile(join(here, 'composer.html'), 'utf8');
const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/);
if (!styleMatch) throw new Error('no <style> block in composer.html');
const css = await minifyCss(styleMatch[1]);
html = html.replace(styleMatch[0], () => `<style>${css}</style>`);
const buildMeta = `<meta name="sendgo-build" content="${version}">`;
if (html.includes('<meta name="color-scheme" content="light dark">')) {
  html = html.replace('<meta name="color-scheme" content="light dark">',
    () => `<meta name="color-scheme" content="light dark">\n${buildMeta}`);
} else if (html.includes('<meta name="color-scheme" content="light">')) {
  html = html.replace('<meta name="color-scheme" content="light">',
    () => `<meta name="color-scheme" content="light">\n${buildMeta}`);
} else {
  html = html.replace('<meta charset="utf-8">', () => `<meta charset="utf-8">\n${buildMeta}`);
}
/* Every script URL carries the build number. The page and the files it loads
   can never be two different builds then: a cached page asking for its own
   version can only get that version, or nothing. */
html = html.replace('<link rel="preload" href="composer-app.js" as="script">',
  () => `<link rel="preload" href="composer-app.js?v=${version}" as="script">`);
html = html.replace('<script defer src="composer-app.js"></script>',
  () => `<script defer src="composer-app.js?v=${version}"></script>`);
html = html.replace('<script defer src="sw-register.js"></script>',
  () => `<script defer src="sw-register.js?v=${version}"></script>`);

if (inlineCore) {
  html = html.replace('<link rel="preload" href="composer-app.js" as="script">\n', '');
  html = html.replace('<script defer src="composer-app.js"></script>', () => `<script>${appJs}</script>`);
}
html = html.replace(/\n\s*\n/g, '\n');

await mkdir(out, { recursive: true });
await Promise.all([
  writeFile(join(out, 'composer.html'), html),
  writeFile(join(out, 'composer-app.js'), appJs),
  writeFile(join(out, 'composer-screens.js'), screensJs),
  writeFile(join(out, 'sw-register.js'), registerJs),
  writeFile(join(out, 'sw.js'), swJs),
  writeFile(join(out, 'xlsx.js'), xlsxJs)
]);

if (!process.env.SENDGO_VERSION) await writeFile(buildFile, buildNumber + '\n');

const sizes = {
  'composer.html': Buffer.byteLength(html),
  'composer-app.js': Buffer.byteLength(appJs),
  'composer-screens.js': Buffer.byteLength(screensJs),
  'sw-register.js': Buffer.byteLength(registerJs),
  'sw.js': Buffer.byteLength(swJs),
  'xlsx.js': Buffer.byteLength(xlsxJs)
};
console.log(version);
for (const [k, v] of Object.entries(sizes)) console.log(k.padEnd(22), v);
