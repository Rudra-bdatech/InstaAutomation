// Fetch wrapper that sends the selected project with every API call.

const STORAGE_KEY = 'instaflow.projectId';

export interface ProjectSummary {
  id: number;
  name: string;
  ig_connected: boolean;
  ig_handle: string;
  team_chat_editor?: boolean;
  banners_enabled?: boolean;
  /** An admin, or this project's manager: every page of it is open. */
  can_manage?: boolean;
}

export type WidgetTheme = 'light' | 'dark' | 'auto';
export type WidgetPosition = 'right' | 'left';
export type LauncherStyle = 'circle' | 'pill';
export type LauncherIcon = 'robot' | 'chat' | 'sparkles' | 'logo';
export type HeaderStyle = 'default' | 'solid' | 'gradient';
export type HeaderGradientType = 'glow' | 'diagonal' | 'vertical' | 'horizontal' | 'custom';
export type HomeLogoPosition = 'left' | 'center';
export type HomeCover = 'none' | 'color' | 'image';
export type HeaderAlign = 'left' | 'center' | 'right';
export type HomeLinkIcon = 'book' | 'calendar' | 'sparkles' | 'tag' | 'globe' | 'link';
export type ChatWallpaper = 'none' | 'dots' | 'grid' | 'waves' | 'mesh' | `doodle-${string}`;
export type BubbleStyle = 'rounded' | 'compact' | 'pill';
export type FontFamily =
  | 'system'
  | 'site'
  | 'serif'
  | 'mono'
  | 'inter'
  | 'roboto'
  | 'open-sans'
  | 'lato'
  | 'dm-sans'
  | 'manrope'
  | 'poppins'
  | 'nunito'
  | 'plus-jakarta-sans'
  | 'montserrat'
  | 'playfair-display'
  | 'lora'
  | 'merriweather'
  | 'jetbrains-mono'
  | 'noto-sans-devanagari';
export type TextSize = 'small' | 'medium' | 'large';

export interface HomeLink {
  title: string;
  subtitle?: string;
  url: string;
  icon?: HomeLinkIcon;
  new_tab?: boolean;
}

export type ChatbotTrigger = 'message_contains' | 'first_message' | 'ticket_raised';
export type ChatbotMatchMode = 'any' | 'all';
/** Which conversations a rule runs on. */
export type ChatbotChannel = 'both' | 'web' | 'email';

export interface ChatbotRule {
  id: string;
  name: string;
  enabled: boolean;
  trigger: ChatbotTrigger;
  keywords: string;
  match_mode: ChatbotMatchMode;
  channel?: ChatbotChannel;
  add_tag: string;
  assign_to: string;
  /** Team the chat is given to (an Inbox team id), or none. */
  assign_team?: number | null;
  hand_off: boolean;
  auto_reply: string;
  internal_note: string;
}


export interface ProactiveRule {
  match: string;
  message: string;
  delay_seconds?: number;
}

