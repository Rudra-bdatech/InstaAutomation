import { useSyncExternalStore } from 'react';
import { api, getProjectId } from './api';
import { imageTooBig } from './smallPhoto';

/**
 * Replies on their way out, like WhatsApp. They show in the chat the moment Send is pressed and go
 * out one after the other per chat. Without a connection they wait and send themselves once it is
 * back; one that was refused stays, to try again, edit or delete.
 *
 * Kept outside the Inbox, so a reply still goes out when another page is opened meanwhile, and
 * in this tab's storage, so a page reload doesn't lose one. (Except a photo or file that hasn't
 * been uploaded yet: the browser asks before leaving, and it then shows as not sent.)
 */

export interface OutgoingMedia {
  kind: 'image' | 'video' | 'file';
  name: string;
  size: number;
  /** A photo's own size, so its place in the chat is kept before it is drawn. */
  width?: number;
  height?: number;
  /** Where it was uploaded to. Not set: still has to be. */
  url?: string;
}

export interface OutgoingArticle {
  id: number;
  title: string;
  description?: string;
}

export interface OutgoingReply {
  /** Sent along, so the server never sends the same reply twice when it is tried again. */
  cid: string;
  project: number | null;
  chat: string;
  text: string;
  author: string | null;
  cc?: string[];
  bcc?: string[];
  media?: OutgoingMedia;
  /** How much of `media` is uploaded, in percent. */
  progress?: number;
  article?: OutgoingArticle;
  /** Trying again can't help: too big, or the file is gone after a page reload. */
  final?: boolean;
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
/** Uploads may take long, as long as they get further. */
const STALLED_MS = 90_000;
export const MAX_FILE_BYTES = 15 * 1024 * 1024;
/** After this long without a connection, ask before sending: the chat may have moved on. */
const GIVE_UP_MS = 60 * 60_000;

/** The files themselves, which can't be stored: they live as long as the page does. */
const files = new Map<string, { file: File; preview: string }>();
/** Photos you sent from here, by where they were uploaded: shown from memory, without a flash. */
interface LocalPhoto {
  src: string;
  width?: number;
  height?: number;
}
const sentPhotos = new Map<string, LocalPhoto>();
const MAX_SENT_PHOTOS = 20;

export const previewOf = (cid: string): string | undefined => files.get(cid)?.preview;
export const localPhoto = (url: string): LocalPhoto | undefined => sentPhotos.get(url);

let replies: OutgoingReply[] = load();
const listeners = new Set<() => void>();
const queues = new Map<string, Promise<unknown>>();
/** Message id -> cid of the reply it was shown as, so it stays the same bubble on screen. */
const shownAs = new Map<number, string>();

function load(): OutgoingReply[] {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORE_KEY) || '[]') as OutgoingReply[];
    // One cut off by a page reload waits here until the Inbox is open again (see `isUnderWay`).
    return saved
      .filter((r) => r.status !== 'sent')
      .map((r) => {
        if (r.media && !r.media.url) {
          const error = r.final ? r.error : 'The page was closed before it was uploaded. Please attach it again.';
          return { ...r, status: 'failed', waiting: false, final: true, unsure: false, error };
        }
        return r.status === 'sending' ? { ...r, waiting: true } : r;
      });
  } catch {
    return [];
  }
}

const askBeforeLeaving = (e: BeforeUnloadEvent) => e.preventDefault();

function change(next: OutgoingReply[], save = true) {
  replies = next;
  if (save) {
    try {
      sessionStorage.setItem(STORE_KEY, JSON.stringify(next));
    } catch {
      /* storage blocked: kept in memory only */
    }
    if (next.some((r) => r.media && !r.media.url && !r.final)) window.addEventListener('beforeunload', askBeforeLeaving);
    else window.removeEventListener('beforeunload', askBeforeLeaving);
  }
  listeners.forEach((l) => l());
}

