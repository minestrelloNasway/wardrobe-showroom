/**
 * The browser can take the graphics context away at any moment: too little memory, or a long time in
 * the background. The picture then goes blank for good, since everything baked under the loading
 * screen is lost with it. So the hall says so and offers to open again in the light mode.
 */
const HASH = '#lite';

/** The mode to open in: the remembered one, or the light mode where nothing can be remembered. */
export function savedMode() {
  if (location.hash === HASH) return 'lite';
  try { return localStorage.getItem('quality.v2'); } catch { return null; /* storage off (private mode, sandboxed frame) */ }
}

export function saveMode(key) {
  let saved = true;
  try { localStorage.setItem('quality.v2', key); } catch { saved = false; /* not remembered, still applied */ }
  // a mode without storage only has to survive the reload below: the address does
  const hash = key === 'lite' && !saved ? HASH : '';
  if (location.hash === HASH || hash) { try { history.replaceState(null, '', location.pathname + location.search + hash); } catch { if (hash) location.hash = hash; } }
}

export function watchContext(canvas, { isLite, onLost }) {
  let shown = false;
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    if (shown) return;
    shown = true;
    const again = isLite(); // it happened in the light mode already: nothing lighter to offer
    onLost();
    const el = document.createElement('div');
    el.className = 'loader lost';
    el.setAttribute('role', 'alertdialog');
    el.setAttribute('aria-labelledby', 'lost-title');
    el.setAttribute('aria-describedby', 'lost-text');
    el.innerHTML = `
      <div class="loader__inner">
        <h2 class="lost__title" id="lost-title">Картинка пропала</h2>
        <p class="lost__text" id="lost-text">Браузер выгрузил графику зала. Чаще всего ему не хватает памяти. ${again ? 'Зал можно открыть ещё раз.' : 'В лёгком режиме зал занимает меньше.'}</p>
        <button type="button" class="lost__button">${again ? 'Открыть снова' : 'Лёгкий режим'}</button>
      </div>`;
    const b = el.querySelector('button');
    b.addEventListener('click', () => { b.disabled = true; saveMode('lite'); location.reload(); });
    document.body.appendChild(el);
    b.focus({ preventScroll: true });
  });
}
