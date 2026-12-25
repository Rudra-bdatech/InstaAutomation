import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { SideRow } from './SideList';
import { usePhone } from './SwipeChatRow';

/**
 * General settings as a list of topics. Phones work like the iPhone's Settings (the list, then a
 * page per topic); computers like the Mac's (the list on the left, the chosen topic beside it).
 */

const GENERAL_PAGES = ['ai', 'website', 'hours', 'replies', 'teams', 'fields', 'banners', 'photos'] as const;
export type GeneralPage = (typeof GENERAL_PAGES)[number];

function pageOf<Id extends string>(state: unknown, ids: readonly Id[]): Id | null {
  const page = (state as { settingsPage?: Id } | null)?.settingsPage;
  return page && ids.includes(page) ? page : null;
}

/** What scrolls the topics: a part of the page marked for it, or the whole page. */
const scrollerOf = (box: HTMLElement | null) =>
  box?.querySelector<HTMLElement>('[data-topic-scroll]') ?? box?.closest('main') ?? null;

/**
 * Which topic is open (null: the phone's list). It is kept in the browser's history, so the phone's own
 * back button or swipe goes back to the list, and a refresh stays on the topic.
 */
export const useGeneralPage = () => useTopicPage<GeneralPage>(GENERAL_PAGES, 'ai');

export function useTopicPage<Id extends string>(ids: readonly Id[], first: Id) {
  const phone = usePhone();
  const [page, setPage] = useState<Id | null>(() => pageOf(window.history.state, ids));
  const [cameBack, setCameBack] = useState(false);
  const [moved, setMoved] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const listAt = useRef(0);
  const shown = useRef(page);

  useEffect(() => {
    const onPop = (e: PopStateEvent) => setPage(pageOf(e.state, ids));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [ids]);

  const open = useCallback((next: Id) => {
    listAt.current = phone ? (scrollerOf(box.current)?.scrollTop ?? 0) : 0;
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
    const main = scrollerOf(box.current);
    if (main) main.scrollTop = page === null ? listAt.current : 0;
  }, [page]);

  return { phone, page: phone ? page : (page ?? first), cameBack, moved, box, open, back };
}

export type GeneralRow = SideRow<GeneralPage>;

interface ListProps<Id extends string> {
  groups: { title: string; rows: SideRow<Id>[] }[];
  onOpen: (id: Id) => void;
}

export function SettingsPhoneList<Id extends string>({ groups, cameBack, onOpen }: ListProps<Id> & { cameBack: boolean }) {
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
                    <Icon className="w-5 h-5" />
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

export function SettingsBack({ label, onBack }: { label: string; onBack: () => void }) {
  return (
    <button
      type="button"
      onClick={onBack}
      className="apple-press -ml-1.5 min-h-[36px] inline-flex items-center gap-0.5 pr-3 text-[15px] font-medium apple-blue-text"
    >
      <ChevronLeft className="w-5 h-5" />
      {label}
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
  id: string;
  nav: { page: string | null; moved: boolean };
  children: ReactNode;
}) {
  const state = nav.page === id ? (nav.moved ? 'ios-view-push' : '') : 'hidden';
  return <div className={`settings-topic min-w-0 max-md:space-y-4 [&>:first-child]:pt-0 ${state}`}>{children}</div>;
}