const patch = (cid: string, p: Partial<OutgoingReply>, save = true) =>
  change(replies.map((r) => (r.cid === cid ? { ...r, ...p } : r)), save);

/** Let go of a file; its photo stays in memory when it is in the chat now. */
function dropFile(cid: string) {
  const held = files.get(cid);
  if (!held) return;
  files.delete(cid);
  if (Array.from(sentPhotos.values()).some((p) => p.src === held.preview)) return;
  URL.revokeObjectURL(held.preview);
}

/** Replies being sent right now, and how to stop them. */
const underWay = new Map<string, AbortController | null>();
export const isUnderWay = (cid: string) => underWay.has(cid);

export const discardReply = (cid: string) => {
  underWay.get(cid)?.abort();
  uploads.get(cid)?.stop.abort();
  if (replies.some((r) => r.cid === cid)) change(replies.filter((r) => r.cid !== cid));
  dropFile(cid);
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

export function addReply(reply: Omit<OutgoingReply, 'cid' | 'status' | 'queuedAt'>, file?: File): OutgoingReply {
  // Not crypto.randomUUID: that one only exists on https and localhost.
  const cid = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
  const added: OutgoingReply = { ...reply, cid, status: 'sending', queuedAt: Date.now() };
  if (file) {
    files.set(cid, { file, preview: URL.createObjectURL(file) });
    const tooBig = imageTooBig(file) ?? (file.size > MAX_FILE_BYTES ? 'This file is bigger than 15 MB.' : null);
    if (tooBig) {
      Object.assign(added, { status: 'failed', final: true, error: tooBig });
    }
  }
  change([...replies, added]);
  return added;
}

type Outcome = 'sent' | 'refused' | 'no-connection' | 'signed-out';

/** What an answer other than "done" means, marking the reply as not sent when it was refused. */
function turnedDown(cid: string, status: number, body: { detail?: unknown } | null): Outcome {
  if (status === 401) return 'signed-out';
  const reason = typeof body?.detail === 'string' ? body.detail : '';
  // 409: an earlier try is still being handled. Without a reason: the server is restarting.
  if (status === 409 || (!reason && [502, 503, 504].includes(status))) return 'no-connection';
  patch(cid, {
    status: 'failed',
    waiting: false,
    unsure: !reason,
    error: reason || 'The server had a problem.',
  });
  return 'refused';
}

const uploads = new Map<string, { stop: AbortController; done: Promise<Outcome> }>();

/** Upload a reply's file, once. With XMLHttpRequest: fetch can't tell how far it is. */
function upload(cid: string): Promise<Outcome> {
  const going = uploads.get(cid);
  if (going) return going.done;
  const reply = replies.find((r) => r.cid === cid);
  const held = files.get(cid);
  if (!reply?.media || !held) return Promise.resolve('refused');
  const { media, project } = reply;
  const stop = new AbortController();
  const done = new Promise<Outcome>((resolve) => {
    const xhr = new XMLHttpRequest();
    let stalled = 0;
    const finish = (outcome: Outcome) => {
      window.clearTimeout(stalled);
      resolve(outcome);
    };
    const alive = () => {
      window.clearTimeout(stalled);
      stalled = window.setTimeout(() => xhr.abort(), STALLED_MS);
    };
    xhr.open('POST', '/api/media/upload');
    const pid = project ?? getProjectId();
    if (pid !== null) xhr.setRequestHeader('X-Project-Id', String(pid));
    xhr.upload.onprogress = (e) => {
      alive();
      if (!e.lengthComputable) return;
      patch(cid, { progress: Math.min(99, Math.round((e.loaded / e.total) * 100)), waiting: false }, false);
    };
    xhr.onerror = () => finish('no-connection');
    xhr.onabort = () => finish('no-connection');
    xhr.onload = () => {
      let body: { url?: string; media_type?: string; name?: string; size?: number; detail?: unknown } | null = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* not from the app itself */
      }
      if (xhr.status < 200 || xhr.status >= 300 || !body?.url) {
        finish(turnedDown(cid, xhr.status, body));
        return;
      }
      const kind = body.media_type === 'video' || body.media_type === 'file' ? body.media_type : 'image';
      if (media.kind === 'image') {
        sentPhotos.set(body.url, { src: held.preview, width: media.width, height: media.height });
        const oldest = sentPhotos.keys().next().value;
        if (sentPhotos.size > MAX_SENT_PHOTOS && oldest) sentPhotos.delete(oldest);
      }
      patch(cid, {
        progress: 100,
        media: { ...media, kind, url: body.url, name: body.name || media.name, size: body.size ?? media.size },
      });
      finish('sent');
    };
    stop.signal.addEventListener('abort', () => xhr.abort());
    const form = new FormData();
    form.append('file', held.file);
    patch(cid, { progress: 0 }, false);
    alive();
    xhr.send(form);
  }).finally(() => uploads.delete(cid));
  uploads.set(cid, { stop, done });
  return done;
}

