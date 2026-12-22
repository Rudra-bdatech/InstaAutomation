import { useId } from 'react';

/** Brand logos drawn as inline SVG (no extra files or network requests). */

/** The WhatsApp logo, one-colour style: a green phone inside a green speech-bubble ring.
 *  Bright green on dark screens, WhatsApp's deeper green in light mode (index.css .wa-glyph). */
export function WhatsAppGlyph({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg viewBox="-1 -1 26 26" className={`wa-glyph ${className} shrink-0 overflow-visible`} aria-hidden="true">
      <path
        fill="currentColor"
        d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"
      />
    </svg>
  );
}

/** Official Instagram outline-gradient icon. */
/** Telegram's round blue mark with the paper plane, for small channel badges. */
export function TelegramGlyph({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={`${className} shrink-0`} aria-hidden="true">
      <circle cx="12" cy="12" r="11" fill="#2AABEE" />
      <path
        fill="#FFFFFF"
        d="M17.6 7.3 5.9 11.8c-.6.2-.6.9 0 1.1l2.9.9 1.1 3.5c.2.4.7.5 1 .2l1.7-1.6 3.1 2.2c.4.3 1 .1 1.1-.4l1.7-9.4c.1-.7-.4-1.2-.9-1Zm-7.6 6 5.3-3.4c.2-.1.4.1.2.3l-4.4 4-.2 2.1-.9-3Z"
      />
    </svg>
  );
}

export function InstagramGlyph({ className = 'w-4 h-4' }: { className?: string }) {
  const id = `ig-grad-${useId().replace(/:/g, '')}`;
  return (
    <svg viewBox="0 0 24 24" className={`${className} shrink-0`} aria-hidden="true">
      <defs>
        <radialGradient id={id} cx="25%" cy="105%" r="135%">
          <stop offset="0%" stopColor="#FFD600" />
          <stop offset="22%" stopColor="#FF7A00" />
          <stop offset="48%" stopColor="#FF0069" />
          <stop offset="72%" stopColor="#D300C5" />
          <stop offset="100%" stopColor="#7638FA" />
        </radialGradient>
      </defs>
      <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="none" stroke={`url(#${id})`} strokeWidth="2.1" />
      <circle cx="12" cy="12" r="4.4" fill="none" stroke={`url(#${id})`} strokeWidth="2.1" />
      <circle cx="17.6" cy="6.4" r="1.35" fill={`url(#${id})`} />
    </svg>
  );
}

/** Official Facebook Messenger gradient bubble with lightning bolt. */
export function MessengerGlyph({ className = 'w-4 h-4' }: { className?: string }) {
  const id = `msg-grad-${useId().replace(/:/g, '')}`;
  return (
    <svg viewBox="0 0 24 24" className={`${className} shrink-0`} aria-hidden="true">
      <defs>
        <radialGradient id={id} cx="19%" cy="99%" r="109%">
          <stop offset="0%" stopColor="#0099FF" />
          <stop offset="61%" stopColor="#A033FF" />
          <stop offset="93%" stopColor="#FF5280" />
          <stop offset="100%" stopColor="#FF7061" />
        </radialGradient>
      </defs>
      <path
        fill={`url(#${id})`}
        d="M12 2C6.36 2 2 6.13 2 11.7c0 2.91 1.19 5.44 3.14 7.17.16.14.26.35.27.57l.05 1.78c.02.57.61.94 1.13.71l1.98-.87c.17-.08.36-.1.55-.06.91.25 1.87.38 2.88.38 5.64 0 10-4.13 10-9.7S17.64 2 12 2zm5.98 7.46-2.93 4.65c-.47.74-1.47.92-2.16.4l-2.34-1.75a.6.6 0 0 0-.72 0l-3.16 2.4c-.42.32-.97-.18-.69-.63l2.93-4.65c.47-.74 1.47-.92 2.16-.4l2.34 1.75a.6.6 0 0 0 .72 0l3.16-2.4c.42-.32.97.18.69.63z"
      />
    </svg>
  );
}

