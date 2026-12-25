import { useEffect } from 'react';
import { LiveFrost } from './LiveFrost';

// The chats' doodle wallpaper as a ready-made file (doodles.ts would have to draw it first).
const DOODLE_TILE = 540;
const WALLS = { dark: '/widget/doodles/171c25.svg', light: '/widget/doodles/86c2fc.svg' };

/* Every colour of the login page that differs between dark and light. The robot's screen (visor and
   password button) is the same in both: its glowing eyes need a dark screen. */
const COLOURS = `
  .ha-login {
    --ha-bg: #070708; --ha-ink: #fff; --ha-muted: #a1a1aa; --ha-label: #71717a;
    --ha-ok: #45a3ff; --ha-ok-soft: #8cc7ff; --ha-bad: #fb7185; --ha-warn: #fcd34d;
    --ha-field: rgba(255,255,255,.04); --ha-edge: rgba(255,255,255,.1); --ha-line: rgba(255,255,255,.08);
    --ha-head: linear-gradient(180deg, #17181b 0%, #111214 100%); --ha-ear: #1b1c20; --ha-stem: rgba(255,255,255,.14); --ha-off: #2b2d31;
    --ha-head-shadow: 0 30px 80px -20px rgba(0,0,0,.8), inset 0 1px 0 rgba(255,255,255,.06);
    --ha-snow: 255 255 255; --ha-hat-shadow: rgba(0,0,0,.45);
    --ha-button: #0071e3; --ha-button-ink: #fff; --ha-button-shadow: 0 8px 24px -8px rgba(10,132,255,.65);
    --ha-ice: #b5dbff;
    --ha-bulb: #45a3ff; --ha-word: 300;
    --ha-wall: url('${WALLS.dark}');
    --ha-glow: radial-gradient(60% 50% at 50% 42%, rgba(10,132,255,.14), transparent 70%), radial-gradient(75% 75% at 50% 45%, transparent 35%, rgba(7,7,8,.85) 100%);
  }
  html[data-theme='light'] .ha-login {
    --ha-bg: #5aa9f8; --ha-ink: #0a0d12; --ha-muted: #3f4651; --ha-label: #5a6370;
    --ha-ok: #0a6fdb; --ha-ok-soft: #0a84ff; --ha-bad: #e11d48; --ha-warn: #b45309;
    --ha-field: rgba(15,40,80,.045); /* see-through: the letters are drawn behind it */
    --ha-edge: rgba(10,28,56,.24); --ha-line: rgba(10,28,56,.06);
    --ha-head: linear-gradient(180deg, #fff 0%, #f8fafd 100%); --ha-ear: #0b0e14; --ha-stem: #0b0e14; --ha-off: #2f5380;
    --ha-head-shadow: 0 40px 80px -24px rgba(4,40,95,.55), 0 6px 20px rgba(4,40,95,.14);
    --ha-snow: 255 255 255; --ha-hat-shadow: rgba(4,28,64,.35);
    --ha-button: #0b0e14; --ha-button-ink: #fff; --ha-button-shadow: 0 12px 26px -10px rgba(4,28,64,.6);
    --ha-ice: #fff;
    --ha-bulb: #fff; --ha-word: 400;
    --ha-wall: url('${WALLS.light}');
    --ha-glow: radial-gradient(55% 60% at 50% 45%, rgba(236,246,255,.75), transparent 75%), linear-gradient(160deg, rgba(125,196,255,.35), transparent 45%, rgba(10,82,190,.45) 100%);
  }
`;

/* What sits around the login robot: the drifting doodle wallpaper and, while FESTIVE, snow and
   a Santa hat. Everything moves by `transform` only, so it costs the browser next to nothing. */

/** Snow, ice crystals and a Santa hat. They stay on until someone turns this off. */
export const FESTIVE = true;

// One snow layer: a tile of soft dots, repeated, that slides down by exactly one tile.
const snowTile = (size: number, dots: [number, number, number][], alpha: number) =>
  dots
    .map(
      ([x, y, r]) =>
        `radial-gradient(circle ${r}px at ${x}px ${y}px, rgb(var(--ha-snow) / ${alpha}) 0 45%, transparent 100%) 0 0 / ${size}px ${size}px`,
    )
    .join(', ');
const SNOW = [
  { size: 220, seconds: 26, sway: 14, alpha: 0.35, dots: [[24, 30, 1.6], [96, 118, 1.3], [160, 60, 1.7], [198, 190, 1.4], [58, 176, 1.5]] },
  { size: 340, seconds: 24, sway: 24, alpha: 0.5, dots: [[60, 80, 2.4], [250, 40, 2.1], [170, 220, 2.6], [310, 290, 2.2]] },
] as { size: number; seconds: number; sway: number; alpha: number; dots: [number, number, number][] }[];

