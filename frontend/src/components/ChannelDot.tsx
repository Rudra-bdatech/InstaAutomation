import { useLayoutEffect, useRef, useState } from 'react';
import { Bot, Mail } from 'lucide-react';
import { InstagramGlyph, TelegramGlyph, WhatsAppGlyph } from './brandIcons';

export type ChannelId = 'all' | 'web' | 'instagram' | 'email' | 'whatsapp' | 'telegram';

const NAMES: Partial<Record<ChannelId, string>> = {
  web: 'Chatbot',
  instagram: 'Instagram',
  email: 'Email',
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
};

const KNOWN = new Set<string>(['web', 'instagram', 'email', 'whatsapp', 'telegram']);
/** The channel a chat, contact or ticket came from; anything unknown is a website chat. */
export const channelId = (channel?: string | null): Exclude<ChannelId, 'all'> =>
  channel && KNOWN.has(channel) ? (channel as Exclude<ChannelId, 'all'>) : 'web';
export const channelName = (channel: ChannelId) => NAMES[channel] ?? 'Chatbot';

/** The channel's own coloured logo, on its own in a line of text or a row. */
export function ChannelLogo({ channel, className = '' }: { channel: ChannelId; className?: string }) {
  return (
    <span role="img" aria-label={channelName(channel)} title={channelName(channel)} className={`inline-flex shrink-0 ${className}`}>
      <ChannelIcon channel={channel} />
    </span>
  );
}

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
      title={channel === 'web' ? 'Website chatbot' : channelName(channel)}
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
