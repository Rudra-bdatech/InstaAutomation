/**
 * The soft grey shapes shown while a page loads, laid out like what is about to appear, so
 * nothing jumps when it does. Only a slow connection shows them: see .bones in index.css.
 */

const card = 'bg-white/[0.04] border border-white/[0.03] rounded-[22px]';
const WIDTHS = ['w-2/5', 'w-1/2', 'w-1/3', 'w-3/5', 'w-2/5', 'w-1/2'];

export function Bone({ className = '' }: { className?: string }) {
  return <span className={`bone ${className}`} />;
}

/** Rows of a list. Without `boxed` they fill the card they are in. */
export function BoneRows({
  count = 6,
  lead = 'circle',
  boxed = true,
  label = 'Loading',
}: {
  count?: number;
  lead?: 'circle' | 'square' | 'none';
  boxed?: boolean;
  label?: string;
}) {
  return (
    <div role="status" aria-label={label} className={`bones ${boxed ? card : ''} overflow-hidden`}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex items-center gap-3 px-4 py-3 border-t border-white/[0.05] first:border-t-0">
          {lead !== 'none' && <Bone className={`w-9 h-9 shrink-0 ${lead === 'circle' ? 'rounded-full' : 'rounded-xl'}`} />}
          <span className="flex-1 min-w-0 space-y-2">
            <Bone className={`h-3 ${WIDTHS[i % WIDTHS.length]}`} />
            <Bone className={`h-2.5 ${WIDTHS[(i + 3) % WIDTHS.length]}`} />
          </span>
          <Bone className="h-5 w-16 rounded-full max-md:hidden" />
        </div>
      ))}
    </div>
  );
}

/** A title, then small number cards and two larger ones: Dashboard, or any page of cards. */
export function BonePage({ tiles = 4, title = true, label = 'Loading' }: { tiles?: number; title?: boolean; label?: string }) {
  return (
    <div role="status" aria-label={label} className="bones space-y-5">
      {title && <Bone className="h-7 w-40 rounded-lg" />}
      {tiles > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {Array.from({ length: tiles }, (_, i) => (
            <div key={i} className={`${card} p-5 h-[90px] space-y-3`}>
              <Bone className="h-2.5 w-20" />
              <Bone className="h-6 w-14 rounded-lg" />
            </div>
          ))}
        </div>
      )}
      <div className="grid md:grid-cols-2 gap-4">
        {[0, 1].map((n) => (
          <div key={n} className={`${card} p-5 space-y-5`}>
            <Bone className="h-3.5 w-36" />
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex items-center gap-3">
                <Bone className="w-8 h-8 rounded-full shrink-0" />
                <span className="flex-1 space-y-2">
                  <Bone className={`h-3 ${WIDTHS[i + n]}`} />
                  <Bone className={`h-2.5 ${WIDTHS[i + 2]}`} />
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/** The whole app, for the moment before it knows who is signed in. */
export function BoneApp() {
  const box = 'bg-[#141416] border border-[#262629] rounded-xl';
  return (
    <div className="h-dvh w-full flex flex-col md:flex-row bg-[#0a0a0a] p-1.5 gap-1.5 overflow-hidden">
      <div className={`${box} hidden md:flex w-[60px] shrink-0 flex-col items-center gap-4 py-3`}>
        <div className="bones flex flex-col items-center gap-4">
          {Array.from({ length: 10 }, (_, i) => (
            <Bone key={i} className="w-6 h-6 rounded-lg" />
          ))}
        </div>
      </div>
      <div className={`${box} md:hidden h-[50px] shrink-0`} />
      <div className={`${box} flex-1 min-w-0 min-h-0 p-4 md:p-6 overflow-hidden`}>
        <BonePage />
      </div>
      <div className={`${box} md:hidden h-[56px] shrink-0`} />
    </div>
  );
}