async function post(cid: string): Promise<Outcome> {
  let reply = replies.find((r) => r.cid === cid);
  if (reply?.media && !reply.media.url) {
    const outcome = await upload(cid);
    if (outcome !== 'sent') return outcome;
    reply = replies.find((r) => r.cid === cid);
  }
  if (!reply) return 'refused'; // deleted meanwhile
  const { media, article } = reply;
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
      body: JSON.stringify({
        text: reply.text,
        client_id: cid,
        cc: reply.cc,
        bcc: reply.bcc,
        ...(media
          ? {
              attachment_url: media.url,
              attachment_type: media.kind,
              attachment_name: media.name.slice(0, 200),
              attachment_size: media.size,
            }
          : {}),
        ...(article ? { article_id: article.id } : {}),
      }),
    });
    if (res.ok) {
      patch(cid, { status: 'sent', waiting: false, error: undefined, unsure: false });
      return 'sent';
    }
    return turnedDown(cid, res.status, await res.json().catch(() => null));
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
  uploads.forEach((u) => u.stop.abort());
  underWay.clear();
  queues.clear();
}

async function sendUntilDone(cid: string, started: number): Promise<boolean> {
  for (let attempt = 0; ; attempt += 1) {
    if (session !== started) return false;
    const reply = replies.find((r) => r.cid === cid);
    // Gone from here: it was found in the chat (its answer got lost), or it was deleted.
    if (!reply) return Array.from(shownAs.values()).includes(cid);
    if (reply.status === 'failed') return false; // its upload, started ahead, was refused
    const outcome = await post(cid);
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

/**
 * Send it once the ones before it in the same chat are done. True when the server took it.
 * Files upload side by side and go out in order; a text doesn't wait for a big file before it.
 */
export function deliverReply(reply: OutgoingReply): Promise<boolean> {
  const { cid } = reply;
  if (underWay.has(cid) || reply.final) return Promise.resolve(false);
  underWay.set(cid, null);
  if (reply.status === 'failed') patch(cid, { status: 'sending', error: undefined, queuedAt: Date.now() });
  const lane = `${reply.project}:${reply.chat}:${reply.media ? 'files' : 'text'}`;
  if (reply.media && !reply.media.url) void upload(cid);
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
  attachments?: { type?: string; url?: string; id?: number }[];
}

/** The same photo, file or article, or neither has one. */
function sameExtras(m: SavedMessage, r: OutgoingReply): boolean {
  if (r.media) return Boolean(r.media.url) && Boolean(m.attachments?.some((a) => a?.url === r.media?.url));
  const article = m.attachments?.find((a) => a?.type === 'article');
  if (r.article) return article?.id === r.article.id;
  return !m.attachments?.some((a) => a?.type === 'article' || a?.url);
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
              sameExtras(m, r) &&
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
  done.forEach(dropFile);
}

export const shownAsReply = (messageId: number): string | undefined => shownAs.get(messageId);
