import { useEffect, useRef, useState } from 'react';
import { api, jsonBody } from './api';
import { tellPages } from './live';
import { BELL_RING_EVENT } from './components/NotificationBell';

// Team notifications for new customer messages, on every dashboard page:
// a soft sound, a desktop notification (click it to open the chat), and an unread count in
// the browser tab title. Nothing fires for the chat you're already looking at.

/** Which chat the Inbox has open right now (LiveInbox keeps this up to date). */
export const inboxView: { activeSubId: string | null } = { activeSubId: null };

/** Fired on window for every new inbox message, so live views (Channels graphs) refresh. */
export const INBOX_MESSAGE_EVENT = 'ha:inbox-message';
/** A ticket was raised or changed, by a customer or a teammate. */
export const TICKET_EVENT = 'ha:ticket';

const BASE_TITLE = 'HelpAssist';
const PROMPT_DISMISSED_KEY = 'ha:notify-prompt-dismissed';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buf = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buf);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function webPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window
  );
}

export async function registerPushWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!webPushSupported()) return null;
  try {
    return await navigator.serviceWorker.register('/sw.js');
  } catch {
    return null;
  }
}

export async function getWebPushEnabled(): Promise<boolean> {
  if (!webPushSupported() || Notification.permission !== 'granted') return false;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/sw.js');
    if (!reg) return false;
    const sub = await reg.pushManager.getSubscription();
    return Boolean(sub);
  } catch {
    return false;
  }
}

export async function subscribeWebPush(): Promise<{ ok: boolean; error?: string }> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return { ok: false, error: 'Notifications not supported in this browser' };
  }
  if (!window.isSecureContext) {
    return { ok: false, error: 'Requires HTTPS (or localhost) for push alerts' };
  }
  const perm =
    Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();
  if (perm !== 'granted') {
    return {
      ok: false,
      error: 'Blocked in browser settings (or Incognito mode)',
    };
  }
  if (!webPushSupported()) {
    return { ok: false, error: 'Add to Home Screen first to enable mobile push' };
  }
  try {
    const reg = (await registerPushWorker()) || (await navigator.serviceWorker.ready);
    const keyRes = await api('/api/push/vapid-key');
    if (!keyRes.ok) return { ok: false, error: 'Could not load push key' };
    const { public_key } = (await keyRes.json()) as { public_key: string };
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(public_key),
      });
    }
    const json = sub.toJSON();
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
      return { ok: false, error: 'Incomplete push subscription' };
    }
    const res = await api('/api/push/subscribe', {
      method: 'POST',
      ...jsonBody({
        endpoint: json.endpoint,
        keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
      }),
    });
    return res.ok ? { ok: true } : { ok: false, error: 'Failed to save subscription' };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Push subscription failed',
    };
  }
}

export async function unsubscribeWebPush(): Promise<void> {
  if (!webPushSupported()) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/sw.js');
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await api('/api/push/unsubscribe', {
        method: 'POST',
        ...jsonBody({ endpoint: sub.endpoint }),
      });
      await sub.unsubscribe();
    }
  } catch {
    /* ignore */
  }
}

export async function sendTestWebPush(): Promise<boolean> {
  const res = await api('/api/push/test', { method: 'POST' });
  if (!res.ok) return false;
  const data = (await res.json().catch(() => null)) as { sent?: number } | null;
  return Boolean(data && (data.sent ?? 0) > 0);
}

interface ThreadLite {
  subscriber_id: string;
  first_name?: string | null;
  username?: string | null;
  email?: string | null;
  channel?: string;
}

const SOUND_ENABLED_KEY = 'ha:notify-sound';

export function getNotifySoundEnabled(): boolean {
  try {
    return typeof window !== 'undefined' ? window.localStorage.getItem(SOUND_ENABLED_KEY) !== 'false' : true;
  } catch {
    return true;
  }
}

export function setNotifySoundEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(SOUND_ENABLED_KEY, enabled ? 'true' : 'false');
  } catch {
    /* ignore storage errors */
  }
  if (enabled) playChime();
}