/** iOS Settings–style full-bleed Instagram squircle app icon. */
export function InstagramAppIcon({ className = 'w-8 h-8' }: { className?: string }) {
  const id = `ig-app-${useId().replace(/:/g, '')}`;
  return (
    <svg viewBox="0 0 32 32" className={`${className} rounded-[9px] shrink-0 shadow-sm`} aria-hidden="true">
      <defs>
        <radialGradient id={id} cx="28%" cy="108%" r="132%">
          <stop offset="0%" stopColor="#FFD600" />
          <stop offset="24%" stopColor="#FF7A00" />
          <stop offset="50%" stopColor="#FF0069" />
          <stop offset="76%" stopColor="#D300C5" />
          <stop offset="100%" stopColor="#7638FA" />
        </radialGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill={`url(#${id})`} />
      <rect x="7" y="7" width="18" height="18" rx="5.2" fill="none" stroke="#FFFFFF" strokeWidth="2.1" />
      <circle cx="16" cy="16" r="4.1" fill="none" stroke="#FFFFFF" strokeWidth="2.1" />
      <circle cx="21.2" cy="10.8" r="1.25" fill="#FFFFFF" />
    </svg>
  );
}

/** iOS Settings–style full-bleed Facebook Messenger squircle app icon. */
export function MessengerAppIcon({ className = 'w-8 h-8' }: { className?: string }) {
  const id = `msg-app-${useId().replace(/:/g, '')}`;
  return (
    <svg viewBox="0 0 32 32" className={`${className} rounded-[9px] shrink-0 shadow-sm`} aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0%" y1="100%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#0099FF" />
          <stop offset="55%" stopColor="#A033FF" />
          <stop offset="100%" stopColor="#FF5280" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill={`url(#${id})`} />
      <path
        fill="#FFFFFF"
        d="M16 6.5c-5.25 0-9.5 3.92-9.5 9.1 0 2.7 1.11 5.05 2.92 6.66.15.13.24.32.25.53l.05 1.65c.02.53.57.87 1.05.66l1.84-.81c.16-.07.33-.09.51-.05.84.23 1.74.35 2.68.35 5.25 0 9.5-3.92 9.5-9.1S21.25 6.5 16 6.5zm5.56 6.94-2.72 4.33c-.44.69-1.37.86-2.01.37l-2.18-1.63a.56.56 0 0 0-.67 0l-2.94 2.23c-.39.3-.9-.17-.64-.59l2.72-4.33c.44-.69 1.37-.86 2.01-.37l2.18 1.63a.56.56 0 0 0 .67 0l2.94-2.23c.39-.3.9.17.64.59z"
      />
    </svg>
  );
}

/** Meta (Facebook Login) app icon: the blue squircle with the white Meta loop. */
export function MetaAppIcon({ className = 'w-8 h-8' }: { className?: string }) {
  const id = `meta-app-${useId().replace(/:/g, '')}`;
  return (
    <svg viewBox="0 0 32 32" className={`${className} rounded-[9px] shrink-0 shadow-sm`} aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#0A7CFF" />
          <stop offset="100%" stopColor="#0064E0" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill={`url(#${id})`} />
      <path
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M16 16.4c-2-3.3-3.8-5.3-5.8-5.3-2.3 0-3.9 2.6-3.9 5.6 0 2.3 1.1 3.9 3 3.9 2.1 0 3.9-2.5 6.3-6.5 2.4-4 4.1-5.6 6.2-5.6 2.2 0 3.7 2.8 3.7 6.1 0 2.8-1.2 4.6-3.1 4.6-2 0-3.7-2.1-6.4-6.4"
      />
    </svg>
  );
}

