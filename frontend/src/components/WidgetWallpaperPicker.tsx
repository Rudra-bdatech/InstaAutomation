import { Check } from 'lucide-react';
import type { ChatWallpaper } from '../api';
import { TILE as DOODLE_TILE } from '../doodles';
import { CHAT_THEMES } from './chatThemes';

/* The website chatbot's wallpaper: none, mesh, or one of the doodle themes the Inbox has.
   Small previews, seen the way a visitor sees them: their own bubbles on the right. */

const OLD_LABELS: Partial<Record<ChatWallpaper, string>> = { dots: 'Dots', grid: 'Grid', waves: 'Waves' };

interface Choice {
  id: ChatWallpaper;
  label: string;
  background: string;
  /** The visitor's bubble colour. */
  visitor: string;
  doodle?: boolean;
}

export default function WidgetWallpaperPicker({
  value,
  onChange,
  accent,
  light,
}: {
  value: ChatWallpaper;
  onChange: (id: ChatWallpaper) => void;
  accent: string;
  light: boolean;
}) {
  const plain = light ? '#ffffff' : '#141416';
  const glow = (at: string) => `radial-gradient(90% 60% at ${at}, color-mix(in srgb, ${accent} 32%, transparent), transparent 70%)`;
  const choices: Choice[] = [
    { id: 'none', label: 'None', background: plain, visitor: accent },
    { id: 'mesh', label: 'Mesh', background: `${glow('10% 0%')}, ${glow('95% 100%')}, ${plain}`, visitor: accent },
    // An older style stays listed only while this chatbot still uses it.
    ...(OLD_LABELS[value] ? [{ id: value, label: OLD_LABELS[value]!, background: plain, visitor: accent }] : []),
    ...CHAT_THEMES.filter((t) => t.group === 'doodle').map((t) => ({
      id: t.id as ChatWallpaper,
      label: t.label,
      background: (light ? t.light : t.dark).replace(`${DOODLE_TILE}px ${DOODLE_TILE}px`, '250px 250px'),
      visitor: (light && t.meLight) || t.me,
      doodle: true,
    })),
  ];
  return (
    <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5" role="group" aria-label="Chat wallpaper">
      {choices.map((c) => {
        const active = value === c.id;
        return (
          <button
            key={c.id}
            type="button"
            onClick={() => onChange(c.id)}
            aria-pressed={active}
            className="group text-center rounded-xl outline-none"
          >
            <span
              className={`relative block aspect-[4/3] rounded-xl overflow-hidden [contain:paint] transition-[box-shadow,scale] duration-200 ease-out group-hover:scale-[1.03] group-active:scale-[0.97] motion-reduce:transition-none ${
                active
                  ? 'ring-2 ring-[#0a84ff]'
                  : 'ring-1 ring-white/[0.1] group-hover:ring-white/25 group-focus-visible:ring-2 group-focus-visible:ring-[#0a84ff]'
              }`}
            >
              <span
                className="absolute inset-0"
                style={{ background: c.background, filter: c.doodle && !light ? 'brightness(2)' : undefined }}
              />
              <span
                className="absolute left-[12%] top-[20%] h-[15%] w-[38%] rounded-[5px]"
                style={{ background: light ? (c.doodle ? '#ffffff' : '#e9e9eb') : '#2c2c2e' }}
              />
              <span
                className="absolute right-[12%] top-[48%] h-[15%] w-[42%] rounded-[5px]"
                style={{ background: c.visitor }}
              />
              {active && (
                <span className="absolute left-1/2 bottom-[7%] -translate-x-1/2 w-[18px] h-[18px] rounded-full bg-white text-black grid place-items-center">
                  <Check className="w-3 h-3" strokeWidth={3} />
                </span>
              )}
            </span>
            <span className={`mt-1.5 block text-[11.5px] ${active ? 'text-white font-medium' : 'text-zinc-400'}`}>{c.label}</span>
          </button>
        );
      })}
    </div>
  );
}
