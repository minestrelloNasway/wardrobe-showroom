import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

// Outfit scans are private: they may sit in public/scans/ for the dev server, but they never go
// into a build (dist/ is what gets published). The test config only points at local test scans.
const PRIVATE = /\.(ply|spz|splat|ksplat)$/i;
function keepScansOutOfBuild() {
  let outDir;
  return {
    name: 'keep-scans-out-of-build',
    apply: 'build',
    configResolved(c) { outDir = path.resolve(c.root, c.build.outDir); },
    closeBundle() {
      const dropped = [];
      const walk = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const p = path.join(dir, e.name);
          if (e.isDirectory()) walk(p);
          else if (PRIVATE.test(e.name) || e.name === 'config.test.json') { fs.rmSync(p); dropped.push(path.relative(outDir, p)); }
        }
      };
      walk(outDir);
      // the wardrobe's photos as well, should they ever lie in public/ (tools/private-build.mjs adds them to a private copy only)
      if (fs.existsSync(path.join(outDir, 'wardrobe'))) { fs.rmSync(path.join(outDir, 'wardrobe'), { recursive: true }); dropped.push('wardrobe/'); }
      const test = path.join(outDir, 'scans', 'test');
      if (fs.existsSync(test) && fs.readdirSync(test).length === 0) fs.rmdirSync(test);
      if (dropped.length) console.log(`\nkeep-scans-out-of-build: left out ${dropped.length} file(s): ${dropped.join(', ')}`);
    },
  };
}

export default defineConfig({
  base: './',
  server: { host: true, port: 5173 },
  plugins: [keepScansOutOfBuild()],
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 1500,
  },
});
