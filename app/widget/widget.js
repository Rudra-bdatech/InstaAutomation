/* InstaFlow website chat widget.
 * Embed: <script src="https://YOUR-INSTAFLOW/widget.js" data-key="WIDGET_KEY" async></script>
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
    try { window.localStorage.setItem(storageKey, t); } catch (e) { /* storage blocked */ }
  }

  var state = { token: readToken(), started: false, socket: null, retry: 0, typingTimer: null };

  fetch(base + '/api/widget/' + encodeURIComponent(key) + '/config')
    .then(function (r) {
      if (!r.ok) throw new Error('config ' + r.status);
      return r.json();
    })
    .then(render)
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
    document.body.appendChild(host);
    var root = host.attachShadow({ mode: 'open' });
    var color = /^#[0-9a-fA-F]{3,8}$/.test(config.color) ? config.color : '#111827';

    var style = el('style');
    style.textContent = [
      ':host{all:initial}',
      '*{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}',
      '.bubble{position:fixed;right:20px;bottom:20px;width:56px;height:56px;border-radius:50%;border:0;cursor:pointer;',
      'background:' + color + ';color:#fff;box-shadow:0 6px 24px rgba(0,0,0,.25);display:flex;align-items:center;justify-content:center}',
      '.bubble:focus-visible,.send:focus-visible,.close:focus-visible{outline:3px solid #93c5fd;outline-offset:2px}',
      '.panel{position:fixed;right:20px;bottom:88px;width:360px;max-width:calc(100vw - 32px);height:520px;max-height:calc(100vh - 120px);',
      'background:#fff;border-radius:16px;box-shadow:0 12px 48px rgba(0,0,0,.28);display:none;flex-direction:column;overflow:hidden;color:#111827}',
      '.panel.open{display:flex}',
      '.head{background:' + color + ';color:#fff;padding:14px 16px;display:flex;align-items:center;justify-content:space-between;gap:8px}',
      '.title{font-weight:600;font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.close{background:transparent;border:0;color:#fff;font-size:22px;line-height:1;cursor:pointer;padding:2px 6px;border-radius:6px}',
      '.log{flex:1;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:14px;display:flex;flex-direction:column;gap:8px;background:#f9fafb}',
      '.msg{max-width:80%;padding:9px 12px;border-radius:14px;font-size:14px;line-height:1.4;white-space:pre-wrap;word-wrap:break-word}',
      '.msg.them{align-self:flex-start;background:#fff;border:1px solid #e5e7eb}',
      '.msg.me{align-self:flex-end;background:' + color + ';color:#fff}',
      '.note{align-self:center;font-size:12px;color:#6b7280;text-align:center}',
      '.typing{align-self:flex-start;font-size:12px;color:#6b7280;padding:2px 4px}',
      '.form{display:flex;gap:8px;padding:10px;border-top:1px solid #e5e7eb;background:#fff}',
      '.input{flex:1;border:1px solid #d1d5db;border-radius:10px;padding:10px 12px;font-size:14px;resize:none;max-height:96px;color:#111827;background:#fff}',
      '.input:focus{outline:none;border-color:' + color + '}',
      '.send{border:0;border-radius:10px;padding:0 14px;background:' + color + ';color:#fff;font-weight:600;cursor:pointer;font-size:14px}',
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
        setTimeout(connect, 1000 * Math.pow(2, state.retry));
      };
    }

    function start() {
      if (state.started) return;
      state.started = true;
      fetch(base + '/api/widget/' + encodeURIComponent(key) + '/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: state.token }),
      })
        .then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
        .then(function (data) {
          state.token = data.token;
          saveToken(data.token);
          if (!data.messages.length) add('bot', config.greeting);
          data.messages.forEach(function (m) { add(m.role, m.text); });
          connect();
        })
        .catch(function () {
          state.started = false;
          note('Chat is unavailable right now. Please try again later.');
        });
    }

    function toggle(open) {
      panel.classList.toggle('open', open);
      bubble.setAttribute('aria-label', open ? 'Close chat' : 'Open chat');
      if (open) { start(); setTimeout(function () { input.focus(); }, 50); }
      else bubble.focus();
    }

    bubble.addEventListener('click', function () { toggle(!panel.classList.contains('open')); });
    close.addEventListener('click', function () { toggle(false); });
    panel.addEventListener('keydown', function (e) { if (e.key === 'Escape') toggle(false); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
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
        body: JSON.stringify({ token: state.token, text: text }),
      })
        .then(function (r) {
          if (r.status === 429) note('You’re sending messages too fast. Please wait a moment.');
          else if (!r.ok) note('Message not sent. Please try again.');
          else showTyping();
        })
        .catch(function () { note('Message not sent. Check your connection.'); })
        .finally(function () { send.disabled = false; input.focus(); });
    });
  }
})();