let audioCtx: AudioContext | null = null;
function playChime() {
  // Two soft notes made in the browser, so there's no sound file to load.
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    audioCtx = audioCtx || new Ctx();
    if (audioCtx.state === 'suspended') void audioCtx.resume();
    const t = audioCtx.currentTime;
    [
      [660, 0],
      [990, 0.12],
    ].forEach(([freq, at]) => {
      const osc = audioCtx!.createOscillator();
      const gain = audioCtx!.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t + at);
      gain.gain.exponentialRampToValueAtTime(0.1, t + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.35);
      osc.connect(gain);
      gain.connect(audioCtx!.destination);
      osc.start(t + at);
      osc.stop(t + at + 0.4);
    });
  } catch {
    /* sound is a nice-to-have */
  }
}

function chime() {
  if (!getNotifySoundEnabled()) return;
  playChime();
}

function nameOf(t: ThreadLite | undefined): string {
  if (!t) return 'New message';
  return (
    t.first_name ||
    (t.username ? `@${t.username}` : '') ||
    t.email ||
    ({ instagram: 'Instagram user', email: 'Email contact', whatsapp: 'WhatsApp user', telegram: 'Telegram user' }[t.channel ?? ''] ?? 'Website visitor')
  );
}

function previewOf(data: { text?: string; attachments?: { type?: string; name?: string }[] }): string {
  const text = (data.text || '').trim();
  if (text) return text.length > 140 ? `${text.slice(0, 140)}…` : text;
  const att = data.attachments?.[0];
  if (!att) return 'Sent a message';
  return att.type === 'image' ? '📷 Photo' : `📄 ${att.name || 'File'}`;
}

