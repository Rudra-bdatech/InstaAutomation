import { useState } from 'react';
import { ChevronRight, Download, Globe, Instagram, Loader2, Mail, Search, Users } from 'lucide-react';
import { downloadFile, TZ_OFFSET_MIN } from '../api';

export interface ContactItem {
  subscriber_id: string;
  username: string | null;
  first_name: string | null;
  email?: string | null;
  channel?: string;
  profile_pic_url?: string | null;
  status: string;
  stage: string;
  created_at: string;
}

type ChannelFilter = 'all' | 'web' | 'instagram' | 'email';

const channelOf = (c: { channel?: string }): 'web' | 'instagram' | 'email' =>
  c.channel === 'instagram' ? 'instagram' : c.channel === 'email' ? 'email' : 'web';

const AVATAR_TINTS = [
  'bg-violet-500/20 text-violet-200',
  'bg-sky-500/20 text-sky-200',
  'bg-emerald-500/20 text-emerald-200',
  'bg-amber-500/20 text-amber-200',
  'bg-pink-500/20 text-pink-200',
  'bg-teal-500/20 text-teal-200',
];

function displayName(c: ContactItem): string {
  if (c.first_name) return c.first_name;
  if (c.username) return `@${c.username}`;
  return c.channel === 'instagram' ? 'Instagram user' : c.channel === 'email' ? 'Email contact' : 'Website visitor';
}

/** The second line: something a person recognises, never an internal ID. */
function detail(c: ContactItem): string {
  if (c.email) return c.email;
  if (c.username && c.first_name) return `@${c.username}`;
  return c.channel === 'instagram' ? 'No email yet' : 'Anonymous visitor';
}

function ContactPic({ url }: { url?: string | null }) {
  const [broken, setBroken] = useState(false);
  if (!url || broken) return null;
  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      className="absolute inset-0 w-full h-full rounded-full object-cover"
    />
  );
}

function initials(name: string): string {
  const words = name.replace(/^@/, '').split(/[\s._-]+/).filter(Boolean);
  return ((words[0]?.[0] ?? '?') + (words[1]?.[0] ?? '')).toUpperCase();
}

function tint(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return AVATAR_TINTS[h % AVATAR_TINTS.length];
}