/* Ice crystals. An arm is a line with pairs of side branches (how far along, how long); six arms
   make a snowflake. Some form while they fall: first the plate in the middle, then the arms
   grow out of it, then the branches sprout, the inner ones first. */
const line = (x: number, y: number, angle: number, length: number) => {
  const a = (angle * Math.PI) / 180;
  const to = [x + Math.cos(a) * length, y + Math.sin(a) * length];
  return { to, d: `M${x.toFixed(1)} ${y.toFixed(1)}L${to[0].toFixed(1)} ${to[1].toFixed(1)}` };
};
/** The pieces in the order they grow. All lines of a piece are equally long, so they grow together. */
const flake = (branches: [number, number][], heart: number) => {
  const sixTimes = (draw: (arm: number) => string) => [0, 60, 120, 180, 240, 300].map(draw).join('');
  const from = (arm: number, at: number) => line(0, 0, arm, at).to;
  return [
    { length: heart, d: sixTimes((arm) => line(from(arm, heart)[0], from(arm, heart)[1], arm + 120, heart).d) },
    { length: 46, d: sixTimes((arm) => line(0, 0, arm, 46).d) },
    ...branches.map(([at, length]) => ({
      length,
      d: sixTimes((arm) => [-60, 60].map((side) => line(from(arm, at)[0], from(arm, at)[1], arm + side, length).d).join('')),
    })),
  ];
};
// When each piece grows, in percent of the fall (a flake comes into view at about 5).
const GROWS = [[4, 9], [8, 19], [15, 21], [18, 24], [21, 27]];
const FORMING = GROWS.map(
  ([start, end], i) =>
    `@keyframes ha-form-${i} { 0%, ${start}% { stroke-dashoffset: var(--hidden); animation-timing-function: cubic-bezier(.3,.6,.3,1); } ${end}%, 100% { stroke-dashoffset: 0; } }`,
).join('\n');
const FLAKES = [
  flake([[20, 10], [30, 13], [39, 7]], 11),
  flake([[17, 15], [34, 9]], 8),
  flake([[25, 17], [38, 6]], 16),
];
// Mostly beside the robot, where they can be seen. `wide` ones are left out on phones;
// `forms` ones, the bigger, are made live while they fall (they start near the top,
// so it is seen right after the page opens) and the others are ready from the start.
const CRYSTALS = [
  { left: 5, size: 38, seconds: 30, start: 0.05, turn: 200, shape: 0, wide: false, forms: true },
  { left: 14, size: 20, seconds: 23, start: 0.62, turn: -260, shape: 1, wide: true, forms: false },
  { left: 22, size: 54, seconds: 38, start: 0.88, turn: 150, shape: 2, wide: true, forms: true },
  { left: 30, size: 24, seconds: 26, start: 0.88, turn: -220, shape: 0, wide: false, forms: false },
  { left: 45, size: 18, seconds: 22, start: 0.3, turn: 240, shape: 1, wide: true, forms: false },
  { left: 62, size: 22, seconds: 25, start: 0.05, turn: -240, shape: 2, wide: false, forms: false },
  { left: 71, size: 30, seconds: 28, start: 0.7, turn: 210, shape: 1, wide: true, forms: false },
  { left: 80, size: 58, seconds: 40, start: 0.03, turn: -140, shape: 0, wide: true, forms: true },
  { left: 87, size: 34, seconds: 29, start: 0.94, turn: 190, shape: 2, wide: false, forms: true },
  { left: 95, size: 19, seconds: 21, start: 0.95, turn: -270, shape: 1, wide: true, forms: false },
];

function Ice() {
  return CRYSTALS.map((c) => {
    // One clock for the fall, the turning and the forming.
    const clock = `${c.seconds}s linear -${c.seconds * c.start}s infinite`;
    return (
      <div
        key={c.left}
        className={`ha-snow absolute -top-16 h-[calc(100%+8rem)] ${c.wide ? 'max-sm:hidden' : ''}`}
        style={{ left: `${c.left}%`, animation: `ha-fall ${clock}` }}
      >
        <svg
          viewBox="-50 -50 100 100"
          width={c.size}
          height={c.size}
          className="block overflow-visible"
          style={{ ['--turn' as string]: `${c.turn}deg`, animation: `ha-turn ${clock}` }}
        >
          <g
            fill="none"
            stroke="var(--ha-ice)"
            strokeWidth={c.size > 30 ? 2.6 : 4}
            strokeLinecap="round"
            opacity={c.size > 30 ? 0.85 : 0.65}
            style={{ animation: c.forms ? `ha-glint ${clock}` : undefined }}
          >
            {FLAKES[c.shape].map((piece, i) => (
              <path
                key={i}
                d={piece.d}
                strokeDasharray={c.forms ? `${piece.length + 1} 200` : undefined}
                style={c.forms ? { ['--hidden' as string]: piece.length + 8, animation: `ha-form-${i} ${clock}` } : undefined}
              />
            ))}
          </g>
        </svg>
      </div>
    );
  });
}

