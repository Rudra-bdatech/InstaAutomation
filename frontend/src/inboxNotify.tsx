import { useEffect, useRef, useState } from 'react';
import { api } from './api';

// Team notifications for new customer messages, on every dashboard page:
// a soft sound, a desktop notification (click it to open the chat), and an unread count in
// the browser tab title. Nothing fires for the chat you're already looking at.

/** Which chat the Inbox has open right now (LiveInbox keeps this up to date). */
export const inboxView: { activeSubId: string | null } = { activeSubId: null };

const BASE_TITLE = 'HelpAssist';
const PROMPT_DISMISSED_KEY = 'ha:notify-prompt-dismissed';

interface ThreadLite {
  subscriber_id: string;
  first_name?: string | null;
  username?: string | null;
  email?: string | null;
  channel?: string;
}

let audioCtx: AudioContext | null = null;
function chime() {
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

function nameOf(t: ThreadLite | undefined): string {
  if (!t) return 'New message';
  return (
    t.first_name ||
    (t.username ? `@${t.username}` : '') ||
    t.email ||
    (t.channel === 'instagram' ? 'Instagram user' : 'Website visitor')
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
  openThread: (subscriberId: string) => void;
}) {
  const { projectId, enabled, tab } = opts;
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
      const looking =
        document.visibilityState === 'visible' &&
        document.hasFocus() &&
        tabRef.current === 'inbox' &&
        inboxView.activeSubId === subId;
      if (looking) return;
      chime();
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

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws/inbox?project_id=${projectId}&presence=0`);
      ws.onopen = () => {
        retry = 0;
      };
      ws.onmessage = (e) => {
        try {
          const event = JSON.parse(String(e.data)) as {
            type?: string;
            subscriber_id?: string;
            data?: { role?: string; text?: string; attachments?: { type?: string; name?: string }[] };
          };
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

    void loadNames();
    connect();
    return () => {
      closed = true;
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
  if (!visible) return null;
  const dismiss = () => {
    localStorage.setItem(PROMPT_DISMISSED_KEY, '1');
    setVisible(false);
  };
  return (
    <div
      role="dialog"
      aria-label="Turn on notifications"
      className="fixed bottom-5 right-5 z-50 w-[320px] rounded-[22px] border border-white/[0.06] bg-[#17181b] p-4 shadow-2xl"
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
            void Notification.requestPermission().finally(() => setVisible(false));
          }}
          className="rounded-full bg-white px-3.5 py-1.5 text-[13px] font-semibold text-black hover:bg-zinc-200"
        >
          Turn on
        </button>
      </div>
    </div>
  );
}
