import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type MouseEvent, type RefObject } from 'react';
import { Check, type LucideIcon } from 'lucide-react';
import OverlayScrollbar from './OverlayScrollbar';

/**
 * What pops up beside the collapsed sidebar: an icon's name, a small menu of its pages
 * (Automations, Settings), or the list of projects. It keeps its own state, so moving the mouse
 * over the icons draws only this and not the whole app.
 */

export type RailSubItem = { label: string; icon: LucideIcon; active: boolean; go: () => void };

/** The pop-up of the project button. */
export const PROJECT_POP = 'project';

export interface RailPopsHandle {
  /** The mouse came onto an icon. */
  hover: (e: MouseEvent<HTMLElement>, id: string, label: string) => void;
  /** Right away: keyboard focus, or a click on the project button. */
  show: (el: HTMLElement, id: string, label: string) => void;
  leave: () => void;
  close: () => void;
  focusProject: () => void;
}

interface Props {
  off: boolean;
  projects: { id: number; name: string }[];
  projectId: number | null;
  onSelectProject: (id: number) => void;
  projectButton: RefObject<HTMLButtonElement>;
  /** Set while focus goes back to the project button, so that doesn't open the list again. */
  quietFocus: { current: boolean };
  subItems: (id: string) => RailSubItem[] | undefined;
}

const FADE_MS = 130;
const LEAVE_MS = 160; // time to cross the gap to a menu
const CROSSING_MS = 200;

