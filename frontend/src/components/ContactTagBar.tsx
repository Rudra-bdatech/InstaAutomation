import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Plus, Search, Tag, X } from 'lucide-react';
import { tagDot } from './LiveInbox';
import { MobileBottomSheet } from './MobileBottomSheet';
import { PickDrop } from './PickDrop';
import { usePhone } from './SwipeChatRow';

export interface TagCount {
  tag: string;
  count: number;
}

const MAX_LENGTH = 48;

/** A button that opens a list of tags; with `canCreate` a new one can be typed too. */
function TagMenu({
  label,
  icon,
  title,
  tags,
  canCreate = false,
  disabled,
  onPick,
}: {
  label: string;
  icon: ReactNode;
  title: string;
  tags: TagCount[];
  canCreate?: boolean;
  disabled: boolean;
  onPick: (tag: string) => void;
}) {
  const phone = usePhone();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) setQuery('');
  }, [open]);
  useEffect(() => {
    if (!open || phone) return; // the sheet closes itself
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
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
  }, [open, phone]);

  const typed = query.trim();
  const lower = typed.toLowerCase();
  const found = lower ? tags.filter((t) => t.tag.toLowerCase().includes(lower)) : tags;
  // "VIP" is the "vip" there already is.
  const same = tags.find((t) => t.tag.toLowerCase() === lower);
  const pick = (tag: string) => {
    setOpen(false);
    onPick(tag);
  };

  const row = 'w-full flex items-center gap-2.5 rounded-lg px-2.5 min-h-[34px] max-md:min-h-[44px] max-md:px-3.5 text-left text-[13px] max-md:text-[15px] text-zinc-200 hover:bg-white/[0.08] active:bg-white/[0.12] transition-colors';
  const list = (
    <>
      {canCreate && (
        <form
          className="relative p-1 max-md:px-2 max-md:pb-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed) pick(same?.tag ?? typed);
          }}
        >
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3.5 max-md:left-5 top-1/2 max-md:top-[21px] -translate-y-1/2" />
          <input
            autoFocus={!phone}
            value={query}
            maxLength={MAX_LENGTH}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Find or type a new tag"
            placeholder="Find or type a new tag"
            enterKeyHint="done"
            className="w-full h-8 max-md:h-9 rounded-lg bg-white/[0.06] border border-white/[0.06] pl-8 max-md:pl-9 pr-2 text-base md:text-[13px] text-white placeholder:text-zinc-500 focus:outline-none focus:border-white/[0.18]"
          />
        </form>
      )}
      <div className="max-h-[min(16rem,45vh)] overflow-y-auto overscroll-contain no-scrollbar">
        {canCreate && typed && !same && (
          <button type="button" onClick={() => pick(typed)} className={row}>
            <Plus className="w-3.5 h-3.5 -mx-[3px] shrink-0 text-sky-400" />
            <span className="truncate">Create “{typed}”</span>
          </button>
        )}
        {found.map((t) => (
          <button key={t.tag} type="button" onClick={() => pick(t.tag)} className={row}>
            <span className={`w-2 h-2 rounded-full shrink-0 ${tagDot(t.tag)}`} />
            <span className="flex-1 min-w-0 truncate">{t.tag}</span>
            <span className="text-[12px] tabular-nums text-zinc-500">{t.count.toLocaleString()}</span>
          </button>
        ))}
        {!found.length && !typed && (
          <p className="px-2.5 max-md:px-3.5 py-2 text-[12.5px] text-zinc-500">
            {canCreate ? 'No tags yet. Type the first one.' : 'The ticked contacts have no tags.'}
          </p>
        )}
      </div>
    </>
  );

  return (
    <div ref={root} className="relative max-md:flex-1">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="apple-press w-full h-8 max-md:h-[34px] px-3.5 inline-flex items-center justify-center gap-1.5 rounded-full text-xs font-medium bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-zinc-200 hover:text-white disabled:opacity-40"
      >
        {icon}
        {label}
      </button>
      {phone ? (
        <MobileBottomSheet open={open} onClose={() => setOpen(false)} title={title}>
          {list}
        </MobileBottomSheet>
      ) : (
        open && (
          <div
            role="dialog"
            aria-label={title}
            className="tag-menu absolute right-0 mt-1.5 z-40 w-[232px] rounded-[14px] border border-white/[0.09] bg-[#1c1c1f] shadow-[0_12px_40px_rgba(0,0,0,0.55),0_2px_8px_rgba(0,0,0,0.35)] p-1.5"
          >
            {list}
          </div>
        )
      )}
    </div>
  );
}

/** What can be done with the ticked contacts' tags, under the page's top row. */
export function ContactTagBar({
  open,
  disabled,
  all,
  onChosen,
  onAdd,
  onRemove,
}: {
  open: boolean;
  disabled: boolean;
  /** Every tag in the project. */
  all: TagCount[];
  /** Tags the ticked contacts have. */
  onChosen: TagCount[];
  onAdd: (tag: string) => void;
  onRemove: (tag: string) => void;
}) {
  return (
    // The negative margin cancels the page's gap: closed, it takes no room at all.
    <PickDrop open={open} className="-mt-3 lg:-mt-4">
        <div className="pt-3 lg:pt-4 flex items-center md:justify-end gap-2">
          <TagMenu
            label="Add tag"
            title="Add a tag"
            icon={<Tag className="w-3.5 h-3.5" />}
            tags={all}
            canCreate
            disabled={disabled}
            onPick={onAdd}
          />
          <TagMenu
            label="Remove tag"
            title="Remove a tag"
            icon={<X className="w-3.5 h-3.5" />}
            tags={onChosen}
            disabled={disabled || !onChosen.length}
            onPick={onRemove}
          />
        </div>
    </PickDrop>
  );
}
