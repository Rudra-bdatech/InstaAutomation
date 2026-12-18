import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { MobileBottomSheet } from './MobileBottomSheet';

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
          className={`w-3.5 h-3.5 text-zinc-400 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          className={`hidden md:block absolute ${align === 'right' ? 'right-0' : 'left-0'} mt-1.5 z-30 min-w-full w-max ${md ? 'max-w-[320px] max-h-72' : 'max-w-[220px] max-h-56'} overflow-y-auto rounded-xl border border-white/[0.1] bg-[#16171b]/95 backdrop-blur-xl shadow-2xl py-1 ${menuClassName}`}
        >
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
                className={`w-full text-left px-3 ${md ? 'py-2 text-sm' : 'py-1.5 text-xs'} flex items-center justify-between gap-2 transition-colors ${
                  active
                    ? 'bg-white/[0.08] text-white font-medium'
                    : 'text-zinc-300 hover:bg-white/[0.06] hover:text-white'
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  {opt.icon}
                  <span className="truncate">{opt.label}</span>
                </span>
                {active && <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
              </button>
            );
          })}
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
