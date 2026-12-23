import { useSyncExternalStore } from 'react';
import { api } from './api';

/**
 * Replies on their way out, like WhatsApp. They show in the chat the moment Send is pressed and go
 * out one after the other per chat. Without a connection they wait and send themselves once it is
 * back; one that was refused stays, to try again, edit or delete.
 *
 * Kept outside the Inbox, so a reply still goes out when another page is opened meanwhile, and
 * in this tab's storage, so a page reload doesn't lose one.
 */

export interface OutgoingReply {
  /** Sent along, so the server never sends the same reply twice when it is tried again. */
  cid: string;
  project: number | null;
  chat: string;
  text: string;
  author: string | null;
  cc?: string[];
  bcc?: string[];
  /** A quick reply whose actions (tag, assign, close) run once this is sent. */
  macro?: unknown;
  createdAt: number;
  /** The newest message in the chat when it was written: this one can only have a higher id. */
  afterId: number;
  /** When Send (or Try again) was pressed, on this computer's clock. */
  queuedAt: number;
  status: 'sending' | 'sent' | 'failed';
  /** Still "sending", but the connection is bad: it keeps trying. */
  waiting?: boolean;
  error?: string;
  /** No clear answer came back, so it may have been sent after all. */
  unsure?: boolean;
}

const STORE_KEY = 'instaflow.outbox';
const TIMEOUT_MS = 60_000;
const RETRY_MS = [2_000, 4_000, 8_000, 15_000, 30_000];
/** After this long without a connection, ask before sending: the chat may have moved on. */
const GIVE_UP_MS = 60 * 60_000;

let replies: OutgoingReply[] = load();
const listeners = new Set<() => void>();
const queues = new Map<string, Promise<unknown>>();
/** Message id -> cid of the reply it was shown as, so it stays the same bubble on screen. */
const shownAs = new Map<number, string>();

function load(): OutgoingReply[] {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORE_KEY) || '[]') as OutgoingReply[];
    // One cut off by a page reload waits here until the Inbox is open again (see `isUnderWay`).
    return saved.filter((r) => r.status !== 'sent').map((r) => (r.status === 'sending' ? { ...r, waiting: true } : r));
  } catch {
    return [];
  }
}

function change(next: OutgoingReply[]) {
  replies = next;
  try {
    sessionStorage.setItem(STORE_KEY, JSON.stringify(next));
  } catch {
    /* storage blocked: kept in memory only */
  }
  listeners.forEach((l) => l());
}

const patch = (cid: string, p: Partial<OutgoingReply>) =>
  change(replies.map((r) => (r.cid === cid ? { ...r, ...p } : r)));

/** Replies being sent right now, and how to stop them. */
const underWay = new Map<string, AbortController | null>();
export const isUnderWay = (cid: string) => underWay.has(cid);

export const discardReply = (cid: string) => {
  underWay.get(cid)?.abort();
  if (replies.some((r) => r.cid === cid)) change(replies.filter((r) => r.cid !== cid));
};

export function useOutbox(): OutgoingReply[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => replies,
  );
}

export function addReply(reply: Omit<OutgoingReply, 'cid' | 'status' | 'queuedAt'>): OutgoingReply {
  // Not crypto.randomUUID: that one only exists on https and localhost.
  const cid = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
  const added: OutgoingReply = { ...reply, cid, status: 'sending', queuedAt: Date.now() };
  change([...replies, added]);
  return added;
}

type Outcome = 'sent' | 'refused' | 'no-connection' | 'signed-out';

