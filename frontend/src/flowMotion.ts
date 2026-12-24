import type { Edge, Node, ReactFlowInstance } from '@xyflow/react';
import { spring } from './springs';

/* Motion for the automation editor. It only animates what is already on screen: the cards, lines
   and positions that get saved are never touched here. */

const SOFT = 'cubic-bezier(0.32, 0.72, 0, 1)';
const TRAVEL = 'cubic-bezier(0.45, 0.05, 0.35, 1)';
/** How long cards take to close a gap. The same as .flow-gliding in index.css. */
export const GLIDE_MS = 360;
const LONGEST_RUN_MS = 2800;
const BLUE = '#0a84ff';

/** A spring that goes about 7% too far and settles, as a CSS easing. */
const SPRING = (() => {
  const points = Array.from({ length: 31 }, (_, i) => {
    const t = i / 30;
    return i === 30 ? 1 : 1 - Math.exp(-6.5 * t) * (Math.cos(7.6 * t) + (6.5 / 7.6) * Math.sin(7.6 * t));
  });
  const easing = `linear(${points.map((p) => p.toFixed(4)).join(', ')})`;
  return typeof CSS !== 'undefined' && CSS.supports?.('transition-timing-function', easing) ? easing : SOFT;
})();

const still = () => document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const over = (a: Animation) => a.finished.then(() => undefined, () => undefined);

/** The lines from one card to another, by the shortest way. */
function wayBetween(edges: Edge[], from: string, to: string): Edge[] {
  const seen = new Set([from]);
  let ways: Edge[][] = [[]];
  while (ways.length > 0) {
    const longer: Edge[][] = [];
    for (const way of ways) {
      const at = way.length > 0 ? way[way.length - 1].target : from;
      for (const e of edges) {
        if (e.source !== at) continue;
        if (e.target === to) return [...way, e];
        if (!seen.has(e.target)) {
          seen.add(e.target);
          longer.push([...way, e]);
        }
      }
    }
    ways = longer;
  }
  return [];
}

export class FlowMotion {
  root: HTMLElement | null = null;
  /** Where the travelling dot is drawn. It moves and zooms with the cards. */
  layer: HTMLElement | null = null;
  rf: ReactFlowInstance | null = null;
  private run = 0;
  private hurried = false;
  private playing = new Set<Animation>();
  private gliding = 0;