/** Everyone who chatted with the project, Apple Contacts style. Clicking opens their chat. */
export function ContactsPage({
  contacts,
  search,
  onSearch,
  onOpen,
}: {
  contacts: ContactItem[];
  search: string;
  onSearch: (q: string) => void;
  onOpen: (subscriberId: string) => void;
}) {
  const [channel, setChannel] = useState<ChannelFilter>('all');
  const [exporting, setExporting] = useState(false);
  const exportCsv = async () => {
    setExporting(true);
    const params = new URLSearchParams({ q: search, channel, tz_offset_min: String(TZ_OFFSET_MIN) });
    const error = await downloadFile(`/api/exports/contacts.csv?${params}`);
    setExporting(false);
    if (error) window.alert(error);
  };
  const counts = {
    all: contacts.length,
    web: contacts.filter((c) => channelOf(c) === 'web').length,
    instagram: contacts.filter((c) => channelOf(c) === 'instagram').length,
    email: contacts.filter((c) => channelOf(c) === 'email').length,
  };
  const shown = contacts.filter((c) => channel === 'all' || channelOf(c) === channel);
  const filters: { id: ChannelFilter; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'web', label: 'Chatbot' },
    { id: 'instagram', label: 'Instagram' },
    ...(counts.email > 0 || channel === 'email' ? [{ id: 'email' as const, label: 'Email' }] : []),
  ];

  return (
    <div className="space-y-5">
      <header className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold tracking-[-0.025em] text-white">Contacts</h2>
        </div>
        <div className="flex items-center gap-2 w-full sm:w-auto">
        <label className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            id="contacts-search"
            name="contacts-search"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            placeholder="Search"
            aria-label="Search name, @username or email"
            className="w-full h-9 rounded-full bg-white/[0.06] border border-white/[0.06] pl-9 pr-3 text-base md:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/[0.18] transition-colors"
          />
        </label>
        <button
          type="button"
          onClick={() => void exportCsv()}
          disabled={exporting}
          title="Download the contacts shown (search and channel apply) as a CSV file for Excel"
          className="apple-press inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full text-xs font-medium bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-zinc-200 hover:text-white disabled:opacity-50 shrink-0"
        >
          {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
          Export
        </button>
        </div>
      </header>

      <div className="flex w-full sm:inline-flex sm:w-auto rounded-full bg-white/[0.05] border border-white/[0.06] p-0.5" role="tablist">
        {filters.map((f) => (
          <button
            key={f.id}
            role="tab"
            aria-selected={channel === f.id}
            onClick={() => setChannel(f.id)}
            className={`apple-press flex-1 sm:flex-none whitespace-nowrap px-1.5 sm:px-3.5 py-1.5 rounded-full text-[12.5px] sm:text-[13px] transition-colors ${
              channel === f.id ? 'bg-white/[0.13] text-white font-medium shadow-sm' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {f.label}
            <span className={`ml-1 sm:ml-1.5 tabular-nums ${channel === f.id ? 'text-zinc-300' : 'text-zinc-500'}`}>
              {counts[f.id]}
            </span>
          </button>
        ))}
      </div>

      {shown.length === 0 ? (
        <div className="bg-white/[0.04] border border-white/[0.03] rounded-[22px] px-5 py-12 text-center">
          <Users className="w-6 h-6 text-zinc-600 mx-auto" />
          <div className="text-sm text-zinc-200 mt-2">{search ? 'No matches' : 'No contacts yet'}</div>
          <div className="text-xs text-zinc-500 mt-1">
            {search
              ? 'Try a different name, @username or email.'
              : 'People appear here once they chat with your bot or DM you on Instagram.'}
          </div>
        </div>
      ) : (
        <ul className="bg-white/[0.04] border border-white/[0.03] rounded-[22px] overflow-hidden">
          {shown.map((c) => {
            const name = displayName(c);
            const instagram = c.channel === 'instagram';
            const isEmail = c.channel === 'email';
            return (
              <li key={c.subscriber_id} className="border-t border-white/[0.05] first:border-t-0">
                <button
                  type="button"
                  onClick={() => onOpen(c.subscriber_id)}
                  className="group w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-white/[0.04] active:bg-white/[0.06] transition-colors"
                >
                  <span
                    className={`relative w-9 h-9 rounded-full flex items-center justify-center text-[12px] font-semibold shrink-0 ${tint(c.subscriber_id)}`}
                  >
                    {initials(name)}
                    <ContactPic url={c.profile_pic_url} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-white truncate">{name}</span>
                    <span className="block text-xs text-zinc-500 truncate">{detail(c)}</span>
                  </span>
                  {c.status !== 'active' && (
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-rose-500/10 text-rose-300 capitalize shrink-0">
                      {c.status}
                    </span>
                  )}
                  <span className="hidden sm:inline text-xs text-zinc-500 capitalize shrink-0 w-16 text-right">
                    {c.stage}
                  </span>
                  <span
                    title={instagram ? 'Instagram' : isEmail ? 'Email' : 'Chatbot'}
                    className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 ${
                      instagram ? 'bg-pink-500/10 text-pink-300' : isEmail ? 'bg-indigo-500/10 text-indigo-300' : 'bg-sky-500/10 text-sky-300'
                    }`}
                  >
                    {instagram ? <Instagram className="w-3.5 h-3.5" /> : isEmail ? <Mail className="w-3.5 h-3.5" /> : <Globe className="w-3.5 h-3.5" />}
                  </span>
                  <ChevronRight className="w-4 h-4 text-zinc-600 group-hover:text-zinc-400 shrink-0" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {contacts.length >= 200 && (
        <p className="text-xs text-zinc-500 text-center">
          Showing latest 200 contacts — use search or Export CSV for more.
        </p>
      )}
    </div>
  );
}
