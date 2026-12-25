// ---------------------------------------------------------------- original doodle art
// Our own line drawings (not WhatsApp's art), packed densely in the same spirit: lots of small
// everyday icons, each tilted a little, repeating seamlessly. All drawn on a 24×24 grid.

// The website chatbot has the same drawing as a file: app/widget/doodles.svg. Change both together.
const ICONS: Record<string, string> = {
  bubble: 'M3 6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-7l-5 4v-4H6a3 3 0 0 1-3-3z',
  mail: 'M3 6a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM3.5 6l8.5 7 8.5-7',
  star: 'M12 3l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.4l-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z',
  heart: 'M12 20s-8-4.9-8-10.5A4.5 4.5 0 0 1 12 6.8a4.5 4.5 0 0 1 8 2.7C20 15.1 12 20 12 20z',
  plane: 'M3 11l18-7-6 17-3.5-6.5zM11.5 14.5L21 4',
  smile: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM8.5 14.5c2 2 5 2 7 0M9 9.5h.01M15 9.5h.01',
  bell: 'M5 17h14l-1.5-2.5V10a5.5 5.5 0 0 0-11 0v4.5zM10 20a2 2 0 0 0 4 0',
  phone: 'M8 3h8a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 16 21H8a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 8 3zM11 18h2',
  sparkle: 'M12 3c.7 4.3 2.4 6.3 7 7-4.6.7-6.3 2.7-7 7-.7-4.3-2.4-6.3-7-7 4.6-.7 6.3-2.7 7-7z',
  check: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM8 12.5l2.7 2.7L16 9.5',
  globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  camera: 'M4 8h3l1.5-2.5h7L17 8h3v11H4zM15.5 13a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0z',
  music: 'M9 18V6l10-2v12M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM19 16a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z',
  cloud: 'M7 18a4 4 0 0 1-.6-8A5.5 5.5 0 0 1 17 9a4.5 4.5 0 0 1 .5 9z',
  moon: 'M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z',
  sun: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4',
  cup: 'M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5zM16 10h1.5a2.5 2.5 0 0 1 0 5H16M8 3c-1 1.5 1 2.5 0 4M12 3c-1 1.5 1 2.5 0 4',
  gift: 'M4 9h16v4H4zM5.5 13h13v7h-13zM12 9v11M12 9c-2-4-6-3-5 0M12 9c2-4 6-3 5 0',
  key: 'M10 14a4 4 0 1 1-1.2-2.8L19 1M15 5l2 2M17 3l2 2',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  pin: 'M12 21s-6-6.3-6-11a6 6 0 0 1 12 0c0 4.7-6 11-6 11zM14 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 7v5l3 2',
  umbrella: 'M3 12a9 9 0 0 1 18 0zM12 12v6a2 2 0 0 1-4 0',
  leaf: 'M5 19C5 10 10 5 19 5c0 9-5 14-14 14zM5 19l8-8',
  flower: 'M12 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zm0 0a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zm0 0a2.5 2.5 0 1 0-2.5 2.5M12 9a2.5 2.5 0 1 1 2.5 2.5M12 14v7M12 18c-2 0-3-1-4-2',
  cake: 'M5 12h14v8H5zM5 15.5c2.3 1.5 4.7 1.5 7 0s4.7-1.5 7 0M12 12V9M12 5.5c.8.9.8 1.8 0 2.5-.8-.7-.8-1.6 0-2.5',
  balloon: 'M12 15c-3 0-5-2.7-5-6a5 5 0 0 1 10 0c0 3.3-2 6-5 6zM12 15l-1 2h2zM12 17c0 2-2 2-2 4',
  headphones: 'M4 15v-3a8 8 0 0 1 16 0v3M4 15h3v5H4zM17 15h3v5h-3z',
  wifi: 'M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.5 16a5 5 0 0 1 7 0M12 19.5h.01',
  clip: 'M20 11l-8.5 8.5a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7L9.2 17.2a1.7 1.7 0 0 1-2.4-2.4L14.5 7',
  bulb: 'M9 17h6M10 20h4M12 3a6 6 0 0 0-3.5 10.9V17h7v-3.1A6 6 0 0 0 12 3z',
  search: 'M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0zM14.5 14.5L20 20',
  pencil: 'M4 20l1-5L16 4l4 4L9 19zM14 6l4 4',
  book: 'M4 5a2 2 0 0 1 2-2h13v15H6a2 2 0 0 0-2 2zM4 20a2 2 0 0 0 2 1h13v-3',
  rocket: 'M12 3c4 2 5.5 6 5 10l-2.5 3h-5L7 13c-.5-4 1-8 5-10zM13.5 9.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zM9.5 16l-2 4M14.5 16l2 4M12 17v4',
  crown: 'M4 17l-1-10 5 4 4-6 4 6 5-4-1 10zM4 20h16',
  fish: 'M3 12c3-5 10-6 15 0-5 6-12 5-15 0zM18 12l3-3v6zM8 11h.01',
  pizza: 'M3 6c6-4 12-4 18 0L12 21zM4.6 8.6c5-3 9.8-3 14.8 0M11 12a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 0 1 2.4 0zM15.4 11a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 0 1 2.4 0zM13 16a1 1 0 1 1-2 0 1 1 0 0 1 2 0z',
  cactus: 'M10 18V6a2 2 0 0 1 4 0v12M10 14H8a2 2 0 0 1-2-2v-2M14 12h2a2 2 0 0 0 2-2V8M7 18h10l-1 3.5H8zM12 7v1M12 11v1',
  tent: 'M12 4L3 20h18zM12 10l-4 10M12 10l4 10M12 4l1.5-2M2 20h20',
  beachball: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 3c-5 5-5 13 0 18M12 3c6 4 7 9 6.5 15M12 3c-4 1-7 4-8.6 7.5',
  paw: 'M12 12c3 0 5.5 3 5.5 5.5 0 3-3 2.5-5.5 2.5s-5.5.5-5.5-2.5C6.5 15 9 12 12 12zM7 10a1.7 2.2 0 1 1-3.4 0A1.7 2.2 0 0 1 7 10zM11 6.5a1.7 2.3 0 1 1-3.4 0 1.7 2.3 0 0 1 3.4 0zM16.4 6.5a1.7 2.3 0 1 1-3.4 0 1.7 2.3 0 0 1 3.4 0zM20.4 10a1.7 2.2 0 1 1-3.4 0 1.7 2.2 0 0 1 3.4 0z',
  sailboat: 'M3 16h18l-3 4H6zM12 3v13M12 4l7 10h-7M12 6l-6 8h6',
  icecream: 'M7 10a5 5 0 0 1 10 0c1 0 1 1.5 0 1.5H7C6 11.5 6 10 7 10zM7.7 11.5L12 21l4.3-9.5M9 14.5l3-3M10.5 17.5l5-5',
  mushroom: 'M3 12a9 8 0 0 1 18 0zM9.5 12v6a2.5 2.5 0 0 0 5 0v-6M9 8.5a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 0 1 2.4 0zM14 7a1.4 1.4 0 1 1-2.8 0A1.4 1.4 0 0 1 14 7z',
  cat: 'M5 10V4l4 3h6l4-3v6c1 6-3 9-7 9s-8-3-7-9zM9 11.5h.01M15 11.5h.01M10.5 14.5c.5 1 1.5 1 1.5 0 0 1 1 1 1.5 0M2 12.5l4 .8M2.5 16l3.7-.8M22 12.5l-4 .8M21.5 16l-3.7-.8',
  dice: 'M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM8.5 8.5h.01M15.5 8.5h.01M12 12h.01M8.5 15.5h.01M15.5 15.5h.01',
  snail: 'M2 19h15c2.5 0 4-1.5 4-4v-4M21 11l1-3.5M20 11l-1.5-3.2M17 19a7 7 0 1 0-11.5 0M14.5 14.5a3.3 3.3 0 1 0-3.3 3.3M11.5 14.5h-.5',
  house: 'M4 11l8-7 8 7v9H4zM10 20v-6h4v6M16.5 7.8V4.5h2v5M6.5 13h1.5v2H6.5zM16 13h1.5v2H16z',
  avocado: 'M12 2.5c3 0 4 3.5 5 7 2 6.5-1 12-5 12s-7-5.5-5-12c1-3.5 2-7 5-7zM12 5c2 0 2.7 2.5 3.4 5.5 1.3 5-.8 8.7-3.4 8.7s-4.7-3.7-3.4-8.7C9.3 7.5 10 5 12 5zM14.5 14.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z',
  donut: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM7 7.5l1 1M12.5 5l-.5 1.5M17 8l-1.3.8M18 13l-1.5-.5M14.5 18l-.5-1.5M8.5 17l.8-1.3M5.5 13.5l1.5-.3',
  robot: 'M6 9h12a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 18 19H6a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 6 9zM12 9V5.5M13 4.5a1 1 0 1 1-2 0 1 1 0 0 1 2 0zM10 12.5a1 1 0 1 1-2 0 1 1 0 0 1 2 0zM16 12.5a1 1 0 1 1-2 0 1 1 0 0 1 2 0zM9.5 16h5M2.5 12v4M21.5 12v4',
  bicycle: 'M9 16a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0zM22 16a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0zM5.5 16l4-7h6l3 7M9.5 9l3 7h-7M12.5 16l3-7M8 7h3M15.5 9l-1-3H17',
  carrot: 'M14 8c3 2 2 5-1 8s-6 5-9 5c0-3 2-6 5-9s4-5 5-4zM14 9c-.5-3 .5-5 2.5-6M14.5 9c2-2.5 4-3 6-2M8.5 13l2 2M6.5 16.5l1.5 1.5M12 11l1.5 1.5',
  dot: 'M12 10.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z',
  ring: 'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  squiggle: 'M3 13c2-3 4-3 6 0s4 3 6 0 4-3 6 0',
};
const ICON_NAMES = Object.keys(ICONS).filter((k) => k !== 'dot' && k !== 'ring' && k !== 'squiggle');

