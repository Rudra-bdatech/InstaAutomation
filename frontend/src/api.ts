// Fetch wrapper that sends the selected project with every API call.

const STORAGE_KEY = 'instaflow.projectId';

export interface ProjectSummary {
  id: number;
  name: string;
  ig_connected: boolean;
  ig_handle: string;
}

export type WidgetTheme = 'light' | 'dark' | 'auto';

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
    theme?: WidgetTheme;
    identify_mode?: 'anonymous' | 'form' | 'login';
  };
  ticket_settings: TicketSettings;
}

export interface TicketSettings {
  hours_enabled: boolean;
  days: number[];
  start: string;
  end: string;
  tz_offset_minutes: number;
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

export function api(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (currentProjectId !== null) headers.set('X-Project-Id', String(currentProjectId));
  return fetch(path, { ...init, headers });
}

export function jsonBody(data: unknown): RequestInit {
  return { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) };
}
