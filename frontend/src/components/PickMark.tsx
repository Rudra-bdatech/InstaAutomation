/** The round iOS tick: fills blue and draws its check when on. */
export function PickMark({ on, some = false }: { on: boolean; some?: boolean }) {
  return (
    <span aria-hidden className="pick-mark" data-on={on || some}>
      <svg viewBox="0 0 20 20" className="w-full h-full" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
        <path pathLength={1} d={some ? 'M6 10h8' : 'M5.8 10.4l2.8 2.8 5.6-6.2'} />
      </svg>
    </span>
  );
}
