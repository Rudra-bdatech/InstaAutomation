import { useLayoutEffect, useRef, useState } from 'react';
import { Bot, Mail } from 'lucide-react';
import { InstagramGlyph, TelegramGlyph, WhatsAppGlyph } from './brandIcons';

export type ChannelId = 'all' | 'web' | 'instagram' | 'email' | 'whatsapp' | 'telegram';

const NAMES: Partial<Record<ChannelId, string>> = {
  instagram: 'Instagram',
  email: 'Email',
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
};

function ChannelIcon({ channel }: { channel: ChannelId }) {
  if (channel === 'instagram') return <InstagramGlyph className="w-3.5 h-3.5" />;
  if (channel === 'email') return <Mail className="w-3.5 h-3.5" style={{ color: '#007aff' }} strokeWidth={2.25} />;
  if (channel === 'whatsapp') return <WhatsAppGlyph className="w-3.5 h-3.5" />;
  if (channel === 'telegram') return <TelegramGlyph className="w-3.5 h-3.5" />;
  return <Bot className="w-3.5 h-3.5 -translate-y-[0.5px]" style={{ color: '#10b981' }} strokeWidth={2.25} />;
}

const FLIP_MS = 600; // as long as .channel-flip in index.css

/**
 * The small channel mark on a person's avatar (bottom-right): the channel's own coloured icon
 * on a dark cut-out, as in the Inbox chat list. Shared so the notifications look the same.
 * When the channel changes while it's on screen (a website chat moves to email, or back), it
 * turns over once like a coin. It never moves when it first appears.
 */
export function ChannelDot({ channel }: { channel: ChannelId }) {
  const shown = useRef(channel);
  const [from, setFrom] = useState<ChannelId | null>(null);
  useLayoutEffect(() => {
    if (shown.current === channel) return;
    setFrom(shown.current);
    shown.current = channel;
    const timer = window.setTimeout(() => setFrom(null), FLIP_MS);
    return () => window.clearTimeout(timer);
  }, [channel]);
  const flipping = from !== null && from !== channel;

  return (
    <span
      title={NAMES[channel] ?? 'Website chatbot'}
      className={`channel-cutout absolute -bottom-0.5 -right-0.5 w-[14px] h-[14px] rounded-full bg-[#141416] ring-[1px] ring-[#141416] flex items-center justify-center pointer-events-none ${
        flipping ? 'channel-flip' : ''
      }`}
    >
      {flipping && (
        <span key={`out-${from}`} aria-hidden className="channel-flip-out absolute inset-0 flex items-center justify-center">
          <ChannelIcon channel={from} />
        </span>
      )}
      <span key={channel} className={`inline-flex ${flipping ? 'channel-flip-in' : ''}`}>
        <ChannelIcon channel={channel} />
      </span>
    </span>
  );
}
