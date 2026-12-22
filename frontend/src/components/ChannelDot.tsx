import { Bot, Mail } from 'lucide-react';
import { InstagramGlyph, TelegramGlyph, WhatsAppGlyph } from './brandIcons';

export type ChannelId = 'all' | 'web' | 'instagram' | 'email' | 'whatsapp' | 'telegram';

/**
 * The small channel mark on a person's avatar (bottom-right): the channel's own coloured icon
 * on a dark cut-out, as in the Inbox chat list. Shared so the notifications look the same.
 */
export function ChannelDot({ channel }: { channel: ChannelId }) {
  const base =
    'channel-cutout absolute -bottom-0.5 -right-0.5 w-[14px] h-[14px] rounded-full bg-[#141416] ring-[1px] ring-[#141416] flex items-center justify-center pointer-events-none';
  if (channel === 'instagram') {
    return (
      <span title="Instagram" className={base}>
        <InstagramGlyph className="w-3.5 h-3.5" />
      </span>
    );
  }
  if (channel === 'email') {
    return (
      <span title="Email" className={base}>
        <Mail className="w-3.5 h-3.5" style={{ color: '#007aff' }} strokeWidth={2.25} />
      </span>
    );
  }
  if (channel === 'whatsapp') {
    return (
      <span title="WhatsApp" className={base}>
        <WhatsAppGlyph className="w-3.5 h-3.5" />
      </span>
    );
  }
  if (channel === 'telegram') {
    return (
      <span title="Telegram" className={base}>
        <TelegramGlyph className="w-3.5 h-3.5" />
      </span>
    );
  }
  return (
    <span title="Website chatbot" className={base}>
      <Bot className="w-3.5 h-3.5 -translate-y-[0.5px]" style={{ color: '#10b981' }} strokeWidth={2.25} />
    </span>
  );
}
