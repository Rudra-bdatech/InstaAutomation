import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { BELL_RING_EVENT } from './NotificationBell';

/*
 * Sidebar icons with small iOS-style spring animations, a family with the notification bell:
 * hollow normally and solid for the page you are on.
 * - When a page becomes the open one, its icon plays a short animation once (about half a
 *   second) that fits what it is: the bell rings, the gear turns, the bars grow, and so on.
 * - The Live Inbox bubble also bounces when a message arrives, together with the bell.
 * - Pressing squeezes the icon, like a tap on iPhone. No hover lift: after a click the mouse
 *   is still over the icon, and a lift there looked like the icon had jumped up.
 * - Nothing loops, and "reduce motion" in the computer's settings turns it all off.
 * The CSS lives here (not index.css) and is added once by <RailIconStyles />.
 */

export type RailIconKind =
  | 'dashboard'
  | 'flows'
  | 'inbox'
  | 'tickets'
  | 'reports'
  | 'contacts'
  | 'knowledge'
  | 'help-center'
  | 'projects'
  | 'team'
  | 'settings'
  | 'bell'
  | 'pop';

const KNOWN = new Set<string>([
  'dashboard',
  'flows',
  'inbox',
  'tickets',
  'reports',
  'contacts',
  'knowledge',
  'help-center',
  'projects',
  'team',
  'settings',
  'bell',
]);

export function railKind(id: string): RailIconKind {
  return (KNOWN.has(id) ? id : 'pop') as RailIconKind;
}

/*
 * Lucide's shapes, drawn here so they can fill in: `ri-f` turns solid on the open page, and
 * `ri-c` (a line) or `ri-h` (a hole) is then cut out of it in the row's own colour.
 */
const GLYPHS: Partial<Record<RailIconKind, ReactNode>> = {
  dashboard: (
    <>
      <rect className="ri-f" x="3" y="3" width="7" height="9" rx="1.5" />
      <rect className="ri-f" x="14" y="3" width="7" height="5" rx="1.5" />
      <rect className="ri-f" x="14" y="12" width="7" height="9" rx="1.5" />
      <rect className="ri-f" x="3" y="16" width="7" height="5" rx="1.5" />
    </>
  ),
  flows: (
    <>
      <path d="M7 11v4a2 2 0 0 0 2 2h4" />
      <rect className="ri-f ri-a" x="3" y="3" width="8" height="8" rx="2" />
      <rect className="ri-f ri-b" x="13" y="13" width="8" height="8" rx="2" />
    </>
  ),
  inbox: <path className="ri-f" d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />,
  tickets: (
    <>
      <path className="ri-f" d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z" />
      <path className="ri-c" d="M13 6v1.5M13 11.2v1.6M13 16.5V18" />
    </>
  ),
  reports: (
    <>
      <path d="M3 3v16a2 2 0 0 0 2 2h16" />
      <path className="ri-bar" d="M8 17v-3" />
      <path className="ri-bar" d="M13 17V5" />
      <path className="ri-bar" d="M18 17V9" />
    </>
  ),
  contacts: (
    <>
      <path className="ri-f" d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle className="ri-f" cx="9" cy="7" r="4" />
      <path className="ri-b" d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path className="ri-b" d="M16 3.13a4 4 0 0 1 0 7.75" />
    </>
  ),
  knowledge: (
    <>
      <path className="ri-f" d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" />
      <path className="ri-c" d="M12 7v14" />
    </>
  ),
  'help-center': (
    <>
      <circle className="ri-f" cx="12" cy="12" r="10" />
      <path className="ri-c" d="m5.4 5.4 3.8 3.8M14.8 9.2l3.8-3.8M14.8 14.8l3.8 3.8M9.2 14.8l-3.8 3.8" />
      <circle className="ri-h" cx="12" cy="12" r="4" />
    </>
  ),
  projects: (
    <>
      <path className="ri-f" d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
      <path className="ri-c" d="M8 10v4M12 10v2M16 10v6" />
    </>
  ),
  team: (
    <>
      <path className="ri-f" stroke="none" d="M10 15H6a4 4 0 0 0-4 4v2h10.5a7 7 0 0 1-2.5-6Z" />
      <path d="M10 15H6a4 4 0 0 0-4 4v2" />
      <circle className="ri-f" cx="9" cy="7" r="4" />
      <g className="ri-cog">
        <circle cx="18" cy="15" r="3" />
        <path d="m21.7 16.4-.9-.3M15.2 13.9l-.9-.3M16.6 18.7l.3-.9M19.1 12.2l.3-.9M19.6 18.7l-.4-1M16.8 12.3l-.4-1M14.3 16.6l1-.4M20.7 13.8l1-.4" />
      </g>
    </>
  ),
  settings: (
    <>
      <path className="ri-f" d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle className="ri-h" cx="12" cy="12" r="3" />
    </>
  ),
};

