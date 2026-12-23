#!/usr/bin/env node
// Проверяет prep-scan --shoes на сгенерированных парах: сколько туфель и подошв уцелело, сколько пола
// и мусора осталось, ровно ли пара встала (центр, пол, носки вперёд, длина). Код выхода 1, если что-то не так.
//   node tools/check-prep-shoes.mjs [номера случаев через запятую]
import { testShoes, KIND } from './make-test-shoes.mjs';
import { prepShoes, lighten } from './lib/prep-shoes.mjs';

const CASES = [
  { seed: 1 }, { seed: 2, colour: 'чёрный' }, { seed: 3, colour: 'белый' }, { seed: 4, dark: true }, { seed: 5, dark: true, colour: 'чёрный' }, { seed: 6, touching: true }, { seed: 7, touching: true, dark: true, colour: 'чёрный' }, { seed: 11, colour: 'белый', dark: true },
];
const only = process.argv[2]?.split(',').map(Number);
let bad = 0;
for (const [i, c] of CASES.entries()) {
  if (only && !only.includes(i + 1)) continue;
  const { splats, labels } = testShoes(c), total = Object.values(KIND).map((k) => labels.reduce((a, v) => a + (v === k), 0));
  const notes = [], t0 = Date.now(), r = prepShoes(splats, { note: (t) => notes.push(t) }), ms = Date.now() - t0;
  const left = Object.values(KIND).map((k) => r.kept.reduce((a, id) => a + (labels[id] === k), 0)), share = (k) => left[k] / total[k];
  const s = r.splats, of = (k) => r.kept.map((id, j) => (labels[id] === k ? j : -1)).filter((j) => j >= 0);
  const range = (col, ids) => { const v = ids.map((j) => col[j]).sort((a, b) => a - b); return [v[Math.floor(v.length * 0.002)], v[Math.floor(v.length * 0.998)]]; };
  const sole = of(KIND.sole), shoe = [...sole, ...of(KIND.upper)], x = range(s.x, shoe), y = range(s.y, sole), z = range(s.z, shoe);
  const topAt = (a, b) => { const v = of(KIND.upper).filter((j) => s.z[j] > a && s.z[j] < b).map((j) => s.y[j]).sort((p, q) => p - q); return v[Math.floor(v.length * 0.95)] || 0; };
  const toes = topAt(z[0], z[0] + 0.08) > topAt(z[1] - 0.08, z[1]) + 0.01, junk = (r.kept.length - shoe.length) / r.kept.length, lite = lighten(s, 14000);
  const tests = [['подошвы', share(KIND.sole) > 0.985], ['верх', share(KIND.upper) > 0.985], ['лишнее', junk < 0.012], ['центр', Math.abs(x[0] + x[1]) < 0.008 && Math.abs(z[0] + z[1]) < 0.008], ['на полу', Math.abs(y[0]) < 0.003], ['носки вперёд', toes], ['лёгкая', lite.count > 9000 && lite.count <= 14000]];
  const wrong = tests.filter(([, ok]) => !ok).map(([n]) => n); bad += wrong.length;
  console.log(`${i + 1}. ${c.colour ?? 'коричневый'}${c.dark ? ', тёмный пол' : ''}${c.touching ? ', вплотную' : ''}: подошвы ${(share(KIND.sole) * 100).toFixed(1)} %, верх ${(share(KIND.upper) * 100).toFixed(1)} %, лишнего ${(junk * 100).toFixed(2)} % (пол ${left[0]}, коробка ${left[3]}, дымка ${left[4]}, плавуны ${left[5]}, отражение ${left[6]}); центр ${((x[0] + x[1]) * 500).toFixed(1)} / ${((z[0] + z[1]) * 500).toFixed(1)} мм, низ ${(y[0] * 1000).toFixed(1)} мм, глубина ${((z[1] - z[0]) * 100).toFixed(1)} см; лёгкая ${lite.count}; ${ms} мс${notes.length ? `; «${notes.join('», «')}»` : ''} ${wrong.length ? `— НЕ ТАК: ${wrong.join(', ')}` : '— верно'}`);
}
process.exit(bad ? 1 : 0);
