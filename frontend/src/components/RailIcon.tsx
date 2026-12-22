import { useEffect, useRef, useState } from 'react';
import type { LucideIcon } from 'lucide-react';

/*
 * Sidebar icons with small iOS-style spring animations.
 * - When a page becomes the open one, its icon plays a short animation once (about half a
 *   second) that fits what it is: the bell rings, the gear turns, the bars grow, and so on.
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

export function RailIcon({
  icon: Icon,
  kind,
  active,
  className = 'w-4 h-4',
}: {
  icon: LucideIcon;
  kind: RailIconKind;
  /** The icon plays its animation each time this turns true (not on first load). */
  active: boolean;
  className?: string;
}) {
  const [play, setPlay] = useState(0);
  const was = useRef(active);
  useEffect(() => {
    if (active && !was.current) setPlay((n) => n + 1);
    was.current = active;
  }, [active]);
  return (
    <span key={play} aria-hidden className={`ri ri-${kind}${play ? ' ri-play' : ''} shrink-0`}>
      <Icon className={className} />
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

.ri-play svg { animation: ri-pop .5s ${SPRING} }
@keyframes ri-pop { 0% { transform: scale(.7) } 100% { transform: none } }

/* Dashboard: the four tiles pop in one after another */
.ri-play.ri-dashboard svg { animation: none }
.ri-play.ri-dashboard rect { animation: ri-tile .46s ${SPRING} both }
.ri-play.ri-dashboard rect:nth-child(2) { animation-delay: .06s }
.ri-play.ri-dashboard rect:nth-child(3) { animation-delay: .12s }
.ri-play.ri-dashboard rect:nth-child(4) { animation-delay: .18s }
@keyframes ri-tile { 0% { transform: scale(.25); opacity: .2 } 100% { transform: none; opacity: 1 } }

/* Automations: the two boxes slide out along the connector */
.ri-play.ri-flows svg { animation: none }
.ri-play.ri-flows rect:first-child { animation: ri-flow-a .5s ${SPRING} both }
.ri-play.ri-flows rect:last-child { animation: ri-flow-b .5s ${SPRING} .05s both }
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
.ri-play.ri-reports svg > :nth-child(n + 2) { animation: ri-bar .5s ${SPRING} both; transform-origin: 50% 100% }
.ri-play.ri-reports svg > :nth-child(3) { animation-delay: .07s }
.ri-play.ri-reports svg > :nth-child(4) { animation-delay: .14s }
@keyframes ri-bar { 0% { transform: scaleY(0) } 100% { transform: none } }

/* Contacts: the two people hop, one after the other */
.ri-play.ri-contacts svg { animation: none }
.ri-play.ri-contacts svg > * { animation: ri-hop .5s ${SPRING} both }
.ri-play.ri-contacts svg > :nth-child(n + 3) { animation-delay: .09s }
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
.ri-play.ri-team svg > :first-child,
.ri-play.ri-team svg > :nth-child(n + 4) {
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
