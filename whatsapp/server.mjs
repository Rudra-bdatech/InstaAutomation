// HelpAssist WhatsApp service.
//
// Each project can link one WhatsApp number, the same way WhatsApp Web does: a hidden Chrome
// opens WhatsApp Web (whatsapp-web.js), shows a QR code, and the owner scans it with their phone.
// After that, every personal chat message is sent to the HelpAssist API, and the API asks this
// service to send replies. Only the API talks to this service (shared secret, private network).
//
// Based on the whatsapp-share package by the Success4Coaches team.

import { createServer } from 'node:http';
import { existsSync, readdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  digits,
  isPersonalChat,
  mediaPlaceholder,
  projectIdFrom,
  sameSecret,
  typingDelayMs,
  retryDelayMs,
  startProblem,
} from './lib.mjs';

const require = createRequire(import.meta.url);
const { Client, LocalAuth } = require('whatsapp-web.js');
const QRCode = require('qrcode');

// Its own name: a shared PORT (e.g. the api's PORT=8000 in Coolify) must not move it.
const PORT = Number(process.env.WHATSAPP_PORT || 4100);
const SECRET = process.env.WHATSAPP_SERVICE_SECRET || '';
const API_URL = (process.env.API_URL || 'http://api:8000').replace(/\/+$/, '');
const DATA_DIR = process.env.DATA_DIR || '/data';
const CHROME_PATH = process.env.CHROME_PATH || '/usr/bin/chromium';
const WA_VERSION = process.env.WHATSAPP_WEB_VERSION?.trim() || '2.3000.1055285117-alpha';
const INIT_TIMEOUT_MS = 90_000;
const MIN_SEND_GAP_MS = 1500; // never two messages back to back

if (!SECRET) {
  console.error('WHATSAPP_SERVICE_SECRET is not set: refusing to start.');
  process.exit(1);
}

/** @type {Map<string, any>} project id -> session */
const sessions = new Map();
let chromeQueue = Promise.resolve();

const log = (...args) => console.log(new Date().toISOString(), ...args);

// --- Talking to the HelpAssist API -------------------------------------------------------------

