// A copy of the site for the owner only, with the wardrobe's photos in it. Never for GitHub Pages or any public place.
//
//   node tools/private-build.mjs <out folder, outside the repository>
//
// Takes what tools/prep-wardrobe.mjs wrote into private/ready/ and lays private/config.overlay.json over config.json.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..'), out = process.argv[2] && path.resolve(process.argv[2]);
if (!out || !path.relative(root, out).startsWith('..')) { console.error('node tools/private-build.mjs <папка вне репозитория>'); process.exit(1); }
execFileSync('npx', ['vite', 'build', '--outDir', out, '--emptyOutDir'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
const ready = path.join(root, 'private/ready'), overlay = path.join(root, 'private/config.overlay.json');
if (!fs.existsSync(ready) || !fs.existsSync(overlay)) { console.log('private/ нет: собрана обычная версия, шкаф закрыт'); process.exit(0); }
const file = path.join(out, 'config.json'), config = JSON.parse(fs.readFileSync(file, 'utf8')), over = JSON.parse(fs.readFileSync(overlay, 'utf8'));
fs.writeFileSync(file, JSON.stringify({ ...config, ...over }, null, 2));
// only what hangs on the rail; the other prepared photos stay at home
const { items } = JSON.parse(fs.readFileSync(path.join(ready, 'wardrobe.json'), 'utf8')), rail = over.wardrobe?.rail ?? items.map((i) => i.id);
fs.mkdirSync(path.join(out, 'wardrobe'), { recursive: true });
for (const name of ['wardrobe.json', ...items.filter((i) => rail.includes(i.id)).map((i) => i.photo)]) fs.copyFileSync(path.join(ready, name), path.join(out, 'wardrobe', name));
console.log(`закрытая копия с фото: ${out}`);
