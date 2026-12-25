import { Fragment, type ComponentType } from 'react';
import { SlidingPill } from './SlidingPill';

export interface SideRow<Id extends string> {
  id: Id;
  title: string;
  /** Shown at the end: what it is set to now, or how many there are. */
  detail?: string;
  /** Typed there but not saved yet. */
  unsaved?: boolean;
  icon: ComponentType<{ className?: string }>;
  tint: string;
}

/**
 * Corners share a centre, as on Apple's: each is the one around it minus the gap (22, 15, 8).
 * Computers: the card on the left that stays beside what is chosen in it (Settings, Contacts).
 */
export function SideList<Id extends string>({
  label,
  groups,
  page,
  onOpen,
  scrolls = false,
}: {
  label: string;
  groups: { title: string; rows: SideRow<Id>[] }[];
  page: Id | null;
  onOpen: (id: Id) => void;
  /** The card stays put and its rows scroll inside when they don't all fit. */
  scrolls?: boolean;
}) {
  return (
    <nav
      aria-label={label}
      className={`relative flex flex-col gap-0.5 p-1.5 bg-white/[0.04] border border-white/[0.03] rounded-[22px] ${
        scrolls ? 'max-h-full overflow-y-auto overscroll-contain no-scrollbar [&>*]:shrink-0' : ''
      }`}
    >
      <SlidingPill activeKey={page} className="!rounded-[15px] bg-white/[0.09]" />
      {groups.map((g, gi) => (
        <Fragment key={g.title}>
          <h3 className={`px-[7px] pb-1 text-xs font-medium text-zinc-500 ${gi ? 'pt-3' : 'pt-1.5'}`}>{g.title}</h3>
          {g.rows.map((r) => {
            const Icon = r.icon;
            const active = r.id === page;
            return (
              <button
                key={r.id}
                type="button"
                onClick={() => onOpen(r.id)}
                data-active={active}
                aria-current={active ? 'true' : undefined}
                className={`relative z-10 min-h-[42px] ${scrolls ? '[@media(max-height:760px)]:min-h-[40px]' : ''} flex items-center gap-2.5 pl-[7px] pr-2.5 rounded-[15px] text-left transition-colors ${active ? '' : 'hover:bg-white/[0.04]'}`}
              >
                <span className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${r.tint}`}>
                  <Icon className="w-[18px] h-[18px]" />
                </span>
                <span className={`flex-1 min-w-0 truncate text-[13px] font-medium transition-colors ${active ? 'text-white' : 'text-zinc-300'}`}>
                  {r.title}
                </span>
                {r.unsaved ? (
                  <span className="shrink-0 text-xs text-amber-300">Not saved</span>
                ) : (
                  r.detail && <span className="max-lg:hidden shrink-0 text-xs tabular-nums text-zinc-500">{r.detail}</span>
                )}
              </button>
            );
          })}
        </Fragment>
      ))}
    </nav>
  );
}