export function RailIcon({
  icon: Icon,
  kind,
  active,
  className = 'w-4 h-4',
}: {
  /** Drawn for a `kind` without a shape of its own above. */
  icon: LucideIcon;
  kind: RailIconKind;
  /** The icon plays its animation each time this turns true (not on first load). */
  active: boolean;
  className?: string;
}) {
  const [play, setPlay] = useState({ n: 0, opening: false });
  const was = useRef(active);
  useEffect(() => {
    if (active && !was.current) setPlay((p) => ({ n: p.n + 1, opening: true }));
    was.current = active;
  }, [active]);
  useEffect(() => {
    if (kind !== 'inbox') return;
    const bounce = () => setPlay((p) => ({ n: p.n + 1, opening: false }));
    window.addEventListener(BELL_RING_EVENT, bounce);
    return () => window.removeEventListener(BELL_RING_EVENT, bounce);
  }, [kind]);
  const glyph = GLYPHS[kind];
  const state = `${play.n ? ' ri-play' : ''}${play.opening ? ' ri-opening' : ''}${active ? ' ri-on' : ''}`;
  return (
    <span key={play.n} aria-hidden className={`ri ri-${kind}${state} shrink-0`}>
      {glyph ? (
        <svg viewBox="0 0 24 24" className={`${className} overflow-visible`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          {glyph}
        </svg>
      ) : (
        <Icon className={className} />
      )}
    </span>
  );
}

// iOS-like spring: a quick overshoot that settles.
const SPRING = 'cubic-bezier(.34,1.56,.64,1)';

const CSS = `
.ri { display: inline-flex; transition: transform .38s ${SPRING} }
/* Icons sit at fractional pixel positions. An animating icon is drawn on its own layer at the
   exact spot; without this, it snapped to whole pixels when the animation ended, so the icon
   seemed to jump up a hair. Keeping it on its own layer all the time stops that jump. */
.ri svg { will-change: transform; backface-visibility: hidden }
button:active > .ri { transform: scale(.86); transition-duration: .12s }
.ri svg, .ri svg * { transform-box: fill-box; transform-origin: center }

/* Hollow, then solid on the open page. --ri-cut is the colour of that page's row. */
.ri { --ri-cut: #272729 }
:root[data-theme="light"] .ri { --ri-cut: #f5f6f7 }
.ri-f, .ri-h { fill: currentColor; fill-opacity: 0; transition: fill-opacity .26s ease }
.ri-h { fill: var(--ri-cut) }
.ri-c, .ri-h { transition: fill-opacity .26s ease, stroke .26s ease }
.ri-bar { transition: stroke-width .26s ease }
.ri-on .ri-f, .ri-on .ri-h { fill-opacity: 1 }
.ri-on .ri-c, .ri-on .ri-h { stroke: var(--ri-cut) }
.ri-on .ri-bar { stroke-width: 3.2px }
/* The weakest rule here, so a part's own movement wins; those add ri-fill themselves. */
:where(.ri-opening.ri-on) .ri-f { animation: ri-fill .3s ease-out }
@keyframes ri-fill { 0% { fill-opacity: 0 } }

.ri-play svg { animation: ri-pop .5s ${SPRING} }
@keyframes ri-pop { 0% { transform: scale(.7) } 100% { transform: none } }

/* Dashboard: the four tiles pop in one after another */
.ri-play.ri-dashboard svg { animation: none }
.ri-play.ri-dashboard rect { animation: ri-tile .46s ${SPRING} both, ri-fill .3s ease-out }
.ri-play.ri-dashboard rect:nth-child(2) { animation-delay: .06s }
.ri-play.ri-dashboard rect:nth-child(3) { animation-delay: .12s }
.ri-play.ri-dashboard rect:nth-child(4) { animation-delay: .18s }
@keyframes ri-tile { 0% { transform: scale(.25); opacity: .2 } 100% { transform: none; opacity: 1 } }

/* Automations: the two boxes slide out along the connector */
.ri-play.ri-flows svg { animation: none }
.ri-play.ri-flows .ri-a { animation: ri-flow-a .5s ${SPRING} both, ri-fill .3s ease-out }
.ri-play.ri-flows .ri-b { animation: ri-flow-b .5s ${SPRING} .05s both, ri-fill .3s ease-out }
.ri-play.ri-flows path { animation: ri-fade .35s ease-out both }
@keyframes ri-flow-a { 0% { transform: translate(3px, 3px) scale(.7) } 100% { transform: none } }
@keyframes ri-flow-b { 0% { transform: translate(-3px, -3px) scale(.7) } 100% { transform: none } }
@keyframes ri-fade { 0% { opacity: 0 } 100% { opacity: 1 } }

/* Live Inbox: the chat bubble pops up from its tail */
.ri-play.ri-inbox svg { animation: ri-bubble .55s ${SPRING}; transform-origin: 15% 85% }
@keyframes ri-bubble { 0% { transform: scale(.55) rotate(-14deg) } 60% { transform: scale(1.1) rotate(3deg) } 100% { transform: none } }

/* Tickets: a quick tilt, like a ticket being torn */
.ri-play.ri-tickets svg { animation: ri-tilt .55s ease-out }
@keyframes ri-tilt { 0% { transform: none } 30% { transform: rotate(-16deg) scale(1.1) } 65% { transform: rotate(7deg) } 100% { transform: none } }

/* Reports: the bars grow up from the bottom */
.ri-play.ri-reports svg { animation: none }
.ri-play.ri-reports svg > .ri-bar { animation: ri-bar .5s ${SPRING} both; transform-origin: 50% 100% }
.ri-play.ri-reports svg > :nth-child(3) { animation-delay: .07s }
.ri-play.ri-reports svg > :nth-child(4) { animation-delay: .14s }
@keyframes ri-bar { 0% { transform: scaleY(0) } 100% { transform: none } }

/* Contacts: the two people hop, one after the other */
.ri-play.ri-contacts svg { animation: none }
.ri-play.ri-contacts svg > * { animation: ri-hop .5s ${SPRING} both, ri-fill .3s ease-out }
.ri-play.ri-contacts svg > .ri-b { animation-delay: .09s }
@keyframes ri-hop { 0% { transform: none } 40% { transform: translateY(-3px) } 100% { transform: none } }

/* Knowledge: the book opens */
.ri-play.ri-knowledge svg { animation: ri-book .55s ${SPRING} }
@keyframes ri-book { 0% { transform: scaleX(.15) } 100% { transform: none } }

/* Help Center: the lifebuoy spins half a turn */
.ri-play.ri-help-center svg { animation: ri-spin .7s ${SPRING} }
@keyframes ri-spin { 0% { transform: rotate(-180deg) scale(.8) } 100% { transform: none } }

/* Projects: the folder drops in and settles */
.ri-play.ri-projects svg { animation: ri-drop .5s ${SPRING} }
@keyframes ri-drop { 0% { transform: translateY(-5px) scale(.85) } 55% { transform: translateY(1px) scale(1.06, .94) } 100% { transform: none } }

/* Team: only the small gear turns */
.ri-play.ri-team svg { animation: none }
.ri-play.ri-team .ri-cog {
  animation: ri-cog .7s ${SPRING} both; transform-box: view-box; transform-origin: 18px 15px
}
@keyframes ri-cog { 0% { transform: rotate(-150deg) } 100% { transform: none } }

/* Settings: the gear turns */
.ri-play.ri-settings svg { animation: ri-gear .7s ${SPRING} }
@keyframes ri-gear { 0% { transform: rotate(-120deg) scale(.85) } 100% { transform: none } }

/* Notifications: the bell rings */
.ri-play.ri-bell svg { animation: ri-ring .75s ease-out; transform-origin: 50% 8% }
@keyframes ri-ring {
  0% { transform: none } 15% { transform: rotate(18deg) } 30% { transform: rotate(-15deg) }
  45% { transform: rotate(10deg) } 60% { transform: rotate(-6deg) } 75% { transform: rotate(3deg) }
  100% { transform: none }
}

/* The highlight behind the page you are on fades in (colour only: moving the button itself
   would shift its icon by a hair when the animation ends). */
.rail-on { animation: rail-on .3s ease-out }
@keyframes rail-on { 0% { background-color: transparent } }

@media (prefers-reduced-motion: reduce) {
  .ri, .ri svg, .ri svg *, .rail-on { animation: none !important; transition: none !important }
  button:active > .ri { transform: none }
}
`;

/** Put once in the sidebar: the CSS for every RailIcon. */
export function RailIconStyles() {
  return <style>{CSS}</style>;
}
