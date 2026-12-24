import { useLayoutEffect, useRef } from 'react';
import type { LucideIcon } from 'lucide-react';

/**
 * The icon on its small tile. When it appears, its lines draw themselves and it makes one small
 * move of its own (a bell rings, a ticket tilts), then stays still. The motion is in index.css.
 */
export function EmptyIcon({ icon: Icon, className = '', size = 'w-6 h-6' }: { icon: LucideIcon; className?: string; size?: string }) {
  const tile = useRef<HTMLDivElement>(null);
  // Every line counts as 1 long, so short and long ones are drawn in the same time.
  useLayoutEffect(() => {
    tile.current?.querySelectorAll('svg > *').forEach((line) => line.setAttribute('pathLength', '1'));
  }, [Icon]);
  return (
    <div ref={tile} className={`apple-empty-tile flex items-center justify-center ${className}`} aria-hidden>
      <Icon className={`apple-empty-icon ${size}`} strokeWidth={1.5} />
    </div>
  );
}

/**
 * What a page or list shows when it has nothing in it: a calm icon, what is missing, what will
 * show up there and, when there is something useful to do, one button.
 */
export function EmptyState({
  icon,
  title,
  text,
  action,
  boxed = false,
  small = false,
}: {
  icon: LucideIcon;
  title: string;
  text?: string;
  action?: { label: string; onClick: () => void };
  /** Draw the page's usual card around it. */
  boxed?: boolean;
  /** For panels and cards, where a page-sized gap would be too much. */
  small?: boolean;
}) {
  return (
    <div
      className={`empty-state flex flex-col items-center text-center px-5 ${small ? 'py-7' : 'py-12'} ${
        boxed ? 'bg-white/[0.04] border border-white/[0.03] rounded-[22px]' : ''
      }`}
    >
      <EmptyIcon icon={icon} />
      <div className="mt-3 text-[15px] leading-5 font-semibold tracking-[-0.01em] text-zinc-100 [overflow-wrap:anywhere]">
        {title}
      </div>
      {text && <p className="mt-1 max-w-xs text-[13px] leading-[1.45] text-zinc-400">{text}</p>}
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="apple-press mt-4 min-h-[36px] max-md:min-h-[44px] px-4 rounded-full bg-white/[0.08] text-[13px] font-medium text-white hover:bg-white/[0.13] transition-colors"
        >
          {action.label}
        </button>
      )}
    </div>
  );
}