/** iOS Settings–style full-bleed WhatsApp squircle app icon. */
export function WhatsAppAppIcon({ className = 'w-8 h-8' }: { className?: string }) {
  const id = `wa-app-${useId().replace(/:/g, '')}`;
  return (
    <svg viewBox="0 0 32 32" className={`${className} rounded-[9px] shrink-0 shadow-sm`} aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#5BF675" />
          <stop offset="100%" stopColor="#25B943" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill={`url(#${id})`} />
      <g transform="translate(6.5 6.5) scale(0.79)">
        <path
          fill="#FFFFFF"
          d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"
        />
      </g>
    </svg>
  );
}

/** iOS Settings–style Telegram squircle app icon. */
export function TelegramAppIcon({ className = 'w-8 h-8' }: { className?: string }) {
  const id = `tg-app-${useId().replace(/:/g, '')}`;
  return (
    <svg viewBox="0 0 32 32" className={`${className} rounded-[9px] shrink-0 shadow-sm`} aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#37AEE2" />
          <stop offset="100%" stopColor="#1E96C8" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill={`url(#${id})`} />
      <path
        fill="#FFFFFF"
        d="M23.5 9.4 7.2 15.7c-.8.3-.8 1.2-.1 1.5l4.1 1.3 1.6 4.9c.2.6 1 .7 1.4.2l2.3-2.2 4.3 3.1c.6.4 1.5.1 1.6-.6l2.4-13.2c.1-.9-.5-1.6-1.3-1.3Zm-10.7 8.4 7.4-4.7c.3-.2.6.2.3.4l-6.1 5.6-.3 2.9-1.3-4.2Z"
      />
    </svg>
  );
}

/** iOS Settings–style Skool squircle app icon. */
export function SkoolAppIcon({ className = 'w-8 h-8' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={`${className} rounded-[9px] shrink-0 shadow-sm`} aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="#F4F4F5" />
      <text x="8" y="21.5" fontFamily="-apple-system, BlinkMacSystemFont, sans-serif" fontSize="15" fontWeight="800" fill="#2A5885">
        s
      </text>
      <text x="16" y="21.5" fontFamily="-apple-system, BlinkMacSystemFont, sans-serif" fontSize="15" fontWeight="800" fill="#E35D5B">
        k
      </text>
    </svg>
  );
}

/** iOS Settings–style LINE Official squircle app icon. */
export function LineAppIcon({ className = 'w-8 h-8' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={`${className} rounded-[9px] shrink-0 shadow-sm`} aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="#06C755" />
      <path
        fill="#FFFFFF"
        d="M16 7.5c-5.2 0-9.5 3.4-9.5 7.6 0 3.7 3.3 6.8 7.8 7.4.3.1.7.2.8.5.1.2.1.6 0 .8l-.1.8c-.1.2-.2.9.8.5 1-.4 5.3-3.1 7.2-5.4 1.3-1.4 2-2.9 2-4.6 0-4.2-4.3-7.6-9-7.6Z"
      />
      <text
        x="16"
        y="17.2"
        textAnchor="middle"
        fontFamily="-apple-system, BlinkMacSystemFont, sans-serif"
        fontSize="5.4"
        fontWeight="800"
        fill="#06C755"
      >
        LINE
      </text>
    </svg>
  );
}

/** iOS Settings–style Viber squircle app icon. */
export function ViberAppIcon({ className = 'w-8 h-8' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={`${className} rounded-[9px] shrink-0 shadow-sm`} aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="#7360F2" />
      <path
        fill="#FFFFFF"
        d="M22.2 19.7c-.6-.5-1.3-.9-1.9-1.3-.7-.4-1.4-.4-1.9.3l-.6.7c-.3.4-.8.4-1.2.2-1.4-.7-2.6-1.9-3.3-3.3-.2-.4-.2-.9.2-1.2l.7-.6c.6-.5.7-1.2.3-1.9-.4-.6-.8-1.3-1.3-1.9-.5-.6-1.2-.7-1.9-.2l-.8.6c-.8.7-1.1 1.7-.7 2.8 1.2 3.3 4.2 6.3 7.5 7.5 1.1.4 2.1.1 2.8-.7l.6-.8c.5-.6.4-1.4-.2-1.9Z"
      />
      <path fill="none" stroke="#FFFFFF" strokeWidth="1.4" strokeLinecap="round" d="M17.5 9.2a5.8 5.8 0 0 1 5.3 5.3M17.5 12a3 3 0 0 1 2.5 2.5" />
    </svg>
  );
}

