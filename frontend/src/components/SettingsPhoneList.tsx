import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, type LucideIcon } from 'lucide-react';
import { usePhone } from './SwipeChatRow';

/** General settings on phones, like the iPhone's Settings: a list, and one page per topic. */

export type GeneralPage = 'ai' | 'website' | 'hours' | 'replies' | 'teams' | 'fields' | 'banners' | 'photos';

const pageOf = (state: unknown) =>
  (state as { settingsPage?: GeneralPage } | null)?.settingsPage ?? null;

/**
 * Which topic is open (null: the list). It is kept in the browser's history, so the phone's own
 * back button or swipe goes back to the list, and a refresh stays on the topic.
 */
export function useGeneralPage() {
  const phone = usePhone();
  const [page, setPage] = useState<GeneralPage | null>(() => pageOf(window.history.state));
  const [cameBack, setCameBack] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const listAt = useRef(0);
  const shown = useRef(page);

  useEffect(() => {
    const onPop = (e: PopStateEvent) => setPage(pageOf(e.state));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const open = useCallback((next: GeneralPage) => {
    listAt.current = box.current?.closest('main')?.scrollTop ?? 0;
    window.history.pushState({ settingsPage: next }, '', window.location.pathname);
    setPage(next);
  }, []);
  const back = useCallback(() => window.history.back(), []);

  // A topic opens at its top; the list comes back where it was.
  useLayoutEffect(() => {
    if (shown.current === page) return;
    shown.current = page;
    setCameBack(page === null);
    const main = box.current?.closest('main');
    if (main) main.scrollTop = page === null ? listAt.current : 0;
  }, [page]);

  return { phone, page: phone ? page : null, cameBack, box, open, back };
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

export function SettingsPhoneList({
  groups,
  cameBack,
  onOpen,
}: {
  groups: { title: string; rows: GeneralRow[] }[];
  cameBack: boolean;
  onOpen: (id: GeneralPage) => void;
}) {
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
 * One topic's cards. Computers show them all under each other; phones only the open one. The
 * others stay loaded, so what was typed there is still there.
 */
export function SettingsGroup({
  id,
  nav,
  children,
}: {
  id: GeneralPage;
  nav: { phone: boolean; page: GeneralPage | null };
  children: ReactNode;
}) {
  const state = !nav.phone ? '' : nav.page === id ? 'ios-view-push [&>:first-child]:pt-0' : 'hidden';
  return <div className={`min-w-0 space-y-4 ${state}`}>{children}</div>;
}
