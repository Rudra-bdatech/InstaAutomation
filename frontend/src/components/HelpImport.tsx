import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, Loader2, X } from 'lucide-react';
import { api, jsonBody } from '../api';
import { DarkSelect } from './DarkSelect';
import { Switch } from './SettingsUi';
import OverlayScrollbar from './OverlayScrollbar';

interface Page {
  url: string;
  label: string;
}

interface Progress {
  running: boolean;
  total: number;
  done?: number;
  created?: number;
  published?: boolean;
  skipped?: { url: string; reason: string }[];
}

const field =
  'w-full bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.2]';

async function detail(res: Response, fallback: string) {
  const data = await res.json().catch(() => null);
  return typeof data?.detail === 'string' ? data.detail : fallback;
}

/** Drawer that copies articles from another help website into the Help Center. */
export function HelpImport({
  collections,
  onClose,
  onChanged,
}: {
  collections: { id: number; title: string }[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const [url, setUrl] = useState('');
  const [wholeSite, setWholeSite] = useState(true);
  const [pages, setPages] = useState<Page[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [collection, setCollection] = useState('');
  const [publish, setPublish] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const created = useRef(0);
  const changed = useRef(onChanged);
  changed.current = onChanged;

  const poll = useCallback(async () => {
    const res = await api('/api/help/import');
    if (!res.ok) return null;
    const p: Progress = await res.json();
    if ((p.created ?? 0) !== created.current) {
      created.current = p.created ?? 0;
      changed.current(); // new articles appear in the list while the import runs
    }
    setProgress(p);
    return p;
  }, []);

  // Opening the drawer while an import runs shows its progress.
  useEffect(() => {
    void (async () => {
      const p = await poll();
      if (!p?.running) setProgress(null);
    })();
  }, [poll]);

  useEffect(() => {
    if (!progress?.running) return;
    const t = window.setInterval(() => void poll(), 1500);
    return () => window.clearInterval(t);
  }, [progress?.running, poll]);

  const scan = async () => {
    setBusy(true);
    setError(null);
    const res = await api('/api/help/import/scan', { method: 'POST', ...jsonBody({ url: url.trim(), whole_site: wholeSite }) });
    setBusy(false);
    if (!res.ok) return setError(await detail(res, 'Could not read that link'));
    const list: Page[] = (await res.json()).pages;
    setPages(list);
    setPicked(new Set(list.map((p) => p.url)));
  };

  const start = async () => {
    setBusy(true);
    setError(null);
    const urls = (pages ?? []).filter((p) => picked.has(p.url)).map((p) => p.url);
    const res = await api('/api/help/import', {
      method: 'POST',
      ...jsonBody({ urls, collection_id: collection ? Number(collection) : null, publish }),
    });
    setBusy(false);
    if (!res.ok) return setError(await detail(res, 'Could not start the import'));
    created.current = 0;
    setProgress(await res.json());
  };

  const toggle = (u: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(u)) next.delete(u);
      else next.add(u);
      return next;
    });

  const allPicked = !!pages && picked.size === pages.length;
  const finished = progress && !progress.running;

  return (
    <div className="fixed inset-0 z-[80] flex justify-end p-1.5 bg-black/40 backdrop-blur-[2px] apple-backdrop" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="h-full w-full max-w-[480px] bg-[#141416] border border-[#262629] rounded-xl overflow-hidden flex flex-col shadow-2xl apple-drawer-right">
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.06]">
          <p className="text-sm font-semibold text-white">Import from another help site</p>
          <button type="button" onClick={onClose} className="p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.07]"><X size={16} /></button>
        </div>

        <div className="flex-1 overflow-y-auto no-scrollbar relative p-5 space-y-5">
          <OverlayScrollbar topInset={0} />
          {progress ? (
            <div className="space-y-4">
              <div className="rounded-2xl bg-white/[0.04] p-4 space-y-3">
                <div className="flex items-center gap-2 text-sm text-white font-medium">
                  {finished ? <CheckCircle2 size={16} className="text-emerald-400" /> : <Loader2 size={16} className="animate-spin text-zinc-400" />}
                  {finished
                    ? `Imported ${progress.created ?? 0} article${progress.created === 1 ? '' : 's'}`
                    : `Importing page ${Math.min((progress.done ?? 0) + 1, progress.total)} of ${progress.total}…`}
                </div>
                <div className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                  <div className="h-full bg-white transition-all duration-500" style={{ width: `${progress.total ? ((progress.done ?? 0) / progress.total) * 100 : 0}%` }} />
                </div>
                <p className="text-xs text-zinc-500">
                  {progress.published
                    ? 'They are published, and the chatbot learns them too.'
                    : 'They are saved as drafts. Open each one, check it, then click Publish.'}
                  {!finished && ' You can close this; the import keeps going.'}
                </p>
              </div>
              {!!progress.skipped?.length && (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-zinc-400">Skipped {progress.skipped.length}</p>
                  <ul className="space-y-1.5">
                    {progress.skipped.map((s) => (
                      <li key={s.url} className="rounded-xl bg-black/20 px-3 py-2">
                        <p className="text-xs text-zinc-300 truncate" title={s.url}>{s.url}</p>
                        <p className="text-[11px] text-zinc-500">{s.reason}</p>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ) : !pages ? (
            <>
              <p className="text-sm text-zinc-400">
                Paste a link to your current help site or one of its articles. Each page becomes an article, with its headings, lists, links, pictures and tables.
              </p>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-400">Link</label>
                <input
                  className={field}
                  value={url}
                  autoFocus
                  placeholder="https://help.yourbrand.com"
                  onChange={(e) => setUrl(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && url.trim()) void scan(); }}
                />
              </div>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm text-zinc-200">Every page under this link</p>
                  <p className="text-xs text-zinc-500">Finds up to 100 pages. You choose which ones next.</p>
                </div>
                <Switch checked={wholeSite} onChange={setWholeSite} label="Every page under this link" />
              </div>
              <p className="text-[11px] text-zinc-500">
                Works with sites that show their text without logging in, like Zendesk, Intercom, Freshdesk or WordPress. Pages that need a login can't be read.
              </p>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between">
                <p className="text-sm text-zinc-300">{picked.size} of {pages.length} pages chosen</p>
                <button type="button" onClick={() => setPicked(allPicked ? new Set() : new Set(pages.map((p) => p.url)))} className="text-xs text-zinc-400 hover:text-white">
                  {allPicked ? 'Choose none' : 'Choose all'}
                </button>
              </div>
              <ul className="rounded-2xl border border-white/[0.06] divide-y divide-white/[0.05] max-h-[340px] overflow-y-auto no-scrollbar relative">
                {pages.map((p) => (
                  <li key={p.url}>
                    <label className="flex items-center gap-3 px-3 py-2 cursor-pointer hover:bg-white/[0.03]">
                      <input type="checkbox" checked={picked.has(p.url)} onChange={() => toggle(p.url)} className="accent-white" />
                      <span className="min-w-0" title={p.url}>
                        <span className="block text-sm text-zinc-200 truncate">{p.label}</span>
                        <span className="block text-[11px] text-zinc-500 truncate">{p.url.replace(/^https?:\/\//, '')}</span>
                      </span>
                    </label>
                  </li>
                ))}
              <OverlayScrollbar as="li" />
              </ul>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-400">Put them in</label>
                <DarkSelect
                  value={collection}
                  onChange={setCollection}
                  options={[{ value: '', label: 'No collection' }, ...collections.map((c) => ({ value: String(c.id), label: c.title }))]}
                />
              </div>
              <div className="flex items-center justify-between gap-3 rounded-2xl bg-white/[0.04] p-4">
                <div>
                  <p className="text-sm font-medium text-white">Publish right away</p>
                  <p className="text-xs text-zinc-500">Off saves drafts, so you can check each article first.</p>
                </div>
                <Switch checked={publish} onChange={setPublish} label="Publish right away" />
              </div>
              <p className="text-[11px] text-zinc-500">
                Pages with the same title as an article you already have are skipped. If this site is also in Knowledge, remove it there once these are published, so the chatbot doesn't read everything twice.
              </p>
            </>
          )}
          {error && <p className="text-sm text-rose-300">{error}</p>}
        </div>

        <div className="flex items-center gap-2 px-5 py-4 border-t border-white/[0.06]">
          {pages && !progress && (
            <button type="button" onClick={() => { setPages(null); setError(null); }} className="px-4 py-1.5 rounded-full text-sm text-zinc-300 hover:bg-white/[0.07]">Back</button>
          )}
          <button type="button" onClick={onClose} className="ml-auto px-4 py-1.5 rounded-full text-sm text-zinc-300 hover:bg-white/[0.07]">
            {progress ? 'Close' : 'Cancel'}
          </button>
          {finished ? (
            <button type="button" onClick={() => { setProgress(null); setPages(null); setUrl(''); }} className="px-4 py-1.5 rounded-full text-sm font-medium bg-white text-[#0a0a0a] hover:bg-zinc-200">
              Import more
            </button>
          ) : !progress && (
            <button
              type="button"
              disabled={busy || (pages ? picked.size === 0 : !url.trim())}
              onClick={() => void (pages ? start() : scan())}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-sm font-medium bg-white text-[#0a0a0a] hover:bg-zinc-200 disabled:opacity-40"
            >
              {busy ? <Loader2 size={14} className="animate-spin" /> : pages && <Download size={14} />}
              {pages ? `Import ${picked.size} page${picked.size === 1 ? '' : 's'}` : busy ? 'Finding pages…' : 'Find pages'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