  private box = (id: string) =>
    this.root?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`) ?? null;
  private line = (id: string) =>
    this.root?.querySelector<SVGPathElement>(`.react-flow__edge[data-id="${CSS.escape(id)}"] .react-flow__edge-path`) ?? null;

  /** The line draws itself from its start to its end. */
  draw(edgeId: string, duration = 340, delay = 0) {
    const path = this.line(edgeId);
    if (!path || still()) return;
    const length = path.getTotalLength();
    path.animate(
      [
        { strokeDasharray: `${length} ${length}`, strokeDashoffset: length },
        { strokeDasharray: `${length} ${length}`, strokeDashoffset: 0 },
      ],
      { duration, delay, easing: spring('glide'), fill: 'backwards' },
    );
  }

  /** A new card springs out of the card before it, pulling its line along. */
  arrive(id: string, fromId: string | null, edgeId: string | null) {
    const card = this.box(id)?.firstElementChild;
    if (!card || still()) return;
    const node = this.rf?.getNode(id);
    const from = fromId ? this.rf?.getNode(fromId) : undefined;
    const dx = node && from ? from.position.x + (from.measured?.width ?? 260) - node.position.x : 0;
    const dy = node && from ? from.position.y - node.position.y : 0;
    (card as HTMLElement).style.transformOrigin = 'left center';
    card.animate(
      { transform: [`translate(${dx}px, ${dy}px) scale(0.3)`, 'none'] },
      { duration: 520, easing: SPRING, fill: 'backwards' },
    );
    card.animate({ opacity: [0, 1] }, { duration: 140, easing: 'ease-out', fill: 'backwards' });
    if (edgeId) this.draw(edgeId, 360, 20);
  }

  /** Opening an automation: its cards appear in order, and the lines follow. */
  enter(nodes: Node[], edges: Edge[]) {
    if (still()) return;
    const order = [...nodes].sort((a, b) => a.position.x - b.position.x || a.position.y - b.position.y);
    const gap = Math.min(38, 300 / Math.max(1, order.length));
    const startsAt = new Map(order.map((n, i) => [n.id, i * gap]));
    for (const n of order) {
      // The whole box moves, never scales: React Flow measures where the dots are inside it.
      this.box(n.id)?.animate(
        { opacity: [0, 1], translate: ['0 14px', '0 0'] },
        { duration: 320, delay: startsAt.get(n.id), easing: spring('glide'), fill: 'backwards' },
      );
    }
    for (const e of edges) this.draw(e.id, 320, (startsAt.get(e.target) ?? 0) + 60);
  }

  /** Cards and lines leave. Resolves when they are out of sight. */
  async leave(nodeIds: string[], edgeIds: string[]) {
    if (still()) return;
    const out = { duration: 150, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' } as const;
    const all: Animation[] = [];
    for (const id of nodeIds) {
      const card = this.box(id)?.firstElementChild;
      if (card) all.push(card.animate({ opacity: 0, transform: 'scale(0.72)' }, out));
    }
    for (const id of edgeIds) {
      const path = this.line(id);
      if (path) all.push(path.animate({ opacity: 0 }, out));
    }
    await Promise.race([Promise.all(all.map(over)), new Promise((r) => window.setTimeout(r, 250))]);
  }

  /** The next change of positions glides instead of jumping. */
  glideNext() {
    if (!this.root || still()) return;
    const root = this.root;
    root.classList.add('flow-gliding');
    window.clearTimeout(this.gliding);
    this.gliding = window.setTimeout(() => root.classList.remove('flow-gliding'), GLIDE_MS + 60);
  }

  /** A ring spreads from the card. */
  pulse(id: string) {
    if (still()) return;
    this.box(id)?.firstElementChild?.animate(
      { boxShadow: ['0 0 0 2px rgba(10, 132, 255, 0.55)', '0 0 0 18px rgba(10, 132, 255, 0)'] },
      { duration: 520, easing: 'ease-out' },
    );
  }

  /** Move the view just enough to see this card. Phones: into the space above the open sheet. */
  show(id: string, duration = 380) {
    const { root, rf } = this;
    const node = rf?.getNode(id);
    if (!root || !rf || !node?.measured?.width || !node.measured.height) return;
    const pane = root.getBoundingClientRect();
    const phone = window.innerWidth < 768;
    const sheet = phone ? document.querySelector('[data-flow-panel]')?.getBoundingClientRect() : undefined;
    const right = pane.width;
    const bottom = sheet ? Math.min(pane.height, sheet.top - pane.top) : pane.height;
    const top = phone && bottom > 220 ? 60 : 0; // the phone's Test and History buttons
    const view = rf.getViewport();
    const edge = phone ? 12 : 16;
    const { width: w, height: h } = node.measured;
    // A whole flow is too small to read on a phone, so come closer there.
    const wanted = phone ? Math.max(view.zoom, 0.75) : view.zoom;
    const zoom = Math.min(wanted, Math.max(0.3, Math.min((right - 2 * edge) / w, (bottom - top - 2 * edge) / h)));
    let x = node.position.x * zoom + view.x;
    let y = node.position.y * zoom + view.y;
    const fits =
      zoom === view.zoom && x >= edge && x + w * zoom <= right - edge && y >= top + edge && y + h * zoom <= bottom - edge;
    if (fits) return;
    if (phone) {
      x = (right - w * zoom) / 2;
      y = top + (bottom - top - h * zoom) / 2;
    } else {
      x = Math.max(edge, Math.min(x, right - edge - w * zoom));
      y = Math.max(edge, Math.min(y, bottom - edge - h * zoom));
    }
    void rf.setViewport(
      { x: x - node.position.x * zoom, y: y - node.position.y * zoom, zoom },
      { duration: still() ? 0 : duration, ease: easeOut, interpolate: 'linear' },
    );
  }

  /** Stop the travelling dot where it is. */
  stop() {
    this.run += 1;
    this.playing.forEach((a) => a.cancel());
    this.playing.clear();
    this.layer?.replaceChildren();
  }

  /** The travelling dot gets to its last card at once. */
  hurry() {
    this.hurried = true;
    this.playing.forEach((a) => a.finish());
  }

  /** A dot travels from card to card. `onReach(i)` comes as it gets to stops[i], and `onLine` once
      it has passed a line. False when it was stopped on the way. */
  async travel(
    from: string | null,
    stops: string[],
    on: { reach: (index: number) => void; pass: (nodeId: string) => void; line: (edgeId: string) => void },
  ): Promise<boolean> {
    this.stop();
    this.hurried = false;
    const mine = this.run;
    const edges = this.rf?.getEdges() ?? [];
    let at = from;
    const legs = stops.map((stop) => {
      const way = at && at !== stop ? wayBetween(edges, at, stop) : [];
      at = stop;
      return way;
    });

    if (still() || !this.layer) {
      legs.forEach((way, i) => {
        way.forEach((e) => {
          on.line(e.id);
          on.pass(e.target);
        });
        on.reach(i);
      });
      return true;
    }

    const timeFor = (e: Edge) => Math.min(620, Math.max(400, (this.line(e.id)?.getTotalLength() ?? 0) * 2.4));
    const rest = 90;
    const total = legs.flat().reduce((sum, e) => sum + timeFor(e) + rest, 0);
    const pace = Math.min(1, LONGEST_RUN_MS / Math.max(1, total));

    for (let i = 0; i < stops.length; i += 1) {
      if (legs[i].length === 0) this.show(stops[i]);
      for (const e of legs[i]) {
        await this.hop(e, timeFor(e) * pace);
        if (mine !== this.run) return false;
        on.line(e.id);
        on.pass(e.target);
        if (e.target !== stops[i]) this.pulse(e.target);
      }
      on.reach(i);
      this.pulse(stops[i]);
      if (i < stops.length - 1 && !this.hurried) {
        await new Promise((r) => window.setTimeout(r, rest * pace));
        if (mine !== this.run) return false;
      }
    }
    return true;
  }

  private async hop(edge: Edge, duration: number) {
    const d = this.line(edge.id)?.getAttribute('d');
    if (!d || !this.layer || this.hurried) return;
    this.show(edge.target, Math.max(260, duration));
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'flow-trail');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', BLUE);
    path.setAttribute('stroke-width', '2.5');
    path.setAttribute('stroke-linecap', 'round');
    svg.append(path);
    const dot = document.createElement('div');
    dot.className = 'flow-dot';
    dot.style.offsetPath = `path("${d}")`;
    this.layer.append(svg, dot);

    const length = path.getTotalLength();
    const timing = { duration, easing: TRAVEL, fill: 'both' } as const;
    const moves = [
      path.animate(
        [
          { strokeDasharray: `${length} ${length}`, strokeDashoffset: length },
          { strokeDasharray: `${length} ${length}`, strokeDashoffset: 0 },
        ],
        timing,
      ),
      dot.animate({ offsetDistance: ['0%', '100%'] }, timing),
    ];
    moves.forEach((m) => this.playing.add(m));
    await over(moves[1]);
    moves.forEach((m) => this.playing.delete(m));
    dot.remove();
    // The real line turns blue in the meantime.
    window.setTimeout(() => svg.remove(), 120);
  }
}