export function LoginBackdrop({ festive }: { festive: boolean }) {
  // The other theme's wallpaper, so it is there at once when the antenna is tapped.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      for (const src of Object.values(WALLS)) new Image().src = src;
    }, 3000);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <div className="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden>
      <style>{COLOURS}</style>
      <style>{`
        @keyframes ha-drift { to { transform: translate3d(${DOODLE_TILE}px, ${DOODLE_TILE}px, 0); } }
        @keyframes ha-snow { to { transform: translate3d(0, var(--tile), 0); } }
        @keyframes ha-fall { to { transform: translate3d(0, 100%, 0); } }
        ${FORMING}
        @media (max-width: 640px) { .ha-frost { zoom: .6; } }
        /* Finished: a small glint. */
        @keyframes ha-glint { 0%, 27% { transform: none; } 28.5% { transform: scale(1.16); } 31%, 100% { transform: none; } }
        @keyframes ha-turn { to { transform: rotate(var(--turn)); } }
        @keyframes ha-sway { from { transform: translate3d(calc(var(--sway) * -1), 0, 0); } to { transform: translate3d(var(--sway), 0, 0); } }
        @media (prefers-reduced-motion: reduce) { .ha-snow { display: none; } }
      `}</style>
      <div
        className="ha-anim absolute"
        style={{
          inset: `-${DOODLE_TILE}px 0 0 -${DOODLE_TILE}px`,
          background: `var(--ha-wall) 0 0 / ${DOODLE_TILE}px ${DOODLE_TILE}px`,
          animation: 'ha-drift 150s linear infinite',
        }}
      />
      {/* Calmer edges, and the blue glow behind the robot. */}
      <div
        className="absolute inset-0"
        style={{ background: 'var(--ha-glow)' }}
      />
      {festive && <Ice />}
      {festive && <LiveFrost />}
      {festive &&
        SNOW.map((l) => (
          <div
            key={l.size}
            className="ha-snow absolute"
            style={{
              inset: `0 -${l.sway}px`,
              animation: `ha-sway ${l.seconds / 4}s ease-in-out infinite alternate`,
              ['--sway' as string]: `${l.sway}px`,
            }}
          >
            <div
              className="absolute"
              style={{
                inset: `-${l.size}px 0 0`,
                background: snowTile(l.size, l.dots, l.alpha),
                animation: `ha-snow ${l.seconds / 2}s linear infinite`,
                ['--tile' as string]: `${l.size}px`,
              }}
            />
          </div>
        ))}
    </div>
  );
}

/** Sits on the robot's top right corner; the tip swings when the head moves. */
export function SantaHat({ swing }: { swing: boolean }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 132 104"
      width="112"
      className="absolute pointer-events-none"
      style={{ right: -22, top: -52, transform: 'rotate(24deg)', filter: 'drop-shadow(0 6px 8px var(--ha-hat-shadow))', zIndex: 2 }}
    >
      <defs>
        <linearGradient id="ha-hat" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#f2475a" />
          <stop offset="1" stopColor="#b3162c" />
        </linearGradient>
      </defs>
      <path d="M18 80 C22 40 44 12 74 12 C86 12 95 17 100 26 C92 34 96 58 104 80 Z" fill="url(#ha-hat)" />
      <path d="M44 74 C46 52 56 34 72 25" fill="none" stroke="#fff" strokeOpacity=".16" strokeWidth="3" strokeLinecap="round" />
      <g className="ha-anim" style={{ transformOrigin: '84px 18px', animation: swing ? 'ha-tip .7s ease' : 'ha-tip-idle 4s ease-in-out infinite' }}>
        <path d="M70 12 C94 8 116 20 121 46 C112 36 102 33 92 36 C88 28 80 18 70 12 Z" fill="#c81d35" />
        <circle cx="120" cy="50" r="10" fill="#f4f4f5" />
        <circle cx="117" cy="47" r="4" fill="#fff" />
      </g>
      <rect x="8" y="74" width="106" height="21" rx="10.5" fill="#f4f4f5" />
      <path d="M18 80 H102" stroke="#fff" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}
