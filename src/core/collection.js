import { assetUrl } from './assets.js';
import { STYLES } from '../scene/styles.js';

/**
 * «Коллекция»: every look as a preview tile. Pick a place (chips 1…N), tap a look, and it goes
 * there; if it stood elsewhere, the two swap. Without a `preview` image in config.json a tile
 * gets a quiet drawn placeholder in the tone of its style.
 */
const TONES = {
  neutral: ['#ece5da', '#d9cfc1'],
  'old-money': ['#e9dcc8', '#cdb79a'],
  'smart-casual': ['#e6e2dc', '#c9c2b8'],
  casual: ['#efe8dc', '#dccfbb'],
  streetwear: ['#e1e1df', '#bdbcb8'],
  formal: ['#d6d2cc', '#9e9890'],
};

const FIGURE_SVG = `<svg viewBox="0 0 60 120" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
  <ellipse cx="30" cy="13" rx="7" ry="9"/><path d="M27 22v4M33 22v4"/>
  <path d="M15 34c3-6 9-8 15-8s12 2 15 8l3 30M15 34l-3 30M21 40v26l-1 46M39 40v26l1 46M21 66h18M30 70v42"/></g></svg>`;

export class Collection {
  /**
   * @param {object} o
   * @param {Array} o.looks          looks from the config
   * @param {number} o.placeCount
   * @param {() => (string|null)[]} o.getAssignment place index -> look id
   * @param {(place:number, lookId:string) => void} o.onAssign
   * @param {() => void} o.onReset
   * @param {() => void} [o.onToggle] after the sheet opens or closes
   */
  constructor({ looks, placeCount, getAssignment, onAssign, onReset, onToggle }) {
    Object.assign(this, { looks, placeCount, getAssignment, onAssign, onReset, onToggle });
    this.el = document.getElementById('collection');
    this.grid = document.getElementById('col-grid');
    this.chips = document.getElementById('col-places');
    this.selected = 0;
    document.getElementById('col-count').textContent = plural(looks.length, 'образ', 'образа', 'образов');
    this.el.querySelector('.sheet__close').addEventListener('click', () => this.close());
    document.getElementById('col-reset').addEventListener('click', () => { this.onReset(); this.render(); });
    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
    for (let i = 0; i < placeCount; i++) {
      const b = document.createElement('button');
      b.textContent = String(i + 1);
      b.addEventListener('click', () => { this.selected = i; this.render(); });
      this.chips.appendChild(b);
    }
    this.tiles = looks.map((look) => this.tile(look));
    this.tiles.forEach((t) => this.grid.appendChild(t.el));
  }

  tile(look) {
    const el = document.createElement('button');
    el.className = 'tile';
    const [a, b] = TONES[look.styleKey] || TONES.neutral;
    const img = document.createElement('div');
    img.className = 'tile__img';
    if (look.preview) {
      const im = new Image();
      im.alt = '';
      im.loading = 'lazy';
      im.decoding = 'async';
      im.src = /^(https?:)?\/\//.test(look.preview) ? look.preview : assetUrl(look.preview.replace(/^\.?\//, ''));
      img.appendChild(im);
    } else {
      img.style.background = `linear-gradient(160deg, ${a}, ${b})`;
      img.innerHTML = FIGURE_SVG;
    }
    const name = document.createElement('div');
    name.className = 'tile__name';
    name.textContent = look.name;
    const meta = document.createElement('div');
    meta.className = 'tile__meta';
    el.append(img, name, meta);
    el.addEventListener('click', () => this.onAssign(this.selected, look.id));
    return { el, meta, look };
  }

  open(place = this.selected) {
    this.selected = Math.max(0, Math.min(this.placeCount - 1, place));
    this.render();
    this.el.hidden = false;
    // opened from the keyboard (its focus ring is showing): focus goes into the sheet, on «Закрыть».
    // After a tap it stays put, so a phone never shows a ring on «×»
    this.opener = document.activeElement;
    let fromKeyboard = false;
    try { fromKeyboard = !!this.opener?.matches(':focus-visible'); } catch { /* no :focus-visible: leave focus alone */ }
    requestAnimationFrame(() => {
      this.el.classList.add('is-open');
      if (fromKeyboard) this.el.querySelector('.sheet__close').focus({ preventScroll: true });
    });
    this.isOpen = true;
    this.onToggle?.();
  }

  close() {
    this.el.classList.remove('is-open');
    this.isOpen = false;
    // focus left inside a hidden sheet would be lost: hand it back to what opened the sheet
    if (this.el.contains(document.activeElement)) {
      const back = this.opener?.isConnected && this.opener !== document.body ? this.opener : document.querySelector('[data-mode="collection"]');
      back?.focus({ preventScroll: true });
    }
    setTimeout(() => { if (!this.isOpen) this.el.hidden = true; }, 380);
    this.onToggle?.();
  }

  toggle(place) { if (this.isOpen) this.close(); else this.open(place); }

  render() {
    const asg = this.getAssignment();
    [...this.chips.children].forEach((b, i) => {
      b.classList.toggle('is-active', i === this.selected);
      const name = asg[i] ? this.looks.find((l) => l.id === asg[i])?.name : null;
      b.title = name ?? 'Свободно';
      b.setAttribute('aria-label', `Место ${i + 1}: ${name ?? 'свободно'}`);
      b.setAttribute('aria-pressed', String(i === this.selected));
    });
    for (const t of this.tiles) {
      const at = asg.indexOf(t.look.id);
      const style = STYLES[t.look.styleKey]?.label;
      // non-breaking spaces: a narrow tile breaks the line only after the dot, never before the number
      t.meta.textContent = [style, at >= 0 ? `место\u00a0${at + 1}` : 'в\u00a0коллекции'].filter(Boolean).join('\u00a0· ');
      t.el.classList.toggle('is-here', at === this.selected);
      t.el.classList.toggle('is-placed', at >= 0);
    }
  }
}

export function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  const w = m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
  return `${n} ${w}`;
}
