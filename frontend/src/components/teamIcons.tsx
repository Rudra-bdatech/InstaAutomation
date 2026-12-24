import { useState } from 'react';
import {
  AlertTriangle,
  Award,
  BadgeCheck,
  Banknote,
  Wallet,
  Boxes,
  Briefcase,
  Bug,
  Building2,
  Calendar,
  Car,
  ClipboardList,
  Clock,
  Coins,
  Cpu,
  CreditCard,
  Check,
  CircleX,
  RefreshCw,
  Crown,
  Factory,
  FileText,
  Flag,
  Gem,
  Gift,
  Globe,
  GraduationCap,
  Handshake,
  Headphones,
  Headset,
  Heart,
  Home,
  KeyRound,
  Landmark,
  Laptop,
  Leaf,
  LifeBuoy,
  Lock,
  Mail,
  MapPin,
  Megaphone,
  MessageCircle,
  Package,
  PackageCheck,
  PackageOpen,
  Percent,
  Phone,
  PiggyBank,
  Plane,
  Receipt,
  Rocket,
  RotateCcw,
  Scale,
  Search,
  Settings,
  ShieldCheck,
  Ship,
  ShoppingBag,
  ShoppingCart,
  Smartphone,
  Smile,
  Sparkles,
  Star,
  Stethoscope,
  Store,
  Tag,
  ThumbsUp,
  Ticket,
  Truck,
  Undo2,
  UserRound,
  UsersRound,
  Utensils,
  Warehouse,
  Wrench,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import OverlayScrollbar from './OverlayScrollbar';
import { SearchHints } from './SearchHints';

const SEARCH_HINTS = ['Refund', 'Delivery', 'Courier', 'Money'];

/* Team icons and colours: picked in Settings → Teams, shown wherever a team appears. */

export interface TeamIconDef {
  name: string;
  label: string;
  Icon: LucideIcon;
  /** Extra words for the search box and for guessing an icon from a team's name. */
  words: string;
}

const def = (name: string, label: string, Icon: LucideIcon, words = ''): TeamIconDef => ({
  name,
  label,
  Icon,
  words: `${label} ${words}`.toLowerCase(),
});

export const TEAM_ICONS: TeamIconDef[] = [
  def('users', 'Team', UsersRound, 'group people general'),
  def('credit-card', 'Card', CreditCard, 'billing payment payments card charge'),
  def('wallet', 'Wallet', Wallet, 'wallet money'),
  def('receipt', 'Receipt', Receipt, 'invoice invoices bill billing'),
  def('coins', 'Coins', Coins, 'money finance cost price'),
  def('banknote', 'Cash', Banknote, 'cash money cod'),
  def('piggy-bank', 'Savings', PiggyBank, 'savings finance'),
  def('landmark', 'Bank', Landmark, 'bank finance'),
  def('percent', 'Discount', Percent, 'discount offer coupon promo sale'),
  def('rotate-ccw', 'Refund', RotateCcw, 'refund refunds money back chargeback'),
  def('undo', 'Return', Undo2, 'return returns exchange exchanges send back'),
  def('package-open', 'Open box', PackageOpen, 'unboxing damaged returns'),
  def('package', 'Package', Package, 'box order orders parcel product bulk'),
  def('package-check', 'Delivered', PackageCheck, 'box delivered fulfilment fulfillment'),
  def('boxes', 'Stock', Boxes, 'box boxes stock inventory wholesale bulk'),
  def('truck', 'Delivery', Truck, 'delivery shipping courier logistics dispatch'),
  def('map-pin', 'Location', MapPin, 'tracking address location pickup'),
  def('store', 'Store', Store, 'store shop retail pickup marketplace'),
  def('cart', 'Cart', ShoppingCart, 'cart checkout purchase sales'),
  def('bag', 'Shopping', ShoppingBag, 'shopping order sales'),
  def('tag', 'Tag', Tag, 'pricing price product catalogue'),
  def('gift', 'Gift', Gift, 'gift loyalty rewards'),
  def('crown', 'VIP', Crown, 'vip premium priority'),
  def('star', 'Star', Star, 'priority important feedback review'),
  def('gem', 'Premium', Gem, 'premium luxury vip'),
  def('heart', 'Care', Heart, 'customer care loyalty wellbeing'),
  def('headset', 'Support', Headset, 'support help desk helpdesk service'),
  def('headphones', 'Listening', Headphones, 'call audio'),
  def('life-buoy', 'Help', LifeBuoy, 'help rescue escalation'),
  def('message', 'Chat', MessageCircle, 'chat messages social'),
  def('phone', 'Phone', Phone, 'phone call calls'),
  def('mail', 'Email', Mail, 'email mail'),
  def('wrench', 'Repairs', Wrench, 'repair repairs maintenance service warranty'),
  def('bug', 'Bugs', Bug, 'bug bugs issue'),
  def('shield-check', 'Security', ShieldCheck, 'security fraud trust safety warranty'),
  def('lock', 'Lock', Lock, 'privacy login password'),
  def('key', 'Access', KeyRound, 'account accounts login access'),
  def('settings', 'Settings', Settings, 'setup operations ops'),
  def('cpu', 'Tech', Cpu, 'technical tech it hardware support'),
  def('laptop', 'Laptop', Laptop, 'software it'),
  def('smartphone', 'Mobile', Smartphone, 'app mobile phone'),
  def('globe', 'Global', Globe, 'international global website web'),
  def('building', 'Company', Building2, 'corporate business company enterprise b2b'),
  def('briefcase', 'Business', Briefcase, 'business sales corporate'),
  def('handshake', 'Partners', Handshake, 'partners partnerships deals'),
  def('user', 'Person', UserRound, 'account customer profile'),
  def('graduation', 'Training', GraduationCap, 'training education onboarding'),
  def('calendar', 'Booking', Calendar, 'booking bookings appointment schedule'),
  def('clock', 'Waiting', Clock, 'pending delay late'),
  def('circle-x', 'Cancel', CircleX, 'cancel cancellation cancellations'),
  def('refresh', 'Repeat', RefreshCw, 'subscription subscriptions renewal renewals recurring'),
  def('zap', 'Urgent', Zap, 'urgent fast escalation'),
  def('rocket', 'Launch', Rocket, 'launch growth onboarding'),
  def('megaphone', 'Marketing', Megaphone, 'marketing campaigns ads'),
  def('sparkles', 'New', Sparkles, 'new features'),
  def('scale', 'Legal', Scale, 'legal compliance dispute disputes'),
  def('file', 'Documents', FileText, 'documents docs paperwork'),
  def('clipboard', 'Tasks', ClipboardList, 'tasks quality checklist'),
  def('factory', 'Factory', Factory, 'manufacturing production'),
  def('warehouse', 'Warehouse', Warehouse, 'warehouse inventory wholesale'),
  def('plane', 'Travel', Plane, 'travel flight flights international'),
  def('ship', 'Shipping', Ship, 'shipping freight export'),
  def('utensils', 'Food', Utensils, 'food restaurant'),
  def('stethoscope', 'Health', Stethoscope, 'health medical'),
  def('home', 'Home', Home, 'home property'),
  def('car', 'Car', Car, 'car vehicle auto'),
  def('ticket', 'Tickets', Ticket, 'tickets events'),
  def('badge-check', 'Verified', BadgeCheck, 'verified quality approval kyc'),
  def('alert', 'Issues', AlertTriangle, 'complaint complaints issue problem escalation'),
  def('thumbs-up', 'Feedback', ThumbsUp, 'feedback reviews'),
  def('smile', 'Happiness', Smile, 'happiness experience cx'),
  def('award', 'Rewards', Award, 'rewards loyalty points'),
  def('flag', 'Reports', Flag, 'report reports abuse'),
  def('leaf', 'Green', Leaf, 'eco sustainability'),
];

const BY_NAME = new Map(TEAM_ICONS.map((i) => [i.name, i]));

/** Colours a team can have: icon colour and a soft tile behind it (works in light and dark). */
export const TEAM_COLORS = {
  sky: { label: 'Blue', fg: '#0ea5e9' },
  violet: { label: 'Purple', fg: '#8b5cf6' },
  emerald: { label: 'Green', fg: '#10b981' },
  amber: { label: 'Yellow', fg: '#d97706' },
  rose: { label: 'Pink', fg: '#f43f5e' },
  orange: { label: 'Orange', fg: '#f97316' },
  teal: { label: 'Teal', fg: '#14b8a6' },
  zinc: { label: 'Grey', fg: '#71717a' },
} as const;
export type TeamColor = keyof typeof TEAM_COLORS;
export const TEAM_COLOR_NAMES = Object.keys(TEAM_COLORS) as TeamColor[];

/** Best icon for a team name: "Refunds" → refund arrow, "VIP customers" → crown. */
export function guessTeamIcon(teamName: string): TeamIconDef {
  const words = teamName.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  let best: TeamIconDef | undefined;
  let bestScore = 0;
  for (const icon of TEAM_ICONS) {
    const pool = icon.words.split(' ');
    let score = 0;
    words.forEach((w, i) => {
      // Earlier words in the name count more ("VIP customers" is about VIP).
      const weight = words.length - i;
      if (pool.includes(w)) score += 3 * weight;
      else if (w.length > 3 && pool.some((p) => p.startsWith(w) || w.startsWith(p))) score += weight;
    });
    if (score > bestScore) {
      best = icon;
      bestScore = score;
    }
  }
  return best ?? TEAM_ICONS[0];
}

/** Stable colour for a team that hasn't picked one, so teams don't all look the same. */
export function guessTeamColor(teamName: string): TeamColor {
  let h = 0;
  for (const ch of teamName.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TEAM_COLOR_NAMES[h % (TEAM_COLOR_NAMES.length - 1)]; // grey is never guessed
}

export interface TeamLook {
  icon: TeamIconDef;
  color: TeamColor;
  fg: string;
}

/** The icon and colour a team shows: what was picked, or a guess from its name. */
export function teamLook(team: { name: string; icon?: string | null; color?: string | null }): TeamLook {
  const icon = (team.icon && BY_NAME.get(team.icon)) || guessTeamIcon(team.name);
  const color: TeamColor =
    team.color && team.color in TEAM_COLORS ? (team.color as TeamColor) : guessTeamColor(team.name);
  return { icon, color, fg: TEAM_COLORS[color].fg };
}

/** A team's icon on a soft rounded tile in its colour. */
export function TeamIcon({
  team,
  size = 'sm',
  className = '',
}: {
  team: { name: string; icon?: string | null; color?: string | null };
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}) {
  const look = teamLook(team);
  const box = size === 'xs' ? 'w-4 h-4 rounded-[5px]' : size === 'sm' ? 'w-5 h-5 rounded-md' : 'w-8 h-8 rounded-[10px]';
  const glyph = size === 'xs' ? 'w-2.5 h-2.5' : size === 'sm' ? 'w-3 h-3' : 'w-4 h-4';
  const Icon = look.icon.Icon;
  return (
    <span
      aria-hidden
      className={`${box} shrink-0 inline-flex items-center justify-center ${className}`}
      style={{ color: look.fg, backgroundColor: `${look.fg}26` }}
    >
      <Icon className={glyph} strokeWidth={2.25} />
    </span>
  );
}

/** Settings → Teams: pick a team's icon (with search) and colour. Empty = guessed from the name. */
export function TeamLookPicker({
  name,
  icon,
  color,
  onChange,
}: {
  name: string;
  icon: string | null;
  color: string | null;
  onChange: (next: { icon: string | null; color: string | null }) => void;
}) {
  const [q, setQ] = useState('');
  const look = teamLook({ name: name || 'Team', icon, color });
  const needle = q.trim().toLowerCase();
  const shown = needle ? TEAM_ICONS.filter((i) => i.words.includes(needle)) : TEAM_ICONS;
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <TeamIcon team={{ name: name || 'Team', icon, color }} size="md" />
        <div className="min-w-0 flex-1">
          <div className="text-sm text-zinc-200 truncate">{name.trim() || 'New team'}</div>
          <div className="text-[11px] text-zinc-500">
            {icon ? look.icon.label : `${look.icon.label} · picked from the name`}
          </div>
        </div>
        {(icon || color) && (
          <button
            type="button"
            onClick={() => onChange({ icon: null, color: null })}
            className="shrink-0 text-[11px] text-zinc-400 hover:text-white"
          >
            Reset
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Team colour">
        {TEAM_COLOR_NAMES.map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={look.color === c}
            aria-label={TEAM_COLORS[c].label}
            title={TEAM_COLORS[c].label}
            onClick={() => onChange({ icon, color: c })}
            className="w-6 h-6 rounded-full inline-flex items-center justify-center transition-transform hover:scale-110"
            style={{
              backgroundColor: TEAM_COLORS[c].fg,
              boxShadow: look.color === c ? `0 0 0 2px var(--team-ring, #18181b), 0 0 0 4px ${TEAM_COLORS[c].fg}` : undefined,
            }}
          >
            {look.color === c && <Check className="w-3.5 h-3.5 text-white" strokeWidth={3} />}
          </button>
        ))}
      </div>
      <label className="relative block">
        <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search icons"
          className="w-full h-9 rounded-xl bg-black/20 border border-white/[0.08] pl-8 pr-3 text-sm text-white focus:outline-none focus:border-white/[0.2]"
        />
        {!q && <SearchHints words={SEARCH_HINTS} className="left-[33px] text-sm" />}
      </label>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(2.25rem,1fr))] gap-1.5 max-h-44 overflow-y-auto no-scrollbar relative pr-1">
        {shown.map((i) => {
          const on = look.icon.name === i.name;
          return (
            <button
              key={i.name}
              type="button"
              title={i.label}
              aria-label={i.label}
              aria-pressed={on}
              onClick={() => onChange({ icon: i.name, color })}
              className={`h-9 rounded-lg inline-flex items-center justify-center transition-colors ${
                on ? '' : 'text-zinc-400 hover:text-white hover:bg-white/[0.06]'
              }`}
              style={on ? { color: look.fg, backgroundColor: `${look.fg}26`, boxShadow: `inset 0 0 0 1.5px ${look.fg}` } : undefined}
            >
              <i.Icon className="w-4 h-4" />
            </button>
          );
        })}
        {shown.length === 0 && (
          <div className="col-span-full text-xs text-zinc-500 py-2">No icon matches “{q.trim()}”. Try another word.</div>
        )}
      <OverlayScrollbar />
      </div>
    </div>
  );
}
