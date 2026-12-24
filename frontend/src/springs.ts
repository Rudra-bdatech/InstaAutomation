/**
 * The app's springs, for motion that is started from code. They are drawn in index.css
 * (--glide, --pop, --bounce, --fold), so everything on every page moves by the same few curves.
 */
export function spring(name: 'glide' | 'pop' | 'bounce' | 'fold'): string {
  const curve = getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
  return curve && CSS.supports('transition-timing-function', curve) ? curve : 'cubic-bezier(0.2, 0.9, 0.3, 1)';
}

const LEAVE_MS = 150;

/**
 * Windows that are simply taken off the page when they close (`.apple-backdrop`) get to leave
 * softly: the same element is put back for a moment, out of reach, while it fades.
 */
export function letWindowsLeave() {
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  const leaving = new WeakSet<Node>();
  new MutationObserver((changes) => {
    for (const { removedNodes } of changes) {
      for (const node of removedNodes) {
        if (!(node instanceof HTMLElement) || !node.classList.contains('apple-backdrop')) continue;
        // Moved rather than closed, already on its way out, or the page itself is on the move.
        if (node.isConnected || leaving.has(node) || calm.matches || document.hidden) continue;
        if (document.documentElement.dataset.zoom !== undefined) continue;
        leaving.add(node);
        node.inert = true;
        document.body.append(node);
        // Not a window at this screen size (the Inbox's Details column).
        if (getComputedStyle(node).position !== 'fixed') {
          node.remove();
          continue;
        }
        node.style.pointerEvents = 'none';
        const gone = { duration: LEAVE_MS, easing: 'ease-out', fill: 'forwards' } as const;
        const drawer = node.querySelector('.apple-drawer-right');
        node.querySelector('.apple-enter, .apple-drawer-right')?.animate(
          drawer ? { translate: '40px 0' } : { scale: 0.96 },
          gone,
        );
        const fade = node.animate({ opacity: 0 }, gone);
        const end = () => node.remove();
        fade.finished.then(end, end);
      }
    }
  }).observe(document.body, { childList: true, subtree: true });
}
