import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';

/**
 * Subtle (i) toggletip that reveals a concise explanation on hover, focus, or click/tap.
 * The tip floats over the page and moves itself to stay fully on screen,
 * so it is never cut off by the menu, the card or the window edge.
 */
export function InfoTip({ text }: { text: string }) {
  const tipId = useId();
  const iconRef = useRef<HTMLButtonElement | null>(null);
  const tipRef = useRef<HTMLSpanElement | null>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = hovered || focused || pinned;
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    if (!pinned) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (iconRef.current?.contains(target) || tipRef.current?.contains(target)) return;
      setPinned(false);
      setHovered(false);
      setFocused(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPinned(false);
        setHovered(false);
        setFocused(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [pinned]);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const place = () => {
      const icon = iconRef.current?.getBoundingClientRect();
      const tip = tipRef.current;
      if (!icon || !tip) return;
      const margin = 12;
      const w = tip.offsetWidth;
      const h = tip.offsetHeight;
      const left = Math.min(
        Math.max(margin, icon.left + icon.width / 2 - w / 2),
        window.innerWidth - w - margin,
      );
      const above = icon.top - h - 8;
      const top = above >= margin ? above : icon.bottom + 8;
      setPos({ left, top });
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open]);

  return (
    <span className="relative inline-flex items-center align-middle">
      <button
        ref={iconRef}
        type="button"
        aria-label="More information"
        aria-expanded={open}
        aria-controls={open ? tipId : undefined}
        onClick={() => setPinned((p) => !p)}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setPinned(false);
            setHovered(false);
            setFocused(false);
          }
        }}
        className="text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.08] focus:text-zinc-200 focus:outline-none p-0.5 rounded-full transition-colors"
      >
        <Info className="w-4 h-4" />
      </button>
      {open &&
        createPortal(
          <span
            id={tipId}
            ref={tipRef}
            role="tooltip"
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            style={{
              left: pos?.left ?? 0,
              top: pos?.top ?? 0,
              visibility: pos ? 'visible' : 'hidden',
            }}
            className="ios-infotip fixed z-[1000] w-72 max-w-[calc(100vw-1.5rem)] rounded-2xl px-3.5 py-2.5 text-xs font-normal leading-relaxed backdrop-blur-2xl"
          >
            {text}
          </span>,
          document.body,
        )}
    </span>
  );
}

/** iOS-style on/off switch. */
export function Switch({
  checked,
  onChange,
  label,
  disabled = false,
  small = false,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  disabled?: boolean;
  small?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex ${small ? 'h-5 w-[34px]' : 'h-6 w-10'} shrink-0 rounded-full transition-colors duration-200 disabled:opacity-40 disabled:cursor-not-allowed ${
        checked ? 'bg-emerald-500' : 'bg-zinc-600'
      }`}
    >
      <span
        className={`absolute top-0.5 left-0.5 ${small ? 'h-4 w-4' : 'h-5 w-5'} rounded-full bg-white shadow-sm transition-transform duration-200 ${
          checked ? (small ? 'translate-x-[14px]' : 'translate-x-4') : ''
        }`}
      />
    </button>
  );
}

/** A settings section heading: a small tinted icon tile, a title and a one-line description. */
export function SectionTitle({
  icon,
  tint,
  title,
  subtitle,
  info,
}: {
  icon: ReactNode;
  tint: string;
  title: string;
  subtitle?: string;
  info?: string;
}) {
  return (
    <div className="flex items-center gap-2.5 pt-6">
      <span className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 [&>svg]:w-5 [&>svg]:h-5 ${tint}`}>{icon}</span>
      <div className="min-w-0">
        <h2 className="flex items-center gap-1.5 text-[15px] font-semibold tracking-[-0.01em] text-white">
          <span>{title}</span>
          {info && <InfoTip text={info} />}
        </h2>
        {subtitle && <p className="text-xs text-zinc-500">{subtitle}</p>}
      </div>
    </div>
  );
}