export const TILE = 540;

// Places icons with a seeded random scatter that keeps a small gap, so every visit draws the
// same pattern: first the big drawings, then medium ones, then little shapes in what is left.
// Icons near an edge are drawn again on the far side, so the tile repeats seamlessly.
const DOODLE_LAYOUT: string = (() => {
  let seed = 20261223;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const placed: { x: number; y: number; r: number }[] = [];
  const parts: string[] = [];
  const wrapDist = (a: number, b: number) => {
    const d = Math.abs(a - b);
    return Math.min(d, TILE - d);
  };
  const LITTLE = ['ring', 'ring', 'sparkle', 'dot', 'squiggle', 'star', 'heart', 'ring', 'cloud', 'sparkle'];
  let used = 0;
  const scatter = (names: string[], tries: number, min: number, max: number, gap: number) => {
    for (let t = 0; t < tries; t++) {
      const size = min + rand() * (max - min);
      const r = size * 0.47;
      const x = rand() * TILE;
      const y = rand() * TILE;
      if (placed.some((p) => Math.hypot(wrapDist(p.x, x), wrapDist(p.y, y)) < p.r + r + gap)) continue;
      placed.push({ x, y, r });
      // A step that shares no factor with the list's length visits every icon before repeating.
      const name = names[(used++ * 7) % names.length];
      const rot = Math.round((rand() - 0.5) * 50);
      const scale = size / 24;
      // The same thin line whatever the size.
      const line = (1.15 / scale).toFixed(2);
      for (const dx of [0, -TILE, TILE]) {
        for (const dy of [0, -TILE, TILE]) {
          const cx = x + dx;
          const cy = y + dy;
          const edge = size * 0.75;
          if (cx < -edge || cx > TILE + edge || cy < -edge || cy > TILE + edge) continue;
          parts.push(
            `<use href="#${name}" stroke-width="${line}" transform="translate(${cx.toFixed(1)} ${cy.toFixed(1)}) rotate(${rot}) scale(${scale.toFixed(3)}) translate(-12 -12)"/>`,
          );
        }
      }
    }
  };
  scatter(ICON_NAMES, 900, 46, 62, 2);
  scatter(ICON_NAMES, 1500, 26, 36, 2);
  scatter(LITTLE, 4000, 9, 16, 2);
  const defs = Object.entries(ICONS).map(([id, d]) => `<path id="${id}" d="${d}"/>`).join('');
  return `<defs>${defs}</defs>${parts.join('')}`;
})();

export function doodle(stroke: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE}" height="${TILE}" fill="none" stroke="${stroke}" stroke-linecap="round" stroke-linejoin="round">${DOODLE_LAYOUT}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
