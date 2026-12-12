// The key to the 2D map's symbols, drawn with the same shapes the canvas uses.
import { esc } from './util.js';
import { SNOW, unitName } from './lore.js';
import { unitPath } from './mapview.js';

/** The key's <li> items, as html. */
export function legendItems() {
  const shape = (type) => `<svg viewBox="0 0 14 14" aria-hidden="true"><path d="${svgPath(type)}"/></svg>`;
  const items = [
    ...['Worker', 'Soldier', 'Archer', 'Scout', 'Trebuchet'].map((type) => [unitName(type), shape(type)]),
    ['Building', '<svg viewBox="0 0 14 14" aria-hidden="true"><rect x="1" y="1" width="12" height="12"/></svg>'],
    ['Under construction', '<svg viewBox="0 0 14 14" aria-hidden="true"><rect class="hollow" x="1.5" y="1.5" width="11" height="11"/><path class="hollow" d="M1.5 9.5l8-8M4.5 12.5l8-8"/></svg>'],
    SNOW
      ? ['Grubs', '<svg viewBox="0 0 14 14" aria-hidden="true"><path class="grub" d="M10.5 3.4A5 5 0 1 0 12 7"/></svg>']
      : ['Ore', '<svg viewBox="0 0 14 14" aria-hidden="true"><path class="ore" d="M7 1l5 4.5-2 7.5H4L2 5.5z"/></svg>'],
  ];
  return { __html: items.map(([label, svg]) => `<li>${svg}${esc(label)}</li>`).join('') };
}

/** SVG path matching the canvas unit shapes (via a recording context). */
function svgPath(type) {
  let d = '';
  const rec = {
    moveTo: (x, y) => { d += `M${x.toFixed(2)} ${y.toFixed(2)}`; },
    lineTo: (x, y) => { d += `L${x.toFixed(2)} ${y.toFixed(2)}`; },
    closePath: () => { d += 'Z'; },
    rect: (x, y, w, h) => { d += `M${x} ${y}h${w}v${h}h${-w}Z`; },
    arc: (cx, cy, r) => { d += `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`; },
  };
  unitPath(rec, type, 7, 7, 6);
  return d;
}
