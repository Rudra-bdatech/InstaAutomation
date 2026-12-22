// Small pure helpers, kept apart from the WhatsApp engine so they can be unit-tested.

export function digits(value) {
  return String(value ?? '').replace(/\D/g, '');
}

/** Chats we never relay: groups, status updates, channels and broadcast lists. */
export function isPersonalChat(jid) {
  const id = String(jid ?? '');
  if (!id) return false;
  if (id === 'status@broadcast') return false;
  return !(id.endsWith('@g.us') || id.endsWith('@newsletter') || id.endsWith('@broadcast'));
}

/** A project id from a URL: digits only, so it can safely name a folder. */
export function projectIdFrom(raw) {
  const id = String(raw ?? '');
  return /^[0-9]{1,10}$/.test(id) ? id : null;
}

/**
 * How long to show "typing…" before a reply, like a person would: about 1 second plus a
 * little per character, at most 4 seconds.
 */
export function typingDelayMs(text) {
  const n = String(text ?? '').length;
  return Math.min(4000, 1000 + n * 25);
}

/** A placeholder for a message that is only a photo, voice note, sticker, etc. */
export function mediaPlaceholder(type) {
  const kinds = {
    image: 'a photo',
    video: 'a video',
    audio: 'a voice note',
    ptt: 'a voice note',
    document: 'a file',
    sticker: 'a sticker',
    location: 'a location',
    vcard: 'a contact card',
  };
  return `(Sent ${kinds[type] || 'something'} on WhatsApp. Open WhatsApp on the phone to see it.)`;
}

/** Constant-time compare for the shared secret. */
export function sameSecret(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  if (x.length === 0 || x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x[i] ^ y[i];
  return diff === 0;
}
