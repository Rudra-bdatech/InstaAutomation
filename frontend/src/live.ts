import { useEffect, useRef } from 'react';
import { NOTIFICATIONS_REFRESH_EVENT } from './components/NotificationBell';

/** Something changed on the server; `detail` is what, e.g. "message.created" or "projects". */
export const LIVE_EVENT = 'ha:live';
export const tellPages = (what: string) => window.dispatchEvent(new CustomEvent(LIVE_EVENT, { detail: what }));

/** Changes that move a list or a number. Typing dots and "seen" ticks don't. */
const WORK = /^(message|lead|ticket|conversation|handover|note|bot|reconnected)\b/;

/**
 * Keep a page's numbers and lists live: `reload` runs quietly after each change, at most once
 * per `gap`, and only while the tab is on screen (it catches up when you come back).
 * Not for forms: news must never overwrite what someone is typing.
 */
export function useLiveReload(reload: () => unknown, { gap = 3000, when = WORK, on = true } = {}) {
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(() => {
    if (!on) return;
    let timer = 0;
    let last = 0;
    let missed = false;
    const run = () => {
      timer = 0;
      if (document.hidden) {
        missed = true;
        return;
      }
      last = Date.now();
      void latest.current();
    };
    const news = (e: Event) => {
      if (!when.test(String((e as CustomEvent).detail)) || timer) return;
      // The change is saved just before or after its news: a short wait catches it.
      timer = window.setTimeout(run, Math.max(600, last + gap - Date.now()));
    };
    const back = () => {
      if (document.hidden || !missed) return;
      missed = false;
      if (!timer) run();
    };
    window.addEventListener(LIVE_EVENT, news);
    document.addEventListener('visibilitychange', back);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(LIVE_EVENT, news);
      document.removeEventListener('visibilitychange', back);
    };
  }, [gap, when, on]);
}

/** The one connection for news outside the open project: the bell, access, projects, team. */
export function useLiveNews({ onAccount, onProjects }: { onAccount: () => void; onProjects: () => void }) {
  const handlers = useRef({ onAccount, onProjects });
  handlers.current = { onAccount, onProjects };
  useEffect(() => {
    let ws: WebSocket | null = null;
    let closed = false;
    let retry = 0;
    let timer = 0;
    let before = false;
    const refreshBell = () => window.dispatchEvent(new Event(NOTIFICATIONS_REFRESH_EVENT));

    const connect = () => {
      window.clearTimeout(timer);
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const mine = new WebSocket(`${proto}//${window.location.host}/ws/live`);
      ws = mine;
      mine.onopen = () => {
        retry = 0;
        if (before) {
          // News may have passed while the connection was down.
          refreshBell();
          handlers.current.onAccount();
          handlers.current.onProjects();
          tellPages('reconnected');
        }
        before = true;
      };
      mine.onmessage = (e) => {
        let what = '';
        try {
          what = String(JSON.parse(String(e.data)).type);
        } catch {
          return;
        }
        if (what === 'bell') refreshBell();
        // Read or cleared, maybe in this very tab: let its own animation finish first.
        else if (what === 'bell.read') window.setTimeout(refreshBell, 700);
        else if (what === 'account') {
          handlers.current.onAccount();
          handlers.current.onProjects();
        } else if (what === 'projects') handlers.current.onProjects();
        tellPages(what);
      };
      mine.onclose = (e) => {
        if (closed || mine !== ws) return;
        if (e.code === 4401) {
          handlers.current.onAccount(); // signed out, or the account was turned off
          return;
        }
        if (e.code === 4403) return;
        retry = Math.min(retry + 1, 5);
        timer = window.setTimeout(connect, 1000 * 2 ** retry);
      };
    };
    // Back from sleep or from another app: don't sit out the wait.
    const wake = () => {
      if (!document.hidden && ws?.readyState === WebSocket.CLOSED) connect();
    };
    connect();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    return () => {
      closed = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      ws?.close();
    };
  }, []);
}
