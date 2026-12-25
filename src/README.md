# sendgo sources

Readable sources for the page at `/composer.html`. The files at the root of this
branch are the built output; edit these, then rebuild.

- `composer.html` - the page shell with readable CSS.
- `composer-app.js` - the core: messages screen, day counter, notes on a phone
  number, log writer, shared helpers, and the lazy loader for the screens chunk.
- `composer-screens.js` - customers, leads, report, log and notes screens. Loaded
  on demand and precached by the service worker.
- `sw.js` - service worker. `__VERSION__` is replaced by the build.
- `build.mjs` - minifies the JS and CSS, stamps the cache version, writes the
  built files.
- `build-number.txt` - the build number the last build used. Every build adds
  one to it, so the stamp only ever goes up (`sendgo-1651`, `sendgo-1652`) and
  a newer build can never read as older than the one before it.

Build (needs node and esbuild):

    npm i esbuild
    node build.mjs out        # writes the built files into out/

The core is inlined into composer.html on purpose: one request instead of two.
The extra round trip cost about 120 ms of first-open time on a 150 ms link.

## Ownership

sendgo and everything in this folder is (c) 2026 Mohamed Sami. All rights
reserved. Proprietary and confidential: no copying, reuse, redistribution or
derivative work without his written permission. See the LICENSE file in the
root of this branch.