export interface ProjectDetail extends ProjectSummary {
  ig_user_id: string;
  ai_enabled: boolean;
  ai_system_prompt: string;
  bot_threshold: number;
  handoff_message: string;
  widget_key: string;
  widget_secret: string;
  widget_origins: string[];
  widget_settings: {
    title?: string;
    color?: string;
    greeting?: string;
    avatar_url?: string;
    ask_contact?: boolean;
    always_ask_ticket_contact?: boolean;
    email_powered_by?: boolean;
    theme?: WidgetTheme;
    identify_mode?: 'anonymous' | 'form' | 'login';
    position?: WidgetPosition;
    side_offset?: number;
    bottom_offset?: number;
    launcher_style?: LauncherStyle;
    launcher_label?: string;
    launcher_icon?: LauncherIcon;
    launcher_logo_url?: string;
    header_style?: HeaderStyle;
    header_color?: string;
    header_color_2?: string;
    header_gradient_type?: HeaderGradientType;
    header_gradient_angle?: number;
    header_gradient_height?: number;
    header_solid_height?: number;
    input_placeholder?: string;
    show_attachments?: boolean;
    show_emoji?: boolean;
    show_voice?: boolean;
    help_tab?: boolean;
    suggested_articles?: { article_ids?: number[]; rules?: { page: string; article_ids: number[] }[] };
    sound_enabled?: boolean;
    springy_messages?: boolean;
    email_ask?: boolean;
    back_time?: boolean;
    end_chat?: boolean;
    bot_name?: string;
    privacy_url?: string;
    privacy_text?: string;
    proactive_enabled?: boolean;
    proactive_message?: string;
    proactive_delay_seconds?: number;
    proactive_rules?: ProactiveRule[];
    away_text?: string;
    csat_prompt?: string;
    chatbot_rules?: ChatbotRule[];
    home_headline?: string;
    home_subtitle?: string;
    home_headline_color?: string;
    home_subtitle_color?: string;
    home_logo_position?: HomeLogoPosition;
    header_align?: HeaderAlign;
    header_underline?: boolean;
    header_underline_home?: boolean;
    starter_prompts?: string[];
    home_links?: HomeLink[];
    /** Extras for the chatbot, all off until switched on. */
    home_ask?: boolean;
    home_stretch?: boolean;
    home_cover?: HomeCover;
    home_cover_url?: string;
    help_icons?: boolean;
    response_time_text?: string;
    chat_wallpaper?: ChatWallpaper;
    bubble_style?: BubbleStyle;
    font_family?: FontFamily;
    heading_font?: FontFamily | '';
    text_size?: TextSize;
    visitor_bubble_color?: string;
    bot_bubble_color?: string;
    show_powered_by?: boolean;
    show_on_mobile?: boolean;
    hide_on_paths?: string[];
    show_only_on_paths?: string[];
    powered_by_text?: string;
    powered_by_url?: string;
    team_chat_editor?: boolean;
    banners_enabled?: boolean;
    /** Missing means on. */
    gravatar_photos?: boolean;
  };
  ticket_settings: TicketSettings;
}

export interface TicketSettings {
  hours_enabled: boolean;
  days: number[];
  start: string;
  end: string;
  tz_offset_minutes: number;
  reply_target_min: number;
  auto_assign?: boolean;
  overdue_alert?: boolean;
}

function readStoredProjectId(): number | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw && /^\d+$/.test(raw) ? Number(raw) : null;
  } catch {
    return null;
  }
}

let currentProjectId: number | null = readStoredProjectId();

export function getProjectId(): number | null {
  return currentProjectId;
}

export function setProjectId(id: number): void {
  currentProjectId = id;
  try {
    window.localStorage.setItem(STORAGE_KEY, String(id));
  } catch {
    // Private mode or blocked storage: the choice just won't survive a reload.
  }
}

let motion: Promise<void> | null = null;

/**
 * While something big is moving on screen, answers wait until it has landed: each one redraws
 * the page, and that is what makes an animation stutter.
 */
export function holdAnswersDuring(moving: Promise<unknown>): void {
  const landed = Promise.race([moving, new Promise((r) => window.setTimeout(r, 1500))])
    .catch(() => undefined)
    .then(() => new Promise<void>((r) => window.setTimeout(r, 40))) // let the last frame show first
    .then(() => {
      if (motion === landed) motion = null;
    });
  motion = landed;
}

export async function api(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (currentProjectId !== null && !headers.has('X-Project-Id')) headers.set('X-Project-Id', String(currentProjectId));
  const res = await fetch(path, { ...init, headers });
  while (motion) await motion;
  return res;
}

/** The browser's minutes ahead of UTC (India = 330), for times in exported files. */
export const TZ_OFFSET_MIN = -new Date().getTimezoneOffset();

/** Download a file from the API (with the project header), using the server's file name. */
export async function downloadFile(path: string): Promise<string | null> {
  const res = await api(path);
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    return typeof data?.detail === 'string' ? data.detail : 'Download failed. Try again.';
  }
  const blob = await res.blob();
  const match = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = match?.[1] ?? 'export';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return null;
}

export function jsonBody(data: unknown): RequestInit {
  return { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) };
}
