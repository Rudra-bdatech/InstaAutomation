import type { ReactNode } from 'react';
import { Info } from 'lucide-react';

/** Subtle (i) icon that reveals a concise explanation on hover or focus. */
export function InfoTip({ text }: { text: string }) {
  return (
    <span className="relative inline-flex items-center group align-middle">
      <button
        type="button"
        aria-label={text}
        className="text-zinc-500 hover:text-zinc-200 focus:text-zinc-200 focus:outline-none p-0.5 rounded-full transition-colors"
      >
        <Info className="w-4 h-4" />
      </button>
      <span
        role="tooltip"
        className="pointer-events-none opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 absolute left-0 sm:left-1/2 sm:-translate-x-1/2 bottom-full mb-2 z-50 w-56 sm:w-72 max-w-[calc(100vw-3rem)] rounded-xl border border-white/[0.14] bg-[#18191d] px-3.5 py-2.5 text-xs font-normal leading-relaxed text-zinc-100 shadow-2xl"
      >
        {text}
      </span>
    </span>
  );
}

/** iOS-style on/off switch. */
export function Switch({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-10 shrink-0 rounded-full transition-colors duration-200 disabled:opacity-40 disabled:cursor-not-allowed ${
        checked ? 'bg-emerald-500' : 'bg-zinc-600'
      }`}
    >
      <span
        className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200 ${
          checked ? 'translate-x-4' : ''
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
      <span className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${tint}`}>{icon}</span>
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
