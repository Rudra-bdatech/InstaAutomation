import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, type LucideIcon } from 'lucide-react';
import { SlidingPill } from './SlidingPill';
import { usePhone } from './SwipeChatRow';

/**
 * General settings as a list of topics. Phones work like the iPhone's Settings (the list, then a
 * page per topic); computers like the Mac's (the list on the left, the chosen topic beside it).
 */

export type GeneralPage = 'ai' | 'website' | 'hours' | 'replies' | 'teams' | 'fields' | 'banners' | 'photos';

const pageOf = (state: unknown) =>
  (state as { settingsPage?: GeneralPage } | null)?.settingsPage ?? null;

/**
 * Which topic is open (null: the phone's list). It is kept in the browser's history, so the phone's own
 * back button or swipe goes back to the list, and a refresh stays on the topic.
 */
export function useGeneralPage() {
  const phone = usePhone();
  const [page, setPage] = useState<GeneralPage | null>(() => pageOf(window.history.state));
  const [cameBack, setCameBack] = useState(false);
  const [moved, setMoved] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const listAt = useRef(0);
  const shown = useRef(page);

  useEffect(() => {
    const onPop = (e: PopStateEvent) => setPage(pageOf(e.state));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const open = useCallback((next: GeneralPage) => {
    listAt.current = phone ? (box.current?.closest('main')?.scrollTop ?? 0) : 0;
    if (phone) window.history.pushState({ settingsPage: next }, '', window.location.pathname);
    // Computers: choosing a topic is not a step to go back through.
    else window.history.replaceState({ settingsPage: next, noList: true }, '', window.location.pathname);
    setPage(next);
  }, [phone]);
  const back = useCallback(() => {
    // Chosen on a wide window that then got narrow: there is no list behind it in the history.
    if (window.history.state?.noList) {
      window.history.replaceState(null, '', window.location.pathname);
      setPage(null);
    } else window.history.back();
  }, []);

  // A topic opens at its top; the list comes back where it was.
  useLayoutEffect(() => {
    if (shown.current === page) return;
    shown.current = page;
    setCameBack(page === null);
    setMoved(true);
    const main = box.current?.closest('main');
    if (main) main.scrollTop = page === null ? listAt.current : 0;
  }, [page]);

  return { phone, page: phone ? page : (page ?? 'ai'), cameBack, moved, box, open, back };
}

export interface GeneralRow {
  id: GeneralPage;
  title: string;
  /** What it is set to now, such as "On". */
  detail?: string;
  /** Typed there but not saved yet. */
  unsaved?: boolean;
  icon: LucideIcon;
  tint: string;
}

interface ListProps {
  groups: { title: string; rows: GeneralRow[] }[];
  onOpen: (id: GeneralPage) => void;
}

/** Computers: the list that stays beside the open topic. */
export function SettingsSideList({ groups, page, onOpen }: ListProps & { page: GeneralPage | null }) {
  return (
    <nav
      aria-label="General settings"
      className="relative flex flex-col gap-0.5 p-2 bg-white/[0.04] border border-white/[0.03] rounded-[22px]"
    >
      <SlidingPill activeKey={page} className="!rounded-[14px] bg-white/[0.09]" />
      {groups.map((g, gi) => (
        <Fragment key={g.title}>
          <h3 className={`px-2.5 pb-1 text-xs font-medium text-zinc-500 ${gi ? 'pt-3' : 'pt-1.5'}`}>{g.title}</h3>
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
                className={`relative z-10 min-h-[42px] flex items-center gap-2.5 px-2.5 rounded-[14px] text-left transition-colors ${active ? '' : 'hover:bg-white/[0.04]'}`}
              >
                <span className={`w-7 h-7 rounded-[9px] flex items-center justify-center shrink-0 ${r.tint}`}>
                  <Icon className="w-3.5 h-3.5" />
                </span>
                <span className={`flex-1 min-w-0 truncate text-[13px] font-medium transition-colors ${active ? 'text-white' : 'text-zinc-300'}`}>
                  {r.title}
                </span>
                {r.unsaved ? (
                  <span className="shrink-0 text-xs text-amber-300">Not saved</span>
                ) : (
                  r.detail && <span className="max-lg:hidden shrink-0 text-xs text-zinc-500">{r.detail}</span>
                )}
              </button>
            );
          })}
        </Fragment>
      ))}
    </nav>
  );
}

export function SettingsPhoneList({ groups, cameBack, onOpen }: ListProps & { cameBack: boolean }) {
  return (
    <div className={`space-y-5 ${cameBack ? 'ios-view-pop' : ''}`}>
      {groups.map((g) => (
        <section key={g.title}>
          <h3 className="px-1 mb-2 text-[13px] font-semibold text-zinc-400">{g.title}</h3>
          <div className="bg-white/[0.04] border border-white/[0.03] rounded-[22px] overflow-hidden">
            {g.rows.map((r, i) => {
              const Icon = r.icon;
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => onOpen(r.id)}
                  className="relative w-full min-h-[54px] flex items-center gap-3 pl-4 pr-3 text-left active:bg-white/[0.06] transition-colors"
                >
                  {i > 0 && <span aria-hidden className="absolute top-0 right-0 left-[60px] h-px bg-white/[0.06]" />}
                  <span className={`w-8 h-8 rounded-[10px] flex items-center justify-center shrink-0 ${r.tint}`}>
                    <Icon className="w-4 h-4" />
                  </span>
                  <span className="flex-1 min-w-0 truncate text-[15px] text-white">{r.title}</span>
                  {r.unsaved ? (
                    <span className="shrink-0 text-[13px] text-amber-300">Not saved</span>
                  ) : (
                    r.detail && <span className="shrink-0 text-[13px] text-zinc-500">{r.detail}</span>
                  )}
                  <ChevronRight className="w-4 h-4 shrink-0 text-zinc-600" />
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

export function SettingsBack({ onBack }: { onBack: () => void }) {
  return (
    <button
      type="button"
      onClick={onBack}
      className="apple-press -ml-1.5 min-h-[36px] inline-flex items-center gap-0.5 pr-3 text-[15px] font-medium apple-blue-text"
    >
      <ChevronLeft className="w-5 h-5" />
      General
    </button>
  );
}

/**
 * One topic's cards. Only the open topic shows; the others stay loaded, so what was typed there
 * is still there.
 */
export function SettingsGroup({
  id,
  nav,
  children,
}: {
  id: GeneralPage;
  nav: { page: GeneralPage | null; moved: boolean };
  children: ReactNode;
}) {
  const state = nav.page === id ? (nav.moved ? 'ios-view-push' : '') : 'hidden';
  return <div className={`settings-topic min-w-0 max-md:space-y-4 [&>:first-child]:pt-0 ${state}`}>{children}</div>;
}