export function useInboxNotifications(opts: {
  projectId: number | null;
  enabled: boolean;
  tab: string;
  username: string;
  openThread: (subscriberId: string) => void;
}) {
  const { projectId, enabled, tab } = opts;
  const usernameRef = useRef(opts.username);
  usernameRef.current = opts.username;
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const openRef = useRef(opts.openThread);
  openRef.current = opts.openThread;
  const unreadRef = useRef(0);

  const setTitle = (n: number) => {
    unreadRef.current = n;
    document.title = n > 0 ? `(${n}) ${BASE_TITLE}` : BASE_TITLE;
  };

  // Looking at the Inbox again clears the count in the tab title.
  useEffect(() => {
    const clearIfLooking = () => {
      if (document.visibilityState === 'visible' && tabRef.current === 'inbox') setTitle(0);
    };
    clearIfLooking();
    document.addEventListener('visibilitychange', clearIfLooking);
    window.addEventListener('focus', clearIfLooking);
    return () => {
      document.removeEventListener('visibilitychange', clearIfLooking);
      window.removeEventListener('focus', clearIfLooking);
    };
  }, [tab]);

  useEffect(() => {
    if (!enabled) return;
    void registerPushWorker().then(() => {
      if ('Notification' in window && Notification.permission === 'granted') {
        void subscribeWebPush();
      }
    });
  }, [enabled]);

  useEffect(() => {
    if (!enabled || projectId === null) return;
    const names = new Map<string, ThreadLite>();
    let closed = false;
    let ws: WebSocket | null = null;
    let retry = 0;
    let retryTimer = 0;

    const loadNames = async () => {
      try {
        const res = await api('/api/inbox/threads');
        if (!res.ok) return;
        for (const t of (await res.json()) as ThreadLite[]) names.set(t.subscriber_id, t);
      } catch {
        /* names are optional */
      }
    };

    const notify = async (subId: string, data: { text?: string; attachments?: { type?: string; name?: string }[] }) => {
      // On the Inbox page the chat list already shows new messages, so stay quiet.
      const looking =
        document.visibilityState === 'visible' && document.hasFocus() && tabRef.current === 'inbox';
      if (looking) return;
      chime();
      window.dispatchEvent(new Event(BELL_RING_EVENT));
      if (document.visibilityState !== 'visible' || tabRef.current !== 'inbox') setTitle(unreadRef.current + 1);
      if (!('Notification' in window) || Notification.permission !== 'granted') return;
      if (!names.has(subId)) await loadNames(); // a new chat: fetch its name once
      const n = new Notification(nameOf(names.get(subId)), {
        body: previewOf(data),
        tag: `ha-${subId}`, // one notification per chat; newer messages replace it
        icon: document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.href,
      });
      n.onclick = () => {
        window.focus();
        openRef.current(subId);
        n.close();
      };
    };

    const notifyMention = (subId: string, data: { note_id?: string; author?: string; text?: string }) => {
      chime();
      window.dispatchEvent(new Event(BELL_RING_EVENT));
      if (document.visibilityState !== 'visible' || tabRef.current !== 'inbox') setTitle(unreadRef.current + 1);
      if (!('Notification' in window) || Notification.permission !== 'granted') return;
      const n = new Notification(`${data.author || 'A teammate'} mentioned you`, {
        body: previewOf({ text: data.text }),
        tag: `ha-mention-${subId}`,
        icon: document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.href,
      });
      n.onclick = () => {
        window.focus();
        openRef.current(subId);
        n.close();
      };
    };

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws/inbox?project_id=${projectId}&presence=0`);
      ws.onopen = () => {
        if (retry) tellPages('reconnected'); // changes may have passed meanwhile
        retry = 0;
      };
      ws.onmessage = (e) => {
        try {
          const event = JSON.parse(String(e.data)) as {
            type?: string;
            subscriber_id?: string;
            data?: {
              role?: string;
              text?: string;
              attachments?: { type?: string; name?: string }[];
              author?: string;
              mentions?: string[];
            };
          };
          if (event.type) tellPages(event.type);
          if (event.type === 'message.created') window.dispatchEvent(new Event(INBOX_MESSAGE_EVENT));
          if (event.type === 'ticket.updated' || event.type === 'ticket.deleted') window.dispatchEvent(new Event(TICKET_EVENT));
          const me = usernameRef.current.toLowerCase();
          if (
            event.type === 'note.mention' &&
            event.subscriber_id &&
            me &&
            event.data?.mentions?.some((u) => u.toLowerCase() === me)
          ) {
            notifyMention(event.subscriber_id, event.data);
            return;
          }
          if (event.type === 'message.created' && event.data?.role === 'lead' && event.subscriber_id) {
            void notify(event.subscriber_id, event.data);
          }
        } catch {
          /* ignore malformed frames */
        }
      };
      ws.onclose = (e) => {
        if (closed || e.code === 4401 || e.code === 4403) return;
        retry = Math.min(retry + 1, 6);
        retryTimer = window.setTimeout(connect, 1000 * 2 ** retry);
      };
    };

    // Back from sleep or from another app: don't sit out the wait.
    const wake = () => {
      if (document.hidden || ws?.readyState !== WebSocket.CLOSED) return;
      window.clearTimeout(retryTimer);
      connect();
    };
    void loadNames();
    connect();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    return () => {
      closed = true;
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      window.clearTimeout(retryTimer);
      ws?.close();
    };
  }, [enabled, projectId]);
}

/** A small card asking once to turn on desktop notifications (browsers need a click for it). */
export function NotificationPrompt() {
  const supported = typeof window !== 'undefined' && 'Notification' in window;
  const [visible, setVisible] = useState(
    () => supported && Notification.permission === 'default' && !localStorage.getItem(PROMPT_DISMISSED_KEY),
  );

  useEffect(() => {
    if (!visible || !supported) return;
    const sync = () => {
      if (Notification.permission !== 'default') {
        setVisible(false);
      }
    };
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    let permStatus: PermissionStatus | null = null;
    if ('permissions' in navigator && navigator.permissions?.query) {
      void navigator.permissions
        .query({ name: 'notifications' })
        .then((status) => {
          permStatus = status;
          sync();
          status.onchange = sync;
        })
        .catch(() => {
          /* ignore */
        });
    }
    return () => {
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
      if (permStatus) permStatus.onchange = null;
    };
  }, [visible, supported]);

  if (!visible) return null;
  const dismiss = () => {
    localStorage.setItem(PROMPT_DISMISSED_KEY, '1');
    setVisible(false);
  };
  return (
    <div
      role="dialog"
      aria-label="Turn on notifications"
      className="fixed bottom-5 right-5 z-50 w-[320px] rounded-[22px] border border-white/[0.08] bg-[#16171b]/95 backdrop-blur-2xl p-4 shadow-2xl"
    >
      <div className="text-[14px] font-semibold text-white">Get notified about new messages</div>
      <p className="mt-1 text-[13px] leading-snug text-zinc-400">
        A sound and a desktop alert when a customer writes, even when you're on another tab.
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" onClick={dismiss} className="rounded-full px-3 py-1.5 text-[13px] text-zinc-400 hover:text-white">
          Not now
        </button>
        <button
          type="button"
          onClick={() => {
            void subscribeWebPush().finally(() => setVisible(false));
          }}
          className="rounded-full bg-emerald-500 px-3.5 py-1.5 text-[13px] font-semibold text-white hover:bg-emerald-400"
        >
          Turn on
        </button>
      </div>
    </div>
  );
}
