import { Loader2, Trash2, X } from 'lucide-react';
import { PickMark } from './PickMark';

/**
 * The round tick button that ends the top row of a list page. One tap starts selecting; it then
 * opens up into select all, delete and close. The same on every page, so it is always found there.
 */
export function PickCard({
  selecting,
  all,
  count,
  disabled = false,
  busy,
  what,
  allLabel,
  onStart,
  onToggleAll,
  onDelete,
  onStop,
}: {
  selecting: boolean;
  /** Everything that can be picked is. */
  all: boolean;
  count: number;
  /** Nothing to select. */
  disabled?: boolean;
  /** Said instead of the count while something runs, e.g. "Deleting 50 of 200". */
  busy?: string;
  /** "contacts", "tickets"… */
  what: string;
  allLabel: string;
  onStart: () => void;
  onToggleAll: () => void;
  /** Left out for who may not delete. */
  onDelete?: () => void;
  onStop: () => void;
}) {
  const round = 'apple-press w-7 h-7 rounded-full flex items-center justify-center shrink-0 disabled:opacity-35';
  return (
    <div className="pick-card inline-flex items-center h-9 max-md:h-[34px] rounded-full border shrink-0" data-open={selecting}>
      <button
        type="button"
        disabled={(!selecting && disabled) || busy !== undefined}
        onClick={selecting ? onToggleAll : onStart}
        aria-label={selecting ? (all ? 'Clear selection' : allLabel) : `Select ${what}`}
        title={selecting ? undefined : `Select ${what}`}
        className="apple-press inline-flex items-center h-full px-[8px] rounded-full text-[12.5px] font-medium text-zinc-200 disabled:opacity-40"
      >
        <PickMark on={!selecting || all} some={selecting && !all && count > 0} />
        <span className="pick-reveal" data-open={selecting}>
          <span className="whitespace-nowrap tabular-nums">
            <span className="block pl-2">{busy ?? (count > 0 ? `${count.toLocaleString()} selected` : 'Select all')}</span>
          </span>
        </span>
      </button>
      <span className="pick-reveal" data-open={selecting}>
        <span>
          <span className="flex items-center gap-1 pr-[3px]">
            {onDelete && (
              <button
                type="button"
                disabled={count === 0 || busy !== undefined}
                onClick={onDelete}
                aria-label={`Delete selected ${what}`}
                title="Delete selected"
                className={`${round} bg-rose-500/15 hover:bg-rose-500/25 text-rose-400`}
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
              </button>
            )}
            <button
              type="button"
              disabled={busy !== undefined}
              onClick={onStop}
              aria-label="Stop selecting"
              title="Done"
              className={`${round} bg-white/[0.08] hover:bg-white/[0.14] text-zinc-300`}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </span>
        </span>
      </span>
    </div>
  );
}