export const RailPops = forwardRef<RailPopsHandle, Props>(function RailPops(
  { off, projects, projectId, onSelectProject, projectButton, quietFocus, subItems },
  handle,
) {
  const [pop, setPop] = useState<{ id: string; label: string; top: number; left: number } | null>(null);
  const [leaving, setLeaving] = useState(false); // fading out
  const timer = useRef(0);
  const list = useRef<HTMLDivElement>(null);
  const manyProjects = projects.length > 1;

  const stay = () => {
    window.clearTimeout(timer.current);
    setLeaving(false);
  };
  const close = () => {
    stay();
    setPop(null);
  };
  const fade = () => {
    stay();
    setLeaving(true);
    timer.current = window.setTimeout(close, FADE_MS);
  };
  const leave = () => {
    stay();
    timer.current = window.setTimeout(fade, LEAVE_MS);
  };
  const show = (el: HTMLElement, id: string, label: string) => {
    stay();
    const r = el.getBoundingClientRect();
    const down = id === PROJECT_POP && manyProjects; // the list opens downwards
    setPop({ id, label, top: down ? r.top : r.top + r.height / 2, left: r.right + 14 });
  };

  // Where the mouse was a moment ago, to tell which way it is going.
  const trail = useRef({ x: 0, y: 0, at: 0 });
  const shown = pop !== null;
  useEffect(() => {
    if (!shown) return;
    const onMove = (e: PointerEvent) => {
      if (e.timeStamp - trail.current.at > 40) trail.current = { x: e.clientX, y: e.clientY, at: e.timeStamp };
    };
    // On a touch screen nothing "leaves" the icon: a tap elsewhere closes the list.
    const onDown = (e: PointerEvent) => {
      if (!(e.target as Element | null)?.closest?.('.rail-pop, aside')) close();
    };
    document.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [shown]);

  const hover = (e: MouseEvent<HTMLElement>, id: string, label: string) => {
    const el = e.currentTarget;
    const menuOpen = pop !== null && pop.id !== id && (Boolean(subItems(pop.id)) || (pop.id === PROJECT_POP && manyProjects));
    const right = e.clientX - trail.current.x;
    // Going sideways, it may only be crossing this icon on its way to the open menu: wait a moment.
    if (menuOpen && right > 2 && right > Math.abs(e.clientY - trail.current.y) * 0.4) {
      stay();
      timer.current = window.setTimeout(() => show(el, id, label), CROSSING_MS);
    } else show(el, id, label);
  };

  useImperativeHandle(handle, () => ({
    hover,
    show,
    leave,
    close,
    focusProject: () =>
      void window.requestAnimationFrame(() =>
        (
          list.current?.querySelector<HTMLElement>('[aria-checked="true"]') ??
          list.current?.querySelector<HTMLElement>('button')
        )?.focus(),
      ),
  }));

  useEffect(() => {
    if (off) close();
  }, [off]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const projectsOpen = pop?.id === PROJECT_POP && manyProjects && !off;
  useEffect(() => {
    const button = projectButton.current;
    if (manyProjects) button?.setAttribute('aria-expanded', String(projectsOpen));
    else button?.removeAttribute('aria-expanded');
  }, [projectsOpen, manyProjects, off, projectButton]);

  if (!pop || off) return null;

  const closeProjects = (backToButton: boolean) => {
    if (backToButton) {
      quietFocus.current = true;
      projectButton.current?.focus();
      quietFocus.current = false;
    }
    fade();
  };

  if (projectsOpen) {
    return (
      <div
        ref={list}
        role="menu"
        aria-label="Project"
        onMouseEnter={stay}
        onMouseLeave={leave}
        onFocus={stay}
        onBlur={leave}
        onKeyDown={(e) => {
          const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('button')];
          const at = rows.indexOf(document.activeElement as HTMLElement);
          const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
          if (step) {
            e.preventDefault();
            rows[(at + step + rows.length) % rows.length]?.focus();
          } else if (e.key === 'Escape' || e.key === 'ArrowLeft') {
            e.preventDefault();
            closeProjects(true);
          }
        }}
        style={{ top: pop.top, left: pop.left, maxHeight: `min(26rem, calc(100dvh - ${pop.top + 12}px))` }}
        data-leaving={leaving || undefined}
        className="rail-pop rail-pop-top fixed z-[60] hidden md:flex flex-col w-52 p-1.5 rounded-2xl bg-[#1d1d20] before:absolute before:inset-y-0 before:-left-4 before:w-4 border border-white/[0.08] shadow-[0_12px_40px_rgba(0,0,0,0.5)]"
      >
        <div className="shrink-0 px-2.5 pt-1 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
          Project
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain no-scrollbar relative">
          {projects.map((p) => {
            const current = p.id === projectId;
            return (
              <button
                key={p.id}
                type="button"
                role="menuitemradio"
                aria-checked={current}
                title={p.name.length > 20 ? p.name : undefined}
                onClick={(e) => {
                  closeProjects(e.detail === 0);
                  if (!current) onSelectProject(p.id);
                }}
                className={`w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-sm text-left transition-colors apple-press focus:outline-none focus-visible:bg-white/[0.08] ${
                  current ? 'text-white font-medium hover:bg-white/[0.06]' : 'text-zinc-300 hover:bg-white/[0.06] hover:text-white'
                }`}
              >
                <span className="flex-1 min-w-0 truncate">{p.name}</span>
                {current && <Check className="w-4 h-4 shrink-0 text-sky-400" strokeWidth={2.5} />}
              </button>
            );
          })}
          <OverlayScrollbar />
        </div>
      </div>
    );
  }

  const items = subItems(pop.id);
  return (
    <div
      role={items ? 'menu' : 'tooltip'}
      data-leaving={leaving || undefined}
      onMouseEnter={stay}
      onMouseLeave={leave}
      style={{ top: pop.top, left: pop.left }}
      className={`rail-pop fixed z-[60] hidden md:block ${
        items
          ? 'before:absolute before:inset-y-0 before:-left-4 before:w-4 w-48 p-1.5 rounded-2xl bg-[#1d1d20] border border-white/[0.08] shadow-[0_12px_40px_rgba(0,0,0,0.5)]'
          : 'pointer-events-none px-2.5 py-1.5 rounded-lg bg-[#2a2a2e] border border-white/[0.08] shadow-lg text-xs font-medium text-white whitespace-nowrap'
      }`}
    >
      {items ? (
        <>
          <div className="px-2.5 pt-1 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
            {pop.label}
          </div>
          {items.map((sub) => {
            const SubIcon = sub.icon;
            return (
              <button
                key={sub.label}
                type="button"
                role="menuitem"
                onClick={() => {
                  sub.go();
                  fade();
                }}
                className={`w-full px-2.5 py-1.5 rounded-xl flex items-center gap-2.5 text-sm text-left transition-colors apple-press ${
                  sub.active
                    ? 'bg-white/[0.08] text-white font-medium'
                    : 'text-zinc-300 hover:bg-white/[0.06] hover:text-white'
                }`}
              >
                <SubIcon className="w-4 h-4 shrink-0" />
                <span className="whitespace-nowrap">{sub.label}</span>
              </button>
            );
          })}
        </>
      ) : (
        pop.label
      )}
    </div>
  );
});
