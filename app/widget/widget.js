/* InstaFlow website chat widget.
 *
 * Basic embed (anyone can chat):
 *   <script src="https://YOUR-INSTAFLOW/widget.js" data-key="WIDGET_KEY" async></script>
 *
 * Logged-in users (their name/email appear in the InstaFlow inbox, marked Verified):
 *   <script src="..." data-key="WIDGET_KEY"
 *           data-user-name="Asha Rao" data-user-email="asha@example.com"
 *           data-user-hash="HMAC_SHA256(widget secret, lower-cased email), made on your server"
 *           async></script>
 *
 * Single-page apps can also call, after login / logout:
 *   InstaFlowChat.identify({ name, email, hash });   InstaFlowChat.reset();
 */
(function () {
  'use strict';
  var script = document.currentScript;
  if (!script || window.__instaflowWidget) return;
  window.__instaflowWidget = true;

  var key = script.getAttribute('data-key');
  if (!key) {
    console.warn('[InstaFlow widget] missing data-key attribute');
    return;
  }
  var base = new URL(script.src).origin;
  var wsBase = base.replace(/^http/, 'ws');
  var storageKey = 'instaflow_widget_' + key;

  function readToken() {
    try { return window.localStorage.getItem(storageKey); } catch (e) { return null; }
  }
  function saveToken(t) {
    try {
      if (t) window.localStorage.setItem(storageKey, t);
      else window.localStorage.removeItem(storageKey);
    } catch (e) { /* storage blocked */ }
  }

  function userFromAttributes() {
    var email = script.getAttribute('data-user-email');
    if (!email) return null;
    return {
      name: script.getAttribute('data-user-name') || null,
      email: email,
      hash: script.getAttribute('data-user-hash') || null,
    };
  }

  var state = {
    token: readToken(),
    user: userFromAttributes(),
    started: false,
    socket: null,
    retry: 0,
    typingTimer: null,
  };
  // Calls made before the widget finished loading are replayed once it has.
  var api = { _queue: [] };
  ['identify', 'reset', 'open', 'close'].forEach(function (name) {
    api[name] = function () { api._queue.push([name, arguments]); };
  });
  window.InstaFlowChat = api;

  fetch(base + '/api/widget/' + encodeURIComponent(key) + '/config')
    .then(function (r) {
      if (!r.ok) throw new Error('config ' + r.status);
      return r.json();
    })
    .then(function (config) {
      // The dashboard's live preview passes unsaved values to try before saving.
      ['title', 'color', 'greeting', 'theme'].forEach(function (name) {
        var value = script.getAttribute('data-' + name);
        if (value) config[name] = value;
      });
      render(config);
    })
    .catch(function (err) {
      console.warn('[InstaFlow widget] not shown:', err.message,
        '- is this website listed in the project\'s Widget settings?');
    });

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function render(config) {
    var host = el('div');
    host.style.cssText = 'position:fixed;z-index:2147483000;bottom:0;right:0;';
    // Smooth-scroll libraries (Lenis, Locomotive) hijack wheel/touch events page-wide.
    host.setAttribute('data-lenis-prevent', '');
    host.setAttribute('data-scroll-lock-scrollable', '');
    host.setAttribute('data-theme', ['light', 'dark', 'auto'].indexOf(config.theme) >= 0 ? config.theme : 'light');
    document.body.appendChild(host);
    var root = host.attachShadow({ mode: 'open' });
    var color = /^#[0-9a-fA-F]{3,8}$/.test(config.color) ? config.color : '#111827';

    var style = el('style');
    style.textContent = [
      ':host{all:initial;--bg:#fff;--log:#f9fafb;--them:#fff;--them-border:#e5e7eb;--text:#111827;--sub:#374151;--muted:#6b7280;--line:#e5e7eb;--field:#fff;--field-border:#d1d5db;--shadow:rgba(0,0,0,.28)}',
      ':host([data-theme=dark]){--bg:#18181b;--log:#0f0f11;--them:#27272a;--them-border:#3f3f46;--text:#f4f4f5;--sub:#d4d4d8;--muted:#a1a1aa;--line:#27272a;--field:#27272a;--field-border:#3f3f46;--shadow:rgba(0,0,0,.6)}',
      '@media (prefers-color-scheme:dark){:host([data-theme=auto]){--bg:#18181b;--log:#0f0f11;--them:#27272a;--them-border:#3f3f46;--text:#f4f4f5;--sub:#d4d4d8;--muted:#a1a1aa;--line:#27272a;--field:#27272a;--field-border:#3f3f46;--shadow:rgba(0,0,0,.6)}}',
      '*{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}',
      '.bubble{position:fixed;right:20px;bottom:20px;width:56px;height:56px;border-radius:50%;border:0;cursor:pointer;',
      'background:' + color + ';color:#fff;box-shadow:0 6px 24px rgba(0,0,0,.25);display:flex;align-items:center;justify-content:center}',
      '.bubble:focus-visible,.send:focus-visible,.close:focus-visible{outline:3px solid #93c5fd;outline-offset:2px}',
      '.panel{position:fixed;right:20px;bottom:88px;width:360px;max-width:calc(100vw - 32px);height:520px;max-height:calc(100vh - 120px);',
      'background:var(--bg);border-radius:16px;box-shadow:0 12px 48px var(--shadow);display:none;flex-direction:column;overflow:hidden;color:var(--text)}',
      '.panel.open{display:flex}',
      '.head{background:' + color + ';color:#fff;padding:14px 16px;display:flex;align-items:center;justify-content:space-between;gap:8px}',
      '.title{font-weight:600;font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.close{background:transparent;border:0;color:#fff;font-size:22px;line-height:1;cursor:pointer;padding:2px 6px;border-radius:6px}',
      '.log{flex:1;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:14px;display:flex;flex-direction:column;gap:8px;background:var(--log)}',
      '.msg{max-width:80%;padding:9px 12px;border-radius:14px;font-size:14px;line-height:1.4;white-space:pre-wrap;word-wrap:break-word}',
      '.msg.them{align-self:flex-start;background:var(--them);border:1px solid var(--them-border);color:var(--text)}',
      '.msg.me{align-self:flex-end;background:' + color + ';color:#fff}',
      '.note{align-self:center;font-size:12px;color:var(--muted);text-align:center}',
      '.typing{align-self:flex-start;font-size:12px;color:var(--muted);padding:2px 4px}',
      '.form{display:flex;gap:8px;padding:10px;border-top:1px solid var(--line);background:var(--bg)}',
      '.contact{display:none;flex-direction:column;gap:8px;padding:12px;border-top:1px solid var(--line);background:var(--bg)}',
      '.contact.show{display:flex}.form.hide{display:none}',
      '.contact p{margin:0;font-size:13px;color:var(--sub)}',
      '.field{border:1px solid var(--field-border);border-radius:10px;padding:10px 12px;font-size:14px;color:var(--text);background:var(--field);width:100%}',
      '.field:focus,.input:focus{outline:none;border-color:' + color + '}',
      '.input{flex:1;border:1px solid var(--field-border);border-radius:10px;padding:10px 12px;font-size:14px;resize:none;max-height:96px;color:var(--text);background:var(--field)}',
      '.input::placeholder,.field::placeholder{color:var(--muted)}',
      // Dark brand colours would vanish on the dark panel; a faint outline keeps them distinct.
      ':host([data-theme=dark]) .msg.me,:host([data-theme=dark]) .head,:host([data-theme=dark]) .bubble{box-shadow:0 0 0 1px rgba(255,255,255,.14)}',
      '@media (prefers-color-scheme:dark){:host([data-theme=auto]) .msg.me,:host([data-theme=auto]) .head,:host([data-theme=auto]) .bubble{box-shadow:0 0 0 1px rgba(255,255,255,.14)}}',
      '.send{border:0;border-radius:10px;padding:10px 14px;background:' + color + ';color:#fff;font-weight:600;cursor:pointer;font-size:14px}',
      '.send:disabled{opacity:.5;cursor:default}',
      '@media (max-width:480px){.panel{right:8px;left:8px;width:auto;max-width:none;bottom:84px;height:calc(100vh - 100px)}}',
    ].join('');
    root.appendChild(style);

    var bubble = el('button', 'bubble');
    bubble.setAttribute('aria-label', 'Open chat');
    bubble.innerHTML =
      '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';

    var panel = el('div', 'panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', config.title);
    var head = el('div', 'head');
    head.appendChild(el('div', 'title', config.title));
    var close = el('button', 'close', '×');
    close.setAttribute('aria-label', 'Close chat');
    head.appendChild(close);
    var log = el('div', 'log');
    log.setAttribute('aria-live', 'polite');

    var contact = el('form', 'contact');
    contact.appendChild(el('p', null, 'Please share your name and email so we can follow up.'));
    var nameField = el('input', 'field');
    nameField.placeholder = 'Your name';
    nameField.required = true;
    nameField.maxLength = 128;
    nameField.autocomplete = 'name';
    nameField.setAttribute('aria-label', 'Your name');
    var emailField = el('input', 'field');
    emailField.type = 'email';
    emailField.placeholder = 'Your email';
    emailField.required = true;
    emailField.maxLength = 256;
    emailField.autocomplete = 'email';
    emailField.setAttribute('aria-label', 'Your email');
    var startBtn = el('button', 'send', 'Start chat');
    startBtn.type = 'submit';
    contact.appendChild(nameField);
    contact.appendChild(emailField);
    contact.appendChild(startBtn);

    var form = el('form', 'form');
    var input = el('textarea', 'input');
    input.rows = 1;
    input.maxLength = 1000;
    input.placeholder = 'Type a message…';
    input.setAttribute('aria-label', 'Message');
    var send = el('button', 'send', 'Send');
    send.type = 'submit';
    form.appendChild(input);
    form.appendChild(send);

    panel.appendChild(head);
    panel.appendChild(log);
    panel.appendChild(contact);
    panel.appendChild(form);
    root.appendChild(panel);
    root.appendChild(bubble);

    var typing = null;

    // Keep scroll gestures inside the chat from reaching page-level scroll hijackers.
    ['wheel', 'touchmove'].forEach(function (type) {
      panel.addEventListener(type, function (e) { e.stopPropagation(); }, { passive: true });
    });

    function scroll() { log.scrollTop = log.scrollHeight; }
    function add(role, text) {
      hideTyping();
      log.appendChild(el('div', 'msg ' + (role === 'lead' ? 'me' : 'them'), text));
      scroll();
    }
    function note(text) { log.appendChild(el('div', 'note', text)); scroll(); }
    function showTyping() {
      hideTyping();
      typing = el('div', 'typing', 'Typing…');
      log.appendChild(typing);
      scroll();
      state.typingTimer = setTimeout(hideTyping, 25000);
    }
    function hideTyping() {
      if (typing) { typing.remove(); typing = null; }
      clearTimeout(state.typingTimer);
    }
    function showContactForm(show) {
      contact.classList.toggle('show', show);
      form.classList.toggle('hide', show);
    }

    function disconnect() {
      if (state.socket) {
        state.socket.onclose = null;
        state.socket.close();
        state.socket = null;
      }
    }

    function connect() {
      if (!state.token) return;
      var socket = new WebSocket(wsBase + '/ws/widget?token=' + encodeURIComponent(state.token));
      state.socket = socket;
      socket.onopen = function () { state.retry = 0; };
      socket.onmessage = function (e) {
        try {
          var m = JSON.parse(e.data);
          if (m && m.text) add(m.role, m.text);
        } catch (err) { /* ignore malformed frames */ }
      };
      socket.onclose = function (e) {
        if (e.code === 4401 || e.code === 4403) return;
        state.retry = Math.min(state.retry + 1, 6);
        setTimeout(function () { if (state.socket === socket) connect(); }, 1000 * Math.pow(2, state.retry));
      };
    }

    function postSession(extra) {
      var body = { token: state.token, user: state.user };
      for (var k in extra) body[k] = extra[k];
      return fetch(base + '/api/widget/' + encodeURIComponent(key) + '/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }).then(function (r) {
        return r.json().then(function (data) {
          if (!r.ok) throw new Error(data.detail || String(r.status));
          return data;
        });
      });
    }

    function applySession(data) {
      var changed = data.token !== state.token;
      state.token = data.token;
      saveToken(data.token);
      log.textContent = '';
      add('bot', config.greeting);
      data.messages.forEach(function (m) { add(m.role, m.text); });
      showContactForm(Boolean(data.needs_contact));
      if (changed || !state.socket) { disconnect(); connect(); }
    }

    function start() {
      if (state.started) return;
      state.started = true;
      postSession({})
        .then(applySession)
        .catch(function () {
          state.started = false;
          note('Chat is unavailable right now. Please try again later.');
        });
    }

    function toggle(open) {
      panel.classList.toggle('open', open);
      bubble.setAttribute('aria-label', open ? 'Close chat' : 'Open chat');
      if (open) {
        start();
        setTimeout(function () {
          (contact.classList.contains('show') ? nameField : input).focus();
        }, 50);
      } else bubble.focus();
    }

    bubble.addEventListener('click', function () { toggle(!panel.classList.contains('open')); });
    close.addEventListener('click', function () { toggle(false); });
    panel.addEventListener('keydown', function (e) { if (e.key === 'Escape') toggle(false); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
    });

    contact.addEventListener('submit', function (e) {
      e.preventDefault();
      startBtn.disabled = true;
      postSession({ contact: { name: nameField.value, email: emailField.value } })
        .then(function (data) { applySession(data); input.focus(); })
        .catch(function (err) { note(err.message || 'Please check your details and try again.'); })
        .finally(function () { startBtn.disabled = false; });
    });

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var text = input.value.trim();
      if (!text || !state.token) return;
      input.value = '';
      send.disabled = true;
      add('lead', text);
      fetch(base + '/api/widget/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: state.token, text: text, page: window.location.href }),
      })
        .then(function (r) {
          if (r.status === 429) note('You’re sending messages too fast. Please wait a moment.');
          else if (!r.ok) note('Message not sent. Please try again.');
          else showTyping();
        })
        .catch(function () { note('Message not sent. Check your connection.'); })
        .finally(function () { send.disabled = false; input.focus(); });
    });

    var queued = api._queue;
    api = {
      identify: function (user) {
        state.user = user && user.email ? { name: user.name || null, email: user.email, hash: user.hash || null } : null;
        if (state.started) postSession({}).then(applySession).catch(function () {});
      },
      reset: function () {
        // Call on logout so the next person on this browser starts a fresh chat.
        state.user = null;
        state.token = null;
        saveToken(null);
        disconnect();
        state.started = false;
        log.textContent = '';
        if (panel.classList.contains('open')) start();
      },
      open: function () { toggle(true); },
      close: function () { toggle(false); },
    };
    window.InstaFlowChat = api;
    queued.forEach(function (call) { api[call[0]].apply(null, call[1]); });
    if (script.getAttribute('data-open') === '1') {
      // Open without moving keyboard focus (the preview reloads while someone types settings).
      panel.classList.add('open');
      bubble.setAttribute('aria-label', 'Close chat');
      start();
    }
  }
})();