async function post(reply: OutgoingReply): Promise<Outcome> {
  const { cid } = reply;
  const stop = new AbortController();
  underWay.set(cid, stop);
  const timer = window.setTimeout(() => stop.abort(), TIMEOUT_MS);
  try {
    const res = await api(`/api/inbox/threads/${encodeURIComponent(reply.chat)}/reply`, {
      method: 'POST',
      signal: stop.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(reply.project !== null ? { 'X-Project-Id': String(reply.project) } : {}),
      },
      body: JSON.stringify({ text: reply.text, client_id: cid, cc: reply.cc, bcc: reply.bcc }),
    });
    if (res.ok) {
      patch(cid, { status: 'sent', waiting: false, error: undefined, unsure: false });
      return 'sent';
    }
    if (res.status === 401) return 'signed-out';
    const detail = ((await res.json().catch(() => null)) as { detail?: unknown } | null)?.detail;
    const reason = typeof detail === 'string' ? detail : '';
    // 409: an earlier try is still being handled. Without a reason: the server is restarting.
    if (res.status === 409 || (!reason && [502, 503, 504].includes(res.status))) return 'no-connection';
    patch(cid, {
      status: 'failed',
      waiting: false,
      unsure: !reason,
      error: reason || 'The server had a problem.',
    });
    return 'refused';
  } catch {
    return 'no-connection';
  } finally {
    window.clearTimeout(timer);
    if (underWay.has(cid)) underWay.set(cid, null);
  }
}

/** Until the next try: a little longer each time, or as soon as the computer is back online. */
function pause(attempt: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', done);
      resolve();
    };
    const timer = window.setTimeout(done, RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]);
    window.addEventListener('online', done);
  });
}

let session = 0;
/** Signing out: whatever is left waits for the same person to come back. */
export function stopSending() {
  session += 1;
  underWay.forEach((stop) => stop?.abort());
  underWay.clear();
  queues.clear();
}

async function sendUntilDone(cid: string, started: number): Promise<boolean> {
  for (let attempt = 0; ; attempt += 1) {
    if (session !== started) return false;
    const reply = replies.find((r) => r.cid === cid);
    // Gone from here: it was found in the chat (its answer got lost), or it was deleted.
    if (!reply) return Array.from(shownAs.values()).includes(cid);
    const outcome = await post(reply);
    if (session !== started) return outcome === 'sent';
    if (outcome === 'sent') return true;
    if (outcome !== 'no-connection') return false;
    if (Date.now() - reply.queuedAt > GIVE_UP_MS) {
      patch(cid, { status: 'failed', waiting: false, unsure: true, error: 'There was no connection for an hour.' });
      return false;
    }
    patch(cid, { waiting: true, unsure: true });
    await pause(attempt);
  }
}

/** Send it once the ones before it in the same chat are done. True when the server took it. */
export function deliverReply(reply: OutgoingReply): Promise<boolean> {
  const { cid } = reply;
  if (underWay.has(cid)) return Promise.resolve(false);
  underWay.set(cid, null);
  if (reply.status === 'failed') patch(cid, { status: 'sending', error: undefined, queuedAt: Date.now() });
  const lane = `${reply.project}:${reply.chat}`;
  const started = session;
  const mine = (queues.get(lane) ?? Promise.resolve())
    .then(() => sendUntilDone(cid, started))
    .finally(() => {
      if (session === started) underWay.delete(cid);
    });
  queues.set(lane, mine);
  return mine;
}

interface SavedMessage {
  id: number;
  role: string;
  text: string;
  author?: string | null;
}

/** Which of these replies are already in the chat, and which still have to be shown. */
export function matchReplies(messages: SavedMessage[], outgoing: OutgoingReply[]) {
  const arrived = new Map<number, string>();
  const waiting: OutgoingReply[] = [];
  for (const r of outgoing) {
    const match =
      r.status === 'failed' && !r.unsure
        ? undefined
        : messages.find(
            (m) =>
              m.id > r.afterId &&
              m.role === 'agent' &&
              m.text === r.text &&
              (!r.author || !m.author || m.author === r.author) &&
              !shownAs.has(m.id) &&
              !arrived.has(m.id),
          );
    if (match) arrived.set(match.id, r.cid);
    else waiting.push(r);
  }
  return { arrived, waiting };
}

/** The replies in `arrived` are now ordinary messages. */
export function settleReplies(arrived: Map<number, string>) {
  if (!arrived.size) return;
  arrived.forEach((cid, id) => shownAs.set(id, cid));
  const done = new Set(arrived.values());
  change(replies.filter((r) => !done.has(r.cid)));
}

export const shownAsReply = (messageId: number): string | undefined => shownAs.get(messageId);
