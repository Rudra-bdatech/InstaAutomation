import { doodleWallpaper, DOODLE_TILE } from './chatThemes';

/* What sits around the login robot: the drifting doodle wallpaper and, around Christmas, snow and
   a Santa hat. Everything moves by `transform` only, so it costs the browser next to nothing. */

/** From 15 December until the end of 1 January. */
export function isFestive(now = new Date()): boolean {
  return (now.getMonth() === 11 && now.getDate() >= 15) || (now.getMonth() === 0 && now.getDate() === 1);
}

// One snow layer: a tile of soft dots, repeated, that slides down by exactly one tile.
const snowTile = (size: number, dots: [number, number, number][], alpha: number) =>
  dots
    .map(
      ([x, y, r]) =>
        `radial-gradient(circle ${r}px at ${x}px ${y}px, rgba(255,255,255,${alpha}) 0 45%, transparent 100%) 0 0 / ${size}px ${size}px`,
    )
    .join(', ');
const SNOW = [
  { size: 220, seconds: 26, sway: 14, alpha: 0.35, dots: [[24, 30, 1.6], [96, 118, 1.3], [160, 60, 1.7], [198, 190, 1.4], [58, 176, 1.5]] },
  { size: 340, seconds: 24, sway: 24, alpha: 0.5, dots: [[60, 80, 2.4], [250, 40, 2.1], [170, 220, 2.6], [310, 290, 2.2]] },
  { size: 520, seconds: 22, sway: 38, alpha: 0.65, dots: [[110, 140, 3.6], [400, 90, 3.1], [280, 380, 3.9]] },
] as { size: number; seconds: number; sway: number; alpha: number; dots: [number, number, number][] }[];

export function LoginBackdrop({ festive }: { festive: boolean }) {
  return (
    <div className="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden>
      <style>{`
        @keyframes ha-drift { to { transform: translate3d(${DOODLE_TILE}px, ${DOODLE_TILE}px, 0); } }
        @keyframes ha-snow { to { transform: translate3d(0, var(--tile), 0); } }
        @keyframes ha-sway { from { transform: translate3d(calc(var(--sway) * -1), 0, 0); } to { transform: translate3d(var(--sway), 0, 0); } }
        @media (prefers-reduced-motion: reduce) { .ha-snow { display: none; } }
      `}</style>
      <div
        className="ha-anim absolute"
        style={{
          inset: `-${DOODLE_TILE}px 0 0 -${DOODLE_TILE}px`,
          background: `${doodleWallpaper('#17201c')} 0 0 / ${DOODLE_TILE}px ${DOODLE_TILE}px`,
          animation: 'ha-drift 150s linear infinite',
        }}
      />
      {/* Darker edges, and the green glow behind the robot. */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(60% 50% at 50% 42%, rgba(52,211,153,0.10), transparent 70%), radial-gradient(75% 75% at 50% 45%, transparent 35%, rgba(7,7,8,0.85) 100%)',
        }}
      />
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
      style={{ right: -22, top: -52, transform: 'rotate(24deg)', filter: 'drop-shadow(0 6px 8px rgba(0,0,0,.45))', zIndex: 2 }}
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