async function notify(event, attempt = 0) {
  try {
    const res = await fetch(`${API_URL}/api/internal/whatsapp/event`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-whatsapp-secret': SECRET },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status >= 500 && attempt < 4) throw new Error(`api ${res.status}`);
    if (!res.ok) log('api refused event', event.type, res.status);
  } catch (err) {
    if (attempt >= 4) {
      log('could not reach api, event dropped', event.type, String(err));
      return;
    }
    await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
    await notify(event, attempt + 1);
  }
}

function view(s) {
  return {
    project_id: Number(s.pid),
    status: s.status, // off | starting | qr | code | connecting | linked | error
    qr: s.status === 'qr' ? s.qr : null,
    pairing_code: s.status === 'code' ? s.pairingCode : null,
    self_number: s.selfNumber || null,
    self_name: s.selfName || null,
    error: s.error || null,
  };
}

function setStatus(s, status, extra = {}) {
  Object.assign(s, { status }, extra);
  if (status !== 'qr') s.qr = null;
  if (status !== 'code') s.pairingCode = null;
  void notify({ type: 'status', ...view(s) });
}

// --- Sessions --------------------------------------------------------------------------------------

function session(pid) {
  let s = sessions.get(pid);
  if (!s) {
    s = {
      pid,
      status: 'off',
      qr: null,
      pairingCode: null,
      selfNumber: '',
      selfName: '',
      error: null,
      client: null,
      lastSendAt: 0,
      sentIds: new Set(), // our own sends, so they aren't reported back as "sent from the phone"
      sending: new Map(), // "chat\ntext" -> count: sends in flight (WhatsApp echoes them first)
      expectNumber: '', // the number typed in the Connect dialog: a scan by another phone is refused
      photoAt: new Map(), // chat -> when its profile photo was last looked up
      saved: false, // has a saved login: a failed start is tried again without anyone asking
      retries: 0,
      retryTimer: null,
      importContacts: false, // on first link, report existing chats so the bot leaves them alone
    };
    sessions.set(pid, s);
  }
  return s;
}

/** Start again a bit later, longer each time. Connecting or disconnecting by hand cancels it. */
function retryLater(s, error) {
  const wait = retryDelayMs(s.retries);
  s.retries += 1;
  setStatus(s, 'connecting', { error });
  log('trying project', s.pid, 'again in', wait / 1000, 's');
  clearTimeout(s.retryTimer);
  s.retryTimer = setTimeout(() => void startSession(s.pid), wait);
}

async function stopClient(s) {
  const client = s.client;
  s.client = null;
  if (!client) return;
  try {
    await client.destroy();
  } catch {
    // the browser may already be closed
  }
}

/** Every personal chat already on the phone, as phone numbers (for "Import existing contacts"). */
async function reportContacts(s) {
  const chats = await s.client.getChats();
  const jids = chats.map((c) => String(c.id?._serialized || '')).filter(isPersonalChat).slice(0, 5000);
  const numbers = new Set();
  const lids = jids.filter((j) => j.endsWith('@lid'));
  for (const j of jids) if (j.endsWith('@c.us')) numbers.add(digits(j.split('@')[0]));
  for (let i = 0; i < lids.length; i += 100) {
    try {
      const found = await s.client.getContactLidAndPhone(lids.slice(i, i + 100));
      for (const f of found) {
        const pn = digits(String(f?.pn || '').split('@')[0]);
        if (pn) numbers.add(pn);
      }
    } catch {
      // some hidden numbers can't be looked up: those chats just aren't marked
    }
  }
  numbers.delete('');
  numbers.delete(s.selfNumber);
  log('contacts found for project', s.pid, numbers.size);
  await notify({ type: 'contacts', project_id: Number(s.pid), numbers: [...numbers].slice(0, 5000) });
}

/** The real phone number behind a hidden-number ("@lid") chat, or '' if WhatsApp won't say. */
async function phoneForLid(s, chatJid) {
  if (!chatJid.endsWith('@lid')) return '';
  try {
    const [found] = await s.client.getContactLidAndPhone([chatJid]);
    return digits(String(found?.pn || '').split('@')[0]);
  } catch {
    return '';
  }
}

async function contactOf(s, msg, chatJid, fromMe) {
  const pn = await phoneForLid(s, chatJid);
  const who = await contactInfo(s, msg, chatJid, fromMe);
  return pn ? { ...who, number: pn } : who;
}

async function contactInfo(s, msg, chatJid, fromMe) {
  try {
    // Our own message: the other person is the chat, not the sender.
    const contact = fromMe ? await s.client.getContactById(chatJid) : await msg.getContact();
    return {
      number: digits(contact?.number) || digits(chatJid.split('@')[0]),
      name: String(contact?.pushname || contact?.name || msg._data?.notifyName || '').trim(),
    };
  } catch {
    return { number: digits(chatJid.split('@')[0]), name: String(msg._data?.notifyName || '').trim() };
  }
}

const PHOTO_EVERY_MS = 24 * 60 * 60 * 1000;
const PHOTO_GAP_MS = 2_000;

/** Look up a contact's profile photo (at most once a day) and pass its link to the API. */
async function sendPhoto(s, chatJid, number) {
  if (!s.client || !isPersonalChat(chatJid)) return;
  if (Date.now() - (s.photoAt.get(chatJid) || 0) < PHOTO_EVERY_MS) return;
  s.photoAt.set(chatJid, Date.now());
  if (s.photoAt.size > 5000) s.photoAt.delete(s.photoAt.keys().next().value);
  let url;
  try {
    url = await s.client.getProfilePicUrl(chatJid);
  } catch (err) {
    s.photoAt.delete(chatJid); // a hiccup, not "no photo": try again on their next message
    log('photo lookup failed project', s.pid, String(err?.message || err).slice(0, 120));
    return;
  }
  if (!url) return; // no photo, or hidden by their privacy settings
  await notify({
    type: 'photo',
    project_id: Number(s.pid),
    chat: chatJid.slice(0, 128),
    number: digits(number).slice(0, 20),
    url: String(url),
  });
}

/** Photos for chats that don't have one yet, one by one so WhatsApp isn't flooded. */
async function sendPhotos(s, chats) {
  const client = s.client;
  for (const c of chats) {
    if (s.client !== client || s.status !== 'linked') return;
    await sendPhoto(s, String(c?.chat || ''), String(c?.number || ''));
    await new Promise((r) => setTimeout(r, PHOTO_GAP_MS));
  }
}

async function relay(s, msg, fromMe) {
  const chatJid = String(fromMe ? msg.to : msg.from);
  const kind = chatJid.split('@')[1] || '?';
  const skip = (why) => log('skipped message project', s.pid, `(${why}, ${kind}, ${msg.type})`);
  if (!isPersonalChat(chatJid)) return skip('not a personal chat');
  if (fromMe && s.sentIds.has(msg.id?._serialized)) return; // a reply we sent ourselves
  const text = String(msg.body ?? '').trim();
  // WhatsApp announces our own send before sendMessage() returns its id: match it by text.
  if (fromMe && s.sending.get(`${chatJid}\n${text}`)) return;
  const body = text || (msg.hasMedia || msg.type !== 'chat' ? mediaPlaceholder(msg.type) : '');
  if (!body) return skip('empty');
  const { number, name } = await contactOf(s, msg, chatJid, fromMe);
  if (!fromMe && number && number === s.selfNumber) return skip('from this number');
  log('message project', s.pid, fromMe ? '(sent from phone)' : '(received)', kind, msg.type);
  await notify({
    type: 'message',
    project_id: Number(s.pid),
    id: msg.id?._serialized ? String(msg.id._serialized).slice(0, 250) : null,
    chat: chatJid.slice(0, 128),
    number: number.slice(0, 20),
    name: fromMe ? '' : name.slice(0, 200),
    text: body.slice(0, 4000),
    from_me: fromMe,
    at_ms: Number(msg.timestamp) ? Number(msg.timestamp) * 1000 : Date.now(),
  });
  // After the message, so a slow photo never holds it up.
  if (!fromMe) await sendPhoto(s, chatJid, number);
}

async function startSession(pid, { phone = '', mode = 'qr', importContacts } = {}) {
  const s = session(pid);
  if (s.client) return view(s);
  clearTimeout(s.retryTimer);
  if (digits(phone)) s.expectNumber = digits(phone);
  if (importContacts !== undefined) s.importContacts = Boolean(importContacts);
  if (!existsSync(CHROME_PATH)) {
    setStatus(s, 'error', { error: 'Chrome is missing on the WhatsApp server.' });
    return view(s);
  }
  // While trying again by itself it stays "connecting", with the reason, instead of flickering.
  if (!(s.status === 'connecting' && s.error)) {
    s.error = null;
    setStatus(s, 'starting');
  }
  // Chrome's "profile in use" locks survive a container restart and block the next launch.
  // Only this service opens these folders, and never twice at once, so they are stale.
  const profile = path.join(DATA_DIR, `session-p${pid}`);
  await Promise.all(
    ['SingletonLock', 'SingletonCookie', 'SingletonSocket'].map((f) =>
      rm(path.join(profile, f), { force: true }).catch(() => {}),
    ),
  );

  const options = {
    authStrategy: new LocalAuth({ clientId: `p${pid}`, dataPath: DATA_DIR }),
    authTimeoutMs: 60_000,
    webVersionCache: {
      type: 'remote',
      remotePath: `https://raw.githubusercontent.com/wppconnect-team/wa-version/main/html/${WA_VERSION}.html`,
      strict: true,
    },
    puppeteer: {
      headless: true,
      executablePath: CHROME_PATH,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    },
  };
  const wantsCode = mode === 'code' && digits(phone).length >= 8;
  if (wantsCode) options.pairWithPhoneNumber = { phoneNumber: digits(phone), showNotification: true };
  const client = new Client(options);
  s.client = client;
  const mine = () => s.client === client;

  client.on('qr', async (qr) => {
    if (!mine() || wantsCode) return;
    s.saved = false; // asked to link: there is no login (any more)
    s.error = null;
    const dataUrl = await QRCode.toDataURL(String(qr), { width: 320, margin: 1 });
    if (mine()) setStatus(s, 'qr', { qr: dataUrl });
  });
  client.on('code', (code) => {
    if (!mine()) return;
    s.saved = false;
    setStatus(s, 'code', { pairingCode: String(code), error: null });
  });
  client.on('authenticated', () => {
    if (!mine()) return;
    log('authenticated project', pid);
    setStatus(s, 'connecting', { error: null });
  });
  // If Chrome itself dies (crash, out of memory), reconnect with the saved login.
  let watching = false;
  const watchBrowser = () => {
    if (watching || !client.pupBrowser) return;
    watching = true;
    client.pupBrowser.once('disconnected', async () => {
      if (!mine()) return;
      log('chrome closed for project', pid);
      s.client = null;
      retryLater(s, 'Connection lost. Reconnecting…');
    });
  };
  for (const ev of ['qr', 'code', 'authenticated', 'ready']) client.on(ev, watchBrowser);
  client.on('ready', async () => {
    if (!mine()) return;
    const self = digits(client.info?.wid?.user);
    if (s.expectNumber && self && self !== s.expectNumber) {
      // Scanned with a different phone than the number typed in: don't link the wrong one.
      log('wrong phone for project', pid);
      const expected = s.expectNumber;
      await logout(pid);
      setStatus(s, 'error', {
        error: `That QR code was scanned by +${self}, not +${expected}. Scan it with the phone for +${expected}, or change the number.`,
      });
      return;
    }
    s.expectNumber = '';
    s.saved = true;
    s.retries = 0;
    setStatus(s, 'linked', {
      selfNumber: self,
      selfName: String(client.info?.pushname || '').trim(),
      error: null,
    });
    log('linked project', pid);
    if (s.importContacts) {
      s.importContacts = false;
      void reportContacts(s).catch((e) => log('contact import failed', String(e?.message || e)));
    }
  });
  client.on('auth_failure', async () => {
    if (!mine()) return;
    s.saved = false; // refused is not a network problem: never keep knocking
    await stopClient(s);
    setStatus(s, 'error', { error: 'WhatsApp refused the login. Connect again.' });
  });
  client.on('disconnected', async (reason) => {
    if (!mine()) return;
    log('disconnected project', pid, reason);
    await stopClient(s);
    if (String(reason).toUpperCase().includes('LOGOUT')) {
      // Removed from the phone's Linked devices: forget the login.
      s.saved = false;
      await rm(path.join(DATA_DIR, `session-p${pid}`), { recursive: true, force: true });
      setStatus(s, 'off', { selfNumber: '', selfName: '', error: 'Unlinked from the phone.' });
      return;
    }
    retryLater(s, 'Connection lost. Reconnecting…');
  });
  client.on('message', (msg) => {
    if (mine()) void relay(s, msg, false).catch((e) => log('relay failed', String(e)));
  });
  client.on('message_create', (msg) => {
    if (mine() && msg.fromMe) void relay(s, msg, true).catch((e) => log('relay failed', String(e)));
  });
  // Ticks on our own messages: 2 = reached their phone (grey double tick), 3 = read and
  // 4 = voice note played (blue). Wait a moment so the API has saved the reply it matches.
  client.on('message_ack', (msg, ack) => {
    if (!mine() || !msg.fromMe || !(ack >= 2)) return;
    const chatJid = String(msg.to || '');
    const id = msg.id?._serialized ? String(msg.id._serialized).slice(0, 250) : '';
    if (!id || !isPersonalChat(chatJid)) return;
    setTimeout(() => void notify({ type: 'ack', project_id: Number(s.pid), id, ack: Math.min(4, ack) }), 1500);
  });

  const fail = async (err) => {
    if (!mine()) return;
    log('start failed project', pid, String(err?.message || err));
    await stopClient(s);
    if (s.client || s.status === 'off') return; // connected or disconnected by hand meanwhile
    if (s.saved) retryLater(s, `${startProblem(err)} Trying again by itself…`);
    else setStatus(s, 'error', { error: `${startProblem(err)} Try again in a minute.` });
  };
  // One Chrome launch at a time keeps a small server from running out of memory. The next
  // launch waits until this one shows a QR / code or links, not until someone scans.
  chromeQueue = chromeQueue.then(async () => {
    if (!mine()) return;
    // initialize() can stay pending while the QR waits for a scan: never time that out.
    // Only a launch that shows nothing at all within INIT_TIMEOUT_MS counts as failed.
    const shown = new Promise((resolve) => {
      for (const ev of ['qr', 'code', 'authenticated', 'ready', 'auth_failure']) client.once(ev, resolve);
    });
    const init = client.initialize().catch(fail);
    let timer;
    const timedOut = new Promise((resolve) => {
      timer = setTimeout(() => resolve('timeout'), INIT_TIMEOUT_MS);
    });
    const first = await Promise.race([shown, init, timedOut]);
    clearTimeout(timer);
    if (first === 'timeout' && mine()) await fail(new Error('timed out'));
  });
  return view(s);
}

async function logout(pid) {
  const s = session(pid);
  clearTimeout(s.retryTimer);
  s.saved = false;
  s.retries = 0;
  try {
    if (s.client) await s.client.logout();
  } catch {
    // already disconnected
  }
  await stopClient(s);
  await rm(path.join(DATA_DIR, `session-p${pid}`), { recursive: true, force: true });
  setStatus(s, 'off', { selfNumber: '', selfName: '', error: null });
  return view(s);
}

async function send(pid, chat, text) {
  const s = sessions.get(pid);
  if (!s?.client || s.status !== 'linked') return { ok: false, reason: 'WhatsApp is not connected.' };
  const body = String(text ?? '').trim();
  if (!body) return { ok: false, reason: 'Message is empty.' };
  if (!isPersonalChat(chat)) return { ok: false, reason: 'Only personal chats can be answered.' };
  const key = `${chat}\n${body}`;
  const wait = s.lastSendAt + MIN_SEND_GAP_MS - Date.now();
  s.lastSendAt = Math.max(Date.now(), s.lastSendAt + MIN_SEND_GAP_MS);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  try {
    const waChat = await s.client.getChatById(chat);
    await waChat.sendStateTyping();
    await new Promise((r) => setTimeout(r, typingDelayMs(body)));
    s.sending.set(key, (s.sending.get(key) || 0) + 1);
    const sent = await waChat.sendMessage(body);
    const id = sent?.id?._serialized || null;
    if (id) {
      s.sentIds.add(id);
      if (s.sentIds.size > 500) s.sentIds.delete(s.sentIds.values().next().value);
    }
    return { ok: true, id };
  } catch (err) {
    return { ok: false, reason: String(err.message || err).slice(0, 200) };
  } finally {
    // Keep the marker a little longer: the echo can arrive just after the send returns.
    setTimeout(() => {
      const n = (s.sending.get(key) || 1) - 1;
      if (n > 0) s.sending.set(key, n);
      else s.sending.delete(key);
    }, 10_000);
  }
}

/** After a restart, reopen every number that was linked before. */
function restoreSessions() {
  if (!existsSync(DATA_DIR)) return;
  for (const name of readdirSync(DATA_DIR)) {
    const pid = projectIdFrom(name.match(/^session-p(\d+)$/)?.[1]);
    if (!pid) continue;
    session(pid).saved = true; // until WhatsApp asks for a QR code, assume it has a login
    void startSession(pid);
  }
}

// --- HTTP ------------------------------------------------------------------------------------------

function reply(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error('too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return {};
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  try {
    if (req.method === 'GET' && url.pathname === '/health') return reply(res, 200, { ok: true });
    if (!sameSecret(req.headers['x-whatsapp-secret'], SECRET)) return reply(res, 401, { ok: false });

    const m = url.pathname.match(/^\/sessions\/([^/]+)(?:\/(start|logout|send|photos))?$/);
    const pid = m ? projectIdFrom(m[1]) : null;
    if (!pid) return reply(res, 404, { ok: false, reason: 'Not found.' });
    const action = m[2] || '';

    if (req.method === 'GET' && !action) return reply(res, 200, view(session(pid)));
    if (req.method === 'POST' && action === 'start') {
      const body = await readJson(req);
      const s = session(pid);
      // "Get a new QR code": start over if the last attempt failed or timed out.
      if (s.client && (s.status === 'error' || body.restart)) await stopClient(s);
      if (!s.client) s.error = null; // a person is waiting: show this start from the beginning
      return reply(
        res,
        200,
        await startSession(pid, {
          phone: String(body.phone || ''),
          mode: body.mode === 'code' ? 'code' : 'qr',
          importContacts: Boolean(body.import_contacts),
        }),
      );
    }
    if (req.method === 'POST' && action === 'logout') return reply(res, 200, await logout(pid));
    if (req.method === 'POST' && action === 'send') {
      const body = await readJson(req);
      return reply(res, 200, await send(pid, String(body.chat || ''), body.text));
    }
    if (req.method === 'POST' && action === 'photos') {
      const body = await readJson(req);
      const s = sessions.get(pid);
      if (!s?.client || s.status !== 'linked') return reply(res, 200, { ok: false });
      const chats = Array.isArray(body.chats) ? body.chats.slice(0, 50) : [];
      void sendPhotos(s, chats).catch((e) => log('photos failed', String(e?.message || e)));
      return reply(res, 200, { ok: true });
    }
    return reply(res, 404, { ok: false, reason: 'Not found.' });
  } catch (err) {
    return reply(res, 500, { ok: false, reason: String(err.message || err).slice(0, 200) });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  log(`whatsapp service on :${PORT}`);
  restoreSessions();
});

// A stray error inside the WhatsApp engine (e.g. the page reloading while a step runs) must
// not take every linked number down with it.
process.on('unhandledRejection', (err) => log('ignored error', String(err?.message || err).slice(0, 200)));
process.on('uncaughtException', (err) => log('ignored exception', String(err?.message || err).slice(0, 200)));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    await Promise.all([...sessions.values()].map(stopClient));
    process.exit(0);
  });
}
