import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { MobileBottomSheet } from './MobileBottomSheet';
import OverlayScrollbar from './OverlayScrollbar';

export interface DarkSelectOption {
  value: string;
  label: string;
  /** Small picture before the label (e.g. a team's icon), also shown on the button when picked. */
  icon?: ReactNode;
}

interface DarkSelectProps {
  value: string;
  options: DarkSelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  icon?: ReactNode;
  align?: 'left' | 'right';
  className?: string;
  menuClassName?: string;
  /** 'md' matches the app's full-size form inputs (email settings and similar forms). */
  size?: 'sm' | 'md';
  /** Shown when no option matches `value` (e.g. an "Assign…" action picker). */
  placeholder?: string;
  disabled?: boolean;
}

export function DarkSelect({
  value,
  options,
  onChange,
  ariaLabel,
  icon,
  align = 'left',
  className = '',
  menuClassName = '',
  size = 'sm',
  placeholder = 'Select',
  disabled = false,
}: DarkSelectProps) {
  const md = size === 'md';
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  // The desktop menu stays mounted for a moment after closing so it can shrink back into the
  // button (Apple pop-up menu style) instead of vanishing.
  const [mounted, setMounted] = useState(false);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (open) {
      setMounted(true);
      const raf = requestAnimationFrame(() => requestAnimationFrame(() => setShown(true)));
      return () => cancelAnimationFrame(raf);
    }
    setShown(false);
    const t = window.setTimeout(() => setMounted(false), 220);
    return () => window.clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open || window.innerWidth < 768) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const current = options.find((o) => o.value === value);

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className={`w-full flex items-center justify-between gap-1.5 transition-colors focus:outline-none focus:border-white/25 disabled:opacity-40 disabled:cursor-not-allowed ${
          md
            ? 'min-h-[44px] md:min-h-0 bg-black/20 hover:bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-2 text-base md:text-sm text-white'
            : 'bg-[#1a1b20] hover:bg-[#22232a] border border-white/[0.1] rounded-lg px-2.5 py-1.5 text-xs text-zinc-200'
        }`}
      >
        <span className="flex items-center gap-1.5 min-w-0 truncate">
          {icon ?? current?.icon}
          <span className="truncate">{current?.label ?? placeholder}</span>
        </span>
        <ChevronDown
          style={{ transitionTimingFunction: 'cubic-bezier(0.34, 1.56, 0.64, 1)' }}
          className={`w-3.5 h-3.5 text-zinc-400 shrink-0 transition-transform duration-300 motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {mounted && (
        <div
          role="listbox"
          aria-hidden={!open}
          style={{
            transitionDuration: shown ? '240ms' : '150ms',
            transitionTimingFunction: shown ? 'cubic-bezier(0.32, 0.72, 0, 1)' : 'cubic-bezier(0.4, 0, 1, 1)',
          }}
          className={`hidden md:block absolute ${align === 'right' ? 'right-0 origin-top-right' : 'left-0 origin-top-left'} mt-1.5 z-30 min-w-full w-max ${md ? 'max-w-[320px] max-h-[min(24rem,60vh)]' : 'max-w-[220px] max-h-[min(20rem,60vh)]'} overflow-y-auto no-scrollbar overscroll-contain rounded-[14px] border border-white/[0.09] bg-[#1c1c1f]/80 backdrop-blur-2xl backdrop-saturate-150 shadow-[0_12px_40px_rgba(0,0,0,0.55),0_2px_8px_rgba(0,0,0,0.35)] p-1.5 transition-[opacity,scale,translate] motion-reduce:transition-none ${
            shown ? 'opacity-100 scale-100 translate-y-0' : 'opacity-0 scale-[0.94] -translate-y-1 pointer-events-none'
          } ${menuClassName}`}
        >
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={active}
                tabIndex={open ? 0 : -1}
                onClick={() => {
                  setOpen(false);
                  if (opt.value !== value) onChange(opt.value);
                }}
                className={`w-full text-left pl-2 pr-3 ${md ? 'py-2 text-sm' : 'py-1.5 text-[13px]'} rounded-lg flex items-center gap-1.5 transition-colors duration-150 ease-out active:bg-white/[0.12] ${
                  active ? 'text-white font-medium' : 'text-zinc-300 hover:bg-white/[0.08] hover:text-white'
                }`}
              >
                <span className="w-4 shrink-0 flex justify-center">
                  {active && <Check className="w-3.5 h-3.5 text-[#0A84FF]" strokeWidth={2.75} />}
                </span>
                <span className="flex items-center gap-2 min-w-0">
                  {opt.icon}
                  <span className="truncate">{opt.label}</span>
                </span>
              </button>
            );
          })}
        <OverlayScrollbar />
        </div>
      )}

      <MobileBottomSheet
        open={open}
        onClose={() => setOpen(false)}
        title={ariaLabel || 'Select'}
      >
        <div role="listbox" className="space-y-0.5">
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  setOpen(false);
                  if (opt.value !== value) onChange(opt.value);
                }}
                className={`apple-press w-full text-left px-3.5 min-h-[44px] py-2.5 rounded-xl text-sm flex items-center justify-between gap-3 transition-colors ${
                  active
                    ? 'bg-white/[0.1] text-white font-semibold'
                    : 'text-zinc-200 hover:bg-white/[0.06]'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  {opt.icon}
                  <span className="truncate">{opt.label}</span>
                </span>
                {active && <Check className="w-4 h-4 text-emerald-400 shrink-0" />}
              </button>
            );
          })}
        </div>
      </MobileBottomSheet>
    </div>
  );
}