/** iOS Mail–style blue gradient squircle app icon. */
export function MailAppIcon({ className = 'w-8 h-8' }: { className?: string }) {
  const id = `mail-app-${useId().replace(/:/g, '')}`;
  return (
    <svg viewBox="0 0 32 32" className={`${className} rounded-[9px] shrink-0 shadow-sm`} aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#1D6FF2" />
          <stop offset="100%" stopColor="#4BC8FF" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill={`url(#${id})`} />
      <rect x="6.5" y="9.5" width="19" height="13" rx="2.2" fill="#FFFFFF" />
      <path fill="none" stroke="#1D6FF2" strokeWidth="1.5" strokeLinejoin="round" d="m7.2 10.6 8.8 6.4 8.8-6.4" />
    </svg>
  );
}

/** iOS Settings–style Android SMS squircle app icon. */
export function AndroidSmsAppIcon({ className = 'w-8 h-8' }: { className?: string }) {
  const id = `sms-app-${useId().replace(/:/g, '')}`;
  return (
    <svg viewBox="0 0 32 32" className={`${className} rounded-[9px] shrink-0 shadow-sm`} aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#34D399" />
          <stop offset="100%" stopColor="#059669" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill={`url(#${id})`} />
      <rect x="10.5" y="6.5" width="11" height="19" rx="2.6" fill="none" stroke="#FFFFFF" strokeWidth="2" />
      <circle cx="16" cy="22.3" r="1.1" fill="#FFFFFF" />
      <path fill="#FFFFFF" d="M13.5 11.5h5v1.4h-5zm0 2.8h3.5v1.4h-3.5z" />
    </svg>
  );
}

/** iOS Settings–style Twilio red squircle app icon. */
export function TwilioAppIcon({ className = 'w-8 h-8' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={`${className} rounded-[9px] shrink-0 shadow-sm`} aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="#F22F46" />
      <circle cx="16" cy="16" r="8.2" fill="none" stroke="#FFFFFF" strokeWidth="2.3" />
      <circle cx="13.4" cy="13.4" r="1.7" fill="#FFFFFF" />
      <circle cx="18.6" cy="13.4" r="1.7" fill="#FFFFFF" />
      <circle cx="13.4" cy="18.6" r="1.7" fill="#FFFFFF" />
      <circle cx="18.6" cy="18.6" r="1.7" fill="#FFFFFF" />
    </svg>
  );
}

/** iOS Settings–style Website Chat Widget squircle app icon. */
export function WebWidgetAppIcon({ className = 'w-8 h-8' }: { className?: string }) {
  const id = `web-app-${useId().replace(/:/g, '')}`;
  return (
    <svg viewBox="0 0 32 32" className={`${className} rounded-[9px] shrink-0 shadow-sm`} aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#6366F1" />
          <stop offset="100%" stopColor="#8B5CF6" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill={`url(#${id})`} />
      <path
        fill="#FFFFFF"
        d="M16 7.5c-5 0-9 3.6-9 8 0 2 .8 3.9 2.2 5.3L8.2 24.5l4-1.4c1.2.4 2.5.6 3.8.6 5 0 9-3.6 9-8.2s-4-8-9-8Zm-3.2 8.9a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4Zm3.2 0a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4Zm3.2 0a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4Z"
      />
    </svg>
  );
}
