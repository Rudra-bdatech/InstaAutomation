import { useEffect, useRef, useState } from 'react';
import { ExternalLink, ImagePlus, Loader2, X } from 'lucide-react';
import { api, jsonBody } from '../api';
import { DarkSelect } from './DarkSelect';
import { Switch } from './SettingsUi';

interface SiteSettings {
  enabled: boolean;
  title: string;
  hero_title: string;
  meta_description: string;
  brand_color: string;
  logo_url: string;
  website_url: string;
  website_label: string;
  show_chat: boolean;
  theme: 'auto' | 'light' | 'dark';
  slug: string | null;
  help_url: string | null;
  defaults: { title: string };
  raw: Record<string, unknown>;
}

const field =
  'w-full bg-black/20 border border-white/[0.08] rounded-xl px-3 py-2 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.2]';
const SWATCHES = ['#0a84ff', '#5e5ce6', '#bf5af2', '#ff375f', '#ff9f0a', '#30d158', '#0f766e', '#111827'];

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label className="text-xs font-medium text-zinc-400">{label}</label>
      {children}
      {hint && <p className="text-[11px] text-zinc-500">{hint}</p>}
    </div>
  );
}

/** Drawer for the public help site: on/off, address, name, colours, logo and links. */
export function HelpSiteSettings({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [s, setS] = useState<SiteSettings | null>(null);
  const [slug, setSlug] = useState('');
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void (async () => {
      const res = await api('/api/help/settings');
      if (!res.ok) return setError('Could not load settings');
      const data: SiteSettings = await res.json();
      // Blank fields show their default as a placeholder instead of a filled-in value.
      const raw = data.raw || {};
      setS({
        ...data,
        title: String(raw.title ?? ''),
        hero_title: String(raw.hero_title ?? ''),
        meta_description: String(raw.meta_description ?? ''),
        website_label: String(raw.website_label ?? ''),
      });
      setSlug(data.slug ?? '');
    })();
  }, []);

  const set = <K extends keyof SiteSettings>(k: K, v: SiteSettings[K]) => setS((p) => (p ? { ...p, [k]: v } : p));

  const upload = async (file: File) => {
    setUploading(true);
    const form = new FormData();
    form.append('file', file);
    const res = await api('/api/media/upload', { method: 'POST', body: form });
    setUploading(false);
    const data = await res.json().catch(() => null);
    if (res.ok && data?.url) set('logo_url', String(data.url));
    else setError(typeof data?.detail === 'string' ? data.detail : 'Upload failed');
  };

  const save = async () => {
    if (!s) return;
    setSaving(true);
    setError(null);
    const res = await api('/api/help/settings', {
      method: 'PUT',
      ...jsonBody({
        slug,
        settings: {
          enabled: s.enabled,
          title: s.title,
          hero_title: s.hero_title,
          meta_description: s.meta_description,
          brand_color: s.brand_color,
          logo_url: s.logo_url,
          website_url: s.website_url,
          website_label: s.website_label,
          show_chat: s.show_chat,
          theme: s.theme,
        },
      }),
    });
    setSaving(false);
    const data = await res.json().catch(() => null);
    if (!res.ok) return setError(typeof data?.detail === 'string' ? data.detail : 'Could not save');
    onSaved();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[80] flex justify-end p-1.5 bg-black/40 backdrop-blur-[2px] apple-backdrop" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="h-full w-full max-w-[440px] bg-[#141416] border border-[#262629] rounded-xl overflow-hidden flex flex-col shadow-2xl apple-drawer-right">
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.06]">
          <p className="text-sm font-semibold text-white">Help site settings</p>
          <button type="button" onClick={onClose} className="p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/[0.07]"><X size={16} /></button>
        </div>
        {!s ? (
          <div className="flex-1 flex items-center justify-center text-sm text-zinc-500 gap-2">
            {error ?? <><Loader2 size={16} className="animate-spin" /> Loading…</>}
          </div>
        ) : (
          <>
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              <div className="flex items-center justify-between gap-3 rounded-2xl bg-white/[0.04] p-4">
                <div>
                  <p className="text-sm font-medium text-white">Help site is live</p>
                  <p className="text-xs text-zinc-500">Off hides it from everyone. The chatbot keeps using the articles.</p>
                </div>
                <Switch checked={s.enabled} onChange={(v) => set('enabled', v)} label="Help site is live" />
              </div>

              <Row label="Web address" hint="Changing it breaks links people saved. The chatbot's links update on their own.">
                <div className="flex items-center rounded-xl bg-black/20 border border-white/[0.08] focus-within:border-white/[0.2]">
                  <span className="pl-3 text-xs text-zinc-500 whitespace-nowrap">{(s.help_url ?? '').replace(/[^/]+$/, '')}</span>
                  <input value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} className="flex-1 min-w-0 bg-transparent py-2 pr-3 text-sm text-white focus:outline-none" />
                </div>
              </Row>

              <Row label="Site name">
                <input className={field} value={s.title} maxLength={80} placeholder={s.defaults.title} onChange={(e) => set('title', e.target.value)} />
              </Row>
              <Row label="Headline">
                <input className={field} value={s.hero_title} maxLength={80} placeholder="How can we help?" onChange={(e) => set('hero_title', e.target.value)} />
              </Row>
              <Row label="Description for Google" hint="Shown under your help site in search results.">
                <textarea className={`${field} resize-none`} rows={2} value={s.meta_description} maxLength={300} placeholder="Answers and guides from our team." onChange={(e) => set('meta_description', e.target.value)} />
              </Row>

              <Row label="Logo">
                <div className="flex items-center gap-3">
                  <div className="h-12 w-12 rounded-xl bg-white/[0.06] flex items-center justify-center overflow-hidden">
                    {s.logo_url ? <img src={s.logo_url} alt="" className="max-h-full max-w-full object-contain" /> : <ImagePlus size={18} className="text-zinc-500" />}
                  </div>
                  <button type="button" onClick={() => fileRef.current?.click()} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm text-zinc-200 bg-white/[0.06] hover:bg-white/[0.1]">
                    {uploading && <Loader2 size={13} className="animate-spin" />} {s.logo_url ? 'Change' : 'Upload'}
                  </button>
                  {s.logo_url && <button type="button" onClick={() => set('logo_url', '')} className="text-xs text-zinc-400 hover:text-white">Remove</button>}
                </div>
                <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (fileRef.current) fileRef.current.value = ''; if (f) void upload(f); }} />
              </Row>

              <Row label="Brand colour">
                <div className="flex items-center gap-2 flex-wrap">
                  {SWATCHES.map((c) => (
                    <button key={c} type="button" onClick={() => set('brand_color', c)} style={{ background: c }} className={`h-7 w-7 rounded-full border-2 ${s.brand_color.toLowerCase() === c ? 'border-white' : 'border-transparent'}`} aria-label={c} />
                  ))}
                  <label className="relative h-7 w-7 rounded-full overflow-hidden border border-white/[0.15] cursor-pointer" title="Custom colour" style={{ background: 'conic-gradient(red,yellow,lime,cyan,blue,magenta,red)' }}>
                    <input type="color" value={s.brand_color} onChange={(e) => set('brand_color', e.target.value)} className="absolute inset-0 opacity-0 cursor-pointer" />
                  </label>
                  <input className={`${field} w-28`} value={s.brand_color} maxLength={7} onChange={(e) => set('brand_color', e.target.value)} />
                </div>
              </Row>

              <Row label="Appearance">
                <DarkSelect
                  value={s.theme}
                  onChange={(v) => set('theme', v as SiteSettings['theme'])}
                  options={[
                    { value: 'auto', label: "Match the visitor's device" },
                    { value: 'light', label: 'Always light' },
                    { value: 'dark', label: 'Always dark' },
                  ]}
                />
              </Row>

              <Row label="Link to your website" hint="Shown at the top right of the help site.">
                <input className={field} value={s.website_url} placeholder="https://www.yourbrand.com" onChange={(e) => set('website_url', e.target.value.trim())} />
                <input className={field} value={s.website_label} maxLength={40} placeholder="Go to website" onChange={(e) => set('website_label', e.target.value)} />
              </Row>

              <div className="flex items-center justify-between gap-3 rounded-2xl bg-white/[0.04] p-4">
                <div>
                  <p className="text-sm font-medium text-white">"Chat with us" on articles</p>
                  <p className="text-xs text-zinc-500">Shows your chat widget, so readers can ask the bot or your team.</p>
                </div>
                <Switch checked={s.show_chat} onChange={(v) => set('show_chat', v)} label="Chat with us" />
              </div>
              {error && <p className="text-sm text-rose-300">{error}</p>}
            </div>
            <div className="flex items-center gap-2 px-5 py-4 border-t border-white/[0.06]">
              {s.help_url && (
                <a href={s.help_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-sm text-zinc-400 hover:text-white">
                  <ExternalLink size={14} /> Open
                </a>
              )}
              <button type="button" onClick={onClose} className="ml-auto px-4 py-1.5 rounded-full text-sm text-zinc-300 hover:bg-white/[0.07]">Cancel</button>
              <button type="button" disabled={saving} onClick={() => void save()} className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-sm font-medium bg-white text-[#0a0a0a] hover:bg-zinc-200 disabled:opacity-40">
                {saving && <Loader2 size={14} className="animate-spin" />} Save
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
