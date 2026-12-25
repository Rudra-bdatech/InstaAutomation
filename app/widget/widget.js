/* HelpAssist website chat widget.
 *
 * Basic embed (anyone can chat):
 *   <script src="https://YOUR-INSTAFLOW/widget.js" data-key="WIDGET_KEY" async></script>
 *
 * Logged-in users (their name/email appear in the HelpAssist inbox, marked Verified):
 *   <script src="..." data-key="WIDGET_KEY"
 *           data-user-name="Asha Rao" data-user-email="asha@example.com"
 *           data-user-hash="HMAC_SHA256(widget secret, lower-cased email), made on your server"
 *           data-user-pic="https://example.com/asha.jpg"   (optional profile picture)
 *           async></script>
 *
 * Single-page apps can also call, after login / logout:
 *   HelpAssistChat.identify({ name, email, hash, pic });   HelpAssistChat.reset();
 *   (window.HelpAssistChat still works for sites set up before the rename.)
 */
(function () {
  'use strict';
  var script = document.currentScript;
  if (!script || window.__instaflowWidget) return;

  var key = script.getAttribute('data-key');
  if (!key) {
    // Don't mark the widget as loaded: a second copy of this script with the key (the same
    // page can include it twice) must still start (QA I-05/I-15: no chat button).
    console.warn('[HelpAssist widget] missing data-key attribute');
    return;
  }
  window.__instaflowWidget = true;
  var base = new URL(script.src).origin;
  var wsBase = base.replace(/^http/, 'ws');
  var storageKey = 'instaflow_widget_' + key;
  var threadsKey = 'instaflow_threads_' + key;

  function readToken() {
    try { return window.localStorage.getItem(storageKey); } catch (e) { return null; }
  }
  function saveToken(t) {
    try {
      if (t) window.localStorage.setItem(storageKey, t);
      else window.localStorage.removeItem(storageKey);
    } catch (e) { /* storage blocked */ }
  }
  function readThreads() {
    try {
      var raw = window.localStorage.getItem(threadsKey);
      var parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter(function (x) { return x && x.token; }) : [];
    } catch (e) { return []; }
  }
  function saveThreads(list) {
    try {
      window.localStorage.setItem(threadsKey, JSON.stringify(list.slice(0, 25)));
    } catch (e) { /* storage blocked */ }
  }

  function userFromAttributes() {
    var email = script.getAttribute('data-user-email');
    if (!email) return null;
    return {
      name: script.getAttribute('data-user-name') || null,
      email: email,
      hash: script.getAttribute('data-user-hash') || null,
      pic: script.getAttribute('data-user-pic') || null,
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
  window.HelpAssistChat = window.HelpAssistChat = api;

  // Busy server or a dropped connection: try again a few times so the chat button still shows
  // (QA I-05). A wrong key or a website not on the allowed list (4xx) is final.
  function loadConfig(attempt) {
    return fetch(base + '/api/widget/' + encodeURIComponent(key) + '/config')
      .then(function (r) {
        if (!r.ok) {
          var err = new Error('config ' + r.status);
          err.retry = r.status === 429 || r.status >= 500;
          throw err;
        }
        return r.json();
      }, function (netErr) {
        netErr.retry = true;  // offline, timed out, or an error page without CORS headers
        throw netErr;
      })
      .catch(function (err) {
        if (!err.retry || attempt >= 5) throw err;
        return new Promise(function (resolve) {
          setTimeout(resolve, Math.min(2000 * Math.pow(2, attempt), 30000));
        }).then(function () { return loadConfig(attempt + 1); });
      });
  }

  loadConfig(0)
    .then(function (config) {
      // The dashboard's live preview passes unsaved values to try before saving.
      ['title', 'color', 'greeting', 'theme', 'position', 'launcher-style', 'launcher-label', 'launcher-icon', 'header-style', 'header-color', 'header-color-2', 'header-gradient-type', 'input-placeholder', 'proactive-message', 'home-headline', 'home-subtitle', 'home-headline-color', 'home-subtitle-color', 'home-logo-position', 'header-align', 'header-underline', 'header-underline-home', 'response-time-text', 'chat-wallpaper', 'bubble-style', 'font-family', 'heading-font', 'text-size', 'visitor-bubble-color', 'bot-bubble-color', 'powered-by-text', 'powered-by-url', 'away-text', 'csat-prompt', 'bot-name', 'privacy-url', 'privacy-text', 'home-cover'].forEach(function (name) {
        var value = script.getAttribute('data-' + name);
        if (value) config[name.replace(/-/g, '_')] = value;
      });
      var previewPrompts = script.getAttribute('data-starter-prompts');
      if (previewPrompts) {
        try {
          var parsedPrompts = JSON.parse(previewPrompts);
          if (Array.isArray(parsedPrompts)) config.starter_prompts = parsedPrompts;
        } catch (e) {}
      }
      var previewLinks = script.getAttribute('data-home-links');
      if (previewLinks) {
        try {
          var parsedLinks = JSON.parse(previewLinks);
          if (Array.isArray(parsedLinks)) config.home_links = parsedLinks;
        } catch (e) {}
      }
      var previewSuggested = script.getAttribute('data-suggested-articles');
      if (previewSuggested) {
        try {
          var parsedSuggested = JSON.parse(previewSuggested);
          if (Array.isArray(parsedSuggested)) config.suggested_articles = { articles: parsedSuggested, rules: [] };
        } catch (e) {}
      }
      var previewRules = script.getAttribute('data-proactive-rules');
      if (previewRules) {
        try {
          var parsedRules = JSON.parse(previewRules);
          if (Array.isArray(parsedRules)) config.proactive_rules = parsedRules;
        } catch (e) {}
      }
      ['side-offset', 'bottom-offset', 'proactive-delay-seconds', 'header-gradient-angle', 'header-gradient-height', 'header-solid-height'].forEach(function (name) {
        var value = script.getAttribute('data-' + name);
        if (value != null && value !== '') config[name.replace(/-/g, '_')] = Number(value);
      });
      ['show-attachments', 'show-emoji', 'show-voice', 'sound-enabled', 'proactive-enabled', 'show-powered-by', 'help-tab', 'home-ask', 'home-stretch', 'help-icons', 'springy-messages', 'email-ask', 'back-time', 'end-chat'].forEach(function (name) {
        var value = script.getAttribute('data-' + name);
        if (value === 'true' || value === 'false') config[name.replace(/-/g, '_')] = value === 'true';
      });
      var previewCover = script.getAttribute('data-home-cover-url');
      if (previewCover != null) config.home_cover_url = previewCover;
      var previewAvatar = script.getAttribute('data-avatar');
      if (previewAvatar) config.avatar_url = previewAvatar;
      var previewLauncherLogo = script.getAttribute('data-launcher-logo');
      if (previewLauncherLogo) config.launcher_logo_url = previewLauncherLogo;
      if (script.getAttribute('data-preview') !== '1') {
        try { showBanners(Array.isArray(config.banners) ? config.banners : []); } catch (e) { /* never block the chat */ }
      }
      render(config);
    })
    .catch(function (err) {
      console.warn('[HelpAssist widget] not shown:', err.message,
        '- is this website listed in the project\'s Widget settings?');
    });

  // --- Website banners -------------------------------------------------------------------------
  // A message bar the team sets up in HelpAssist (Automations → Banners). At most one shows at
  // the top and one at the bottom: the first live banner whose rules fit this page and visitor.
  var bannerLift = 0;  // how far a bottom banner pushes the chat button up
  var liftLauncher = null;  // set once the chat button exists

  function showBanners(list) {
    if (!list.length || !window.localStorage) return;
    var now = Date.now();
    var store = function (k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} };
    var read = function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } };
    var sread = function (k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } };
    var swrite = function (k, v) { try { sessionStorage.setItem(k, v); } catch (e) {} };

    // New visitor: this is their first visit to the site (counted per browser session).
    var firstKey = 'helpassist_first_seen_' + key;
    var newKey = 'helpassist_new_visit_' + key;
    if (!read(firstKey)) { store(firstKey, String(now)); swrite(newKey, '1'); }
    var isNewVisitor = sread(newKey) === '1';
    var mobileQuery = window.matchMedia ? window.matchMedia('(max-width: 768px)') : null;

    function matchesPage(rule) {
      rule = String(rule || '').trim().toLowerCase();
      if (!rule) return false;
      var path = (window.location.pathname || '/').toLowerCase();
      var hay = rule.indexOf('://') !== -1 ? String(window.location.href).toLowerCase() : path;
      if (rule.indexOf('*') !== -1) {
        var pattern = rule.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
        try { return new RegExp('^' + pattern + '$').test(hay); } catch (e) { return false; }
      }
      if (hay !== path) return hay.indexOf(rule) === 0;
      var b = rule.length > 1 ? rule.replace(/\/+$/, '') : rule;
      if (b === '/') return path === '/';
      return path === b || path.indexOf(b + '/') === 0;
    }
    function closedKey(b) { return 'helpassist_banner_closed_' + key + '_' + b.id; }
    function wasClosed(b) {
      if (sread(closedKey(b)) === String(b.version)) return true;  // closed during this visit
      var raw = read(closedKey(b));
      if (!raw) return false;
      var saved;
      try { saved = JSON.parse(raw); } catch (e) { return false; }
      if (!saved || saved.v !== b.version) return false;  // the team changed it since
      if (b.reshow === 'never') return true;
      if (b.reshow === 'days') return now - Number(saved.at || 0) < Number(b.reshow_days || 7) * 86400000;
      return false;  // next_visit: the session flag above covers this visit
    }
    function fits(b) {
      if (wasClosed(b)) return false;
      var phone = !!(mobileQuery && mobileQuery.matches);
      if (b.devices === 'mobile' && !phone) return false;
      if (b.devices === 'desktop' && phone) return false;
      if (b.audience === 'new' && !isNewVisitor) return false;
      if (b.audience === 'returning' && isNewVisitor) return false;
      var only = b.pages_only || [];
      if (only.length && !only.some(matchesPage)) return false;
      return !(b.pages_hide || []).some(matchesPage);
    }
    function send(path, body) {
      try {
        fetch(base + '/api/widget/' + encodeURIComponent(key) + path, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: true,
        }).catch(function () {});
      } catch (e) {}
    }
    function countView(b) {
      // Once a day per visitor, so reloading the page doesn't inflate the numbers.
      var k = 'helpassist_banner_view_' + key + '_' + b.id;
      var today = new Date().toISOString().slice(0, 10);
      if (read(k) === today) return;
      store(k, today);
      send('/banner-event', { banner_id: b.id, kind: 'view' });
    }

    function countClick(b) {
      // Like views: once a day per visitor, so the click rate stays a share of the people who saw it.
      var k = 'helpassist_banner_click_' + key + '_' + b.id;
      var today = new Date().toISOString().slice(0, 10);
      if (read(k) === today) return;
      store(k, today);
      send('/banner-event', { banner_id: b.id, kind: 'click' });
    }

    var shown = { top: null, bottom: null };  // placement -> { banner, host, timer }
    var pushed = 0;

    function setPush(px) {
      if (px === pushed) return;
      var body = document.body;
      var current = parseFloat(window.getComputedStyle(body).paddingTop) || 0;
      body.style.paddingTop = Math.max(0, current - pushed + px) + 'px';
      pushed = px;
    }
    function setLift(px) {
      bannerLift = px;
      if (liftLauncher) liftLauncher(px);
    }
    var padded = 0;
    function setBottomPad(px) {
      // A bottom bar leaves room under the page, so the site's footer can still be reached.
      if (px === padded) return;
      var body = document.body;
      var current = parseFloat(window.getComputedStyle(body).paddingBottom) || 0;
      body.style.paddingBottom = Math.max(0, current - padded + px) + 'px';
      padded = px;
    }

    // Websites often keep their menu stuck to the top of the screen (position fixed or sticky),
    // or place it at the very top with position absolute. Adding space above the page doesn't
    // move those, so the banner would cover them. Instead we move them down by the part of the
    // banner that is on screen, and put them back when the banner goes.
    var moved = [];  // { el, base, kind, inline, priority }
    var room = 0;
    var roomScrolls = true;
    function placeMoved() {
      var y = window.pageYOffset || document.documentElement.scrollTop || 0;
      var onScreen = roomScrolls ? Math.max(0, room - y) : room;
      for (var i = 0; i < moved.length; i++) {
        var m = moved[i];
        m.el.style.setProperty('top', (m.base + (m.kind === 'absolute' ? room : onScreen)) + 'px', 'important');
      }
    }
    function putBack() {
      for (var i = 0; i < moved.length; i++) {
        var m = moved[i];
        m.el.style.removeProperty('top');
        if (m.inline) m.el.style.setProperty('top', m.inline, m.priority);
      }
      moved = [];
    }
    function findTopThings(h) {
      var found = [];
      var vh = window.innerHeight || 800;
      var y = window.pageYOffset || 0;
      var all = document.body.getElementsByTagName('*');
      for (var i = 0; i < all.length && i < 6000; i++) {
        var node = all[i];
        if (node.hasAttribute('data-helpassist-banner') || node.hasAttribute('data-helpassist-chat')) continue;
        var cs = window.getComputedStyle(node);
        var position = cs.position;
        if (position !== 'fixed' && position !== 'sticky' && position !== 'absolute') continue;
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        var r = node.getBoundingClientRect();
        if (!r.width || !r.height || r.height > vh * 0.6) continue;  // skip overlays and big backgrounds
        var base;
        if (position === 'fixed') {
          if (r.top < -1 || r.top >= h) continue;
          base = r.top;
        } else if (position === 'sticky') {
          base = parseFloat(cs.top);
          if (isNaN(base) || base >= h) continue;
        } else {
          var parent = node.offsetParent;
          if (parent && parent !== document.body && parent !== document.documentElement) continue;
          if (r.top + y >= h) continue;
          base = parseFloat(cs.top);
          if (isNaN(base)) continue;
        }
        found.push({
          el: node, base: base, kind: position,
          inline: node.style.getPropertyValue('top'), priority: node.style.getPropertyPriority('top'),
        });
      }
      return found;
    }
    function makeRoom(h, scrolls) {
      putBack();
      room = h;
      roomScrolls = scrolls;
      if (!h || !document.body) return;
      moved = findTopThings(h);
      placeMoved();
    }
    window.addEventListener('scroll', function () { if (moved.length) placeMoved(); }, { passive: true });

    function hide(place, remember) {
      var cur = shown[place];
      if (!cur) return;
      if (cur.timer) clearTimeout(cur.timer);
      if (remember) {
        var b = cur.banner;
        swrite(closedKey(b), String(b.version));
        if (b.reshow !== 'next_visit') store(closedKey(b), JSON.stringify({ v: b.version, at: Date.now() }));
      }
      if (cur.host && cur.host.parentNode) cur.host.parentNode.removeChild(cur.host);
      shown[place] = null;
      if (place === 'top') { setPush(0); makeRoom(0, true); }
      else { setLift(0); setBottomPad(0); }
    }

    function draw(place, b) {
      var host = document.createElement('div');
      var floating = b.style === 'floating';
      // A full-width top bar is part of the page: it scrolls away instead of covering content.
      var scrolls = place === 'top' && !floating && !b.stay_on_screen;
      host.style.cssText = 'position:' + (scrolls ? 'absolute' : 'fixed') + ';left:0;right:0;z-index:2147482999;' + (place === 'top' ? 'top:0;' : 'bottom:0;') + (floating ? 'pointer-events:none;' : '');
      host.setAttribute('data-helpassist-banner', String(b.id));
      var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
      var size = b.text_size === 'small' ? 13 : b.text_size === 'large' ? 16 : 14;
      var bg = b.bg_type === 'gradient'
        ? 'linear-gradient(' + Number(b.gradient_angle || 90) + 'deg,' + b.bg_color + ',' + b.bg_color_2 + ')'
        : b.bg_color;
      var css = document.createElement('style');
      css.textContent =
        ':host{all:initial}' +
        '.wrap{box-sizing:border-box;width:100%;display:flex;justify-content:center;' + (floating ? 'padding:12px;' : '') + '}' +
        '.bar{pointer-events:auto;box-sizing:border-box;position:relative;display:flex;flex-wrap:wrap;align-items:center;gap:10px 14px;' +
        'justify-content:' + (b.align === 'left' ? 'flex-start' : 'center') + ';' +
        'width:100%;' + (floating ? 'max-width:760px;border-radius:14px;box-shadow:0 10px 30px rgba(0,0,0,.18);' : '') +
        'padding:' + (floating ? '12px 18px' : '10px 16px') + ';' + (b.dismissible ? 'padding-right:44px;' : '') +
        'background:' + bg + ';color:' + b.text_color + ';' +
        'font:' + (b.bold ? '600 ' : '400 ') + size + 'px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;' +
        'text-align:' + (b.align === 'left' ? 'left' : 'center') + ';' +
        'animation:in .35s cubic-bezier(.2,.8,.2,1)}' +
        '@keyframes in{from{opacity:0;transform:translateY(' + (place === 'top' ? '-' : '') + '12px)}to{opacity:1;transform:none}}' +
        '@media (prefers-reduced-motion:reduce){.bar{animation:none}}' +
        '.msg{min-width:0;overflow-wrap:anywhere}' +
        '.btn{all:unset;box-sizing:border-box;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;' +
        'padding:6px 14px;border-radius:999px;font-family:inherit;font-weight:600;font-size:' + (size - 1) + 'px;line-height:1.3;' +
        'background:' + b.button_color + ';color:' + b.button_text_color + ';transition:opacity .15s}' +
        '.btn:hover{opacity:.88}.btn:focus-visible{outline:2px solid ' + b.text_color + ';outline-offset:2px}' +
        'form{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:0}' +
        'input{all:unset;box-sizing:border-box;min-width:180px;max-width:240px;padding:6px 12px;border-radius:999px;' +
        'background:rgba(255,255,255,.95);color:#111827;font-family:inherit;font-size:' + (size - 1) + 'px;line-height:1.3}' +
        'input::placeholder{color:#6b7280}' +
        '.err{flex-basis:100%;font-size:' + (size - 2) + 'px;opacity:.9}' +
        '.x{all:unset;cursor:pointer;position:absolute;right:10px;top:50%;transform:translateY(-50%);width:28px;height:28px;' +
        'display:flex;align-items:center;justify-content:center;border-radius:999px;color:' + b.text_color + ';opacity:.75}' +
        '.x:hover{opacity:1;background:rgba(127,127,127,.18)}.x:focus-visible{outline:2px solid ' + b.text_color + '}' +
        '.x svg{width:14px;height:14px}' +
        '@media (max-width:480px){.bar{gap:8px;font-size:' + Math.max(12, size - 1) + 'px}input{min-width:0;flex:1}}';
      root.appendChild(css);
      var wrap = el('div', 'wrap');
      var bar = el('div', 'bar');
      bar.setAttribute('role', 'region');
      bar.setAttribute('aria-label', 'Announcement');
      var msg = el('div', 'msg', b.text);
      bar.appendChild(msg);

      if (b.action === 'link' && b.link_url) {
        var a = el('a', 'btn', b.button_label);
        a.href = b.link_url;
        if (b.link_new_tab) { a.target = '_blank'; a.rel = 'noopener'; }
        a.addEventListener('click', function () { countClick(b); });
        bar.appendChild(a);
      } else if (b.action === 'chat') {
        var c = el('button', 'btn', b.button_label);
        c.type = 'button';
        c.addEventListener('click', function () {
          countClick(b);
          if (window.HelpAssistChat && window.HelpAssistChat.open) window.HelpAssistChat.open();
        });
        bar.appendChild(c);
      } else if (b.action === 'email') {
        var form = el('form');
        var input = el('input');
        input.type = 'email';
        input.required = true;
        input.placeholder = b.email_placeholder;
        input.setAttribute('aria-label', b.email_placeholder);
        input.autocomplete = 'email';
        var go = el('button', 'btn', b.button_label);
        go.type = 'submit';
        var err = el('div', 'err');
        err.setAttribute('role', 'alert');
        form.appendChild(input);
        form.appendChild(go);
        form.addEventListener('submit', function (e) {
          e.preventDefault();
          var email = String(input.value || '').trim();
          if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { err.textContent = 'Please enter a valid email.'; form.appendChild(err); return; }
          go.disabled = true;
          fetch(base + '/api/widget/' + encodeURIComponent(key) + '/banner-email', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ banner_id: b.id, email: email, page: String(window.location.href).slice(0, 500) }),
          }).then(function (r) {
            if (!r.ok) throw new Error(String(r.status));
            form.parentNode.replaceChild(el('div', 'msg', b.thanks_text), form);
            msg.style.display = 'none';
            // Thanked visitors aren't asked again.
            store(closedKey(b), JSON.stringify({ v: b.version, at: Date.now() }));
            swrite(closedKey(b), String(b.version));
          }).catch(function () {
            go.disabled = false;
            err.textContent = 'Something went wrong. Please try again.';
            form.appendChild(err);
          });
        });
        bar.appendChild(form);
      }

      if (b.dismissible) {
        var x = el('button', 'x');
        x.type = 'button';
        x.setAttribute('aria-label', 'Close');
        x.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
        x.addEventListener('click', function () {
          send('/banner-event', { banner_id: b.id, kind: 'close' });
          hide(place, true);
        });
        bar.appendChild(x);
      }
      wrap.appendChild(bar);
      root.appendChild(wrap);
      document.body.appendChild(host);
      var measure = function () {
        if (!host.isConnected) return;  // the website removed it; hide() tidies up
        var h = Math.ceil(host.getBoundingClientRect().height);
        if (shown[place] && shown[place].host === host) {
          if (place === 'top' && !floating && (scrolls || b.push_page)) {
            setPush(h);
            if (h !== room || !moved.length) makeRoom(h, scrolls);
          }
          if (place === 'bottom') {
            setLift(h);
            if (!floating) setBottomPad(h);
          }
        }
      };
      return { host: host, measure: measure };
    }

    function refresh() {
      ['top', 'bottom'].forEach(function (place) {
        var pick = null;
        for (var i = 0; i < list.length; i++) {
          if (list[i].placement === place && fits(list[i])) { pick = list[i]; break; }
        }
        var cur = shown[place];
        if (cur && pick && cur.banner.id === pick.id) return;  // already showing
        if (cur) hide(place, false);
        if (!pick) return;
        var entry = { banner: pick, host: null, timer: null };
        shown[place] = entry;
        entry.timer = setTimeout(function () {
          if (shown[place] !== entry) return;
          var drawn = draw(place, pick);
          entry.host = drawn.host;
          drawn.measure();
          if (window.ResizeObserver) new ResizeObserver(drawn.measure).observe(drawn.host);
          if (place === 'top') {
            // Menus built by the site's own script can appear a moment later.
            setTimeout(function () { if (shown.top === entry && room) makeRoom(room, roomScrolls); }, 1500);
          }
          countView(pick);
        }, Math.max(0, Number(pick.delay_seconds || 0)) * 1000);
      });
    }

    var start = function () { refresh(); };
    if (document.body) start();
    else document.addEventListener('DOMContentLoaded', start);
    // Single-page websites: check again when the page changes without a reload.
    ['pushState', 'replaceState'].forEach(function (name) {
      var original = window.history[name];
      if (typeof original !== 'function') return;
      window.history[name] = function () {
        var result = original.apply(this, arguments);
        setTimeout(refresh, 0);
        return result;
      };
    });
    window.addEventListener('popstate', refresh);
    var resizeTimer = null;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () { if (room) makeRoom(room, roomScrolls); }, 200);
    });
    if (mobileQuery) {
      if (mobileQuery.addEventListener) mobileQuery.addEventListener('change', refresh);
      else if (mobileQuery.addListener) mobileQuery.addListener(refresh);
    }
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function render(config) {
    var pos = config.position === 'left' ? 'left' : 'right';
    var sidePx = Math.max(0, Math.min(120, Number.isFinite(Number(config.side_offset)) ? Number(config.side_offset) : 20));
    var bottomPx = Math.max(0, Math.min(120, Number.isFinite(Number(config.bottom_offset)) ? Number(config.bottom_offset) : 20));
    var launcherStyle = config.launcher_style === 'pill' ? 'pill' : 'circle';
    var launcherLabel = String(config.launcher_label || 'Chat with us').slice(0, 30);
    var launcherIcon = ['robot', 'chat', 'sparkles', 'logo'].indexOf(config.launcher_icon) >= 0 ? config.launcher_icon : 'robot';
    var headerStyle = ['default', 'solid', 'gradient'].indexOf(config.header_style) >= 0 ? config.header_style : 'default';
    var headerColor = /^#[0-9a-fA-F]{3,8}$/.test(config.header_color) ? config.header_color : '';
    var headerColor2 = /^#[0-9a-fA-F]{3,8}$/.test(config.header_color_2) ? config.header_color_2 : '';
    var headerGradientType = ['diagonal', 'vertical', 'horizontal', 'glow', 'custom'].indexOf(config.header_gradient_type) >= 0 ? config.header_gradient_type : 'glow';
    var headerGradientAngle = Math.max(0, Math.min(360, Number.isFinite(Number(config.header_gradient_angle)) ? Number(config.header_gradient_angle) : 135));
    // How far down the Home screen the gradient reaches before fading out (10-100%).
    var gradientHeight = Number(config.header_gradient_height);
    gradientHeight = Number.isFinite(gradientHeight) && gradientHeight > 0 ? Math.max(10, Math.min(100, Math.round(gradientHeight))) : 80;
    var solidHeight = Number(config.header_solid_height);
    solidHeight = Number.isFinite(solidHeight) && solidHeight > 0 ? Math.max(10, Math.min(100, Math.round(solidHeight))) : 50;
    // A smooth (eased) fade from one colour to another between two heights: a straight
    // fade leaves a visible band where the colour meets the background.
    function fadeStops(from, to, startPct, endPct) {
      var out = [];
      for (var i = 0; i <= 10; i++) {
        var t = i / 10;
        var e = t * t * (3 - 2 * t);
        var pos = Math.round((startPct + (endPct - startPct) * t) * 10) / 10;
        var mix = i === 0 ? from : i === 10 ? to : 'color-mix(in oklab,' + to + ' ' + Math.round(e * 100) + '%,' + from + ')';
        out.push(mix + ' ' + pos + '%');
      }
      return out.join(',');
    }
    var homeLogoPosition = config.home_logo_position === 'center' ? 'center' : 'left';
    var headerAlign = ['left', 'center', 'right'].indexOf(config.header_align) >= 0 ? config.header_align : 'left';
    var headerUnderline = config.header_underline === true || config.header_underline === 'true';
    var headerUnderlineHome = config.header_underline_home === true || config.header_underline_home === 'true';
    var inputPlaceholder = String(config.input_placeholder || 'Ask a question…').slice(0, 80);
    var showAttachments = config.show_attachments !== false;
    var showEmoji = config.show_emoji !== false;
    var showVoice = config.show_voice !== false;
    var soundEnabled = config.sound_enabled !== false;
    var proactiveEnabled = Boolean(config.proactive_enabled);
    var proactiveMessage = String(config.proactive_message || 'Need help? Ask us anything!').slice(0, 160);
    var proactiveDelayMs = Math.max(0, Math.min(120, Number.isFinite(Number(config.proactive_delay_seconds)) ? Number(config.proactive_delay_seconds) : 5)) * 1000;
    var proactiveRules = Array.isArray(config.proactive_rules)
      ? config.proactive_rules
          .map(function (r) {
            if (!r || typeof r !== 'object') return null;
            var match = String(r.match || '').trim().slice(0, 120);
            var msg = String(r.message || '').trim().slice(0, 160);
            if (!match || !msg) return null;
            var hasDelay = r.delay_seconds != null && r.delay_seconds !== '' && Number.isFinite(Number(r.delay_seconds));
            return {
              match: match,
              message: msg,
              delayMs: hasDelay ? Math.max(0, Math.min(120, Number(r.delay_seconds))) * 1000 : null,
            };
          })
          .filter(Boolean)
      : [];
    var customAwayText = String(config.away_text || '').trim().slice(0, 120);
    var botName = String(config.bot_name || '').trim().slice(0, 40);
    var rawPrivacyUrl = String(config.privacy_url || '').trim();
    var privacyUrl = /^(https?:\/\/|\/(?!\/))/i.test(rawPrivacyUrl) ? rawPrivacyUrl : '';
    var privacyText = String(config.privacy_text || '').trim().slice(0, 120) || 'By chatting, you agree to our privacy policy.';
    var customCsatPrompt = String(config.csat_prompt || '').trim().slice(0, 120);
    var homeHeadline = String(config.home_headline || 'Hi there 👋').slice(0, 60);
    var homeSubtitle = String(config.home_subtitle || 'How can we help?').slice(0, 100);
    var homeHeadlineColor = /^#[0-9a-fA-F]{3,8}$/.test(config.home_headline_color) ? config.home_headline_color : '';
    var homeSubtitleColor = /^#[0-9a-fA-F]{3,8}$/.test(config.home_subtitle_color) ? config.home_subtitle_color : '';
    var starterPrompts = Array.isArray(config.starter_prompts)
      ? config.starter_prompts.map(function (p) { return String(p || '').trim().slice(0, 60); }).filter(Boolean).slice(0, 4)
      : [];
    var homeLinks = Array.isArray(config.home_links)
      ? config.home_links
          .map(function (item) {
            if (!item || typeof item !== 'object') return null;
            var title = String(item.title || '').trim().slice(0, 50);
            var url = String(item.url || '').trim().slice(0, 500);
            if (!title || !url) return null;
            if (!(/^https?:\/\//i.test(url) || url.charAt(0) === '/')) return null;
            return {
              title: title,
              subtitle: String(item.subtitle || '').trim().slice(0, 80),
              url: url,
              icon: ['book', 'calendar', 'sparkles', 'tag', 'globe', 'link'].indexOf(item.icon) >= 0 ? item.icon : 'link',
              newTab: item.new_tab !== false,
            };
          })
          .filter(Boolean)
      : [];
    // Extras the team can switch on: a question box and a cover on Home, icons in Help.
    var askOnHome = config.home_ask === true;
    var helpIcons = config.help_icons === true;
    // The team's news: its own tab, only there when it is switched on and has a live post.
    var news = config.updates && typeof config.updates === 'object' && config.updates.latest ? config.updates : null;
    var coverUrl = config.home_cover === 'image' && /^https?:/.test(config.home_cover_url || '') ? String(config.home_cover_url) : '';
    var homeCover = config.home_cover === 'color' || Boolean(coverUrl);
    var customResponseTime = String(config.response_time_text || '').trim().slice(0, 80);
    // Doodle themes (the same as the Inbox's, in chatThemes.tsx). Dark mode: visitor bubble, line.
    // Light mode: visitor bubble, wallpaper, line.
    var DOODLES = {
      'doodle-green': ['#144d37', '#191919', '#d9fdd3', '#f5f1eb', '#eee6dd'],
      'doodle-emerald': ['#166f46', '#191919', '#1daa61', '#f5f1eb', '#eee6dd'],
      'doodle-purple': ['#433597', '#151527', '#5e47de', '#ffebf1', '#efe1f9'],
      'doodle-magenta': ['#713082', '#1b111e', '#c15add', '#ffebe6', '#f7e0f0'],
      'doodle-orange': ['#853b23', '#1d1412', '#e56d53', '#fcf4e5', '#fbebe1'],
      'doodle-teal': ['#045d56', '#081a1b', '#028377', '#f5f1eb', '#e1ebe8'],
      'doodle-blue': ['#044890', '#081521', '#2d68eb', '#e6effa', '#d2e2fc'],
      'doodle-ocean': ['#0b4b79', '#071720', '#0b4b79', '#edf3f7', '#dee9f2'],
      'doodle-olive': ['#3c503a', '#151a15', '#3c503a', '#f4f5f0', '#e8ede6'],
      'doodle-red': ['#7d112e', '#1d0f15', '#731a2f', '#f1ede7', '#ebe5db'],
      'doodle-slate': ['#4c4c4c', '#191919', '#333333', '#eaebeb', '#e1e2e2']
    };
    var doodle = Object.prototype.hasOwnProperty.call(DOODLES, config.chat_wallpaper) ? DOODLES[config.chat_wallpaper] : null;
    var chatWallpaper = doodle || ['none', 'dots', 'grid', 'waves', 'mesh'].indexOf(config.chat_wallpaper) >= 0 ? config.chat_wallpaper : 'none';
    var bubbleStyle = ['rounded', 'compact', 'pill'].indexOf(config.bubble_style) >= 0 ? config.bubble_style : 'rounded';
    // Fonts: self-hosted open-source fonts (named 'HA …' so they never clash with the site's),
    // a few built-in stacks, or 'site' to match the website's own font.
    var SANS = 'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif';
    var HOSTED_FONTS = {
      'inter': 'Inter', 'roboto': 'Roboto', 'open-sans': 'Open Sans', 'lato': 'Lato', 'dm-sans': 'DM Sans',
      'manrope': 'Manrope', 'poppins': 'Poppins', 'nunito': 'Nunito', 'plus-jakarta-sans': 'Plus Jakarta Sans',
      'montserrat': 'Montserrat', 'playfair-display': 'Playfair Display', 'lora': 'Lora',
      'merriweather': 'Merriweather', 'jetbrains-mono': 'JetBrains Mono', 'noto-sans-devanagari': 'Noto Sans Devanagari'
    };
    var SERIF_FONTS = { 'playfair-display': 1, 'lora': 1, 'merriweather': 1 };
    function fontStack(k) {
      if (HOSTED_FONTS[k]) {
        var fallback = SERIF_FONTS[k] ? 'Georgia,"Times New Roman",serif' : k === 'jetbrains-mono' ? 'ui-monospace,Menlo,monospace' : SANS;
        return '"HA ' + HOSTED_FONTS[k] + '",' + fallback;
      }
      if (k === 'serif') return 'Georgia,"Times New Roman",serif';
      if (k === 'mono') return 'ui-monospace,SFMono-Regular,Menlo,monospace';
      if (k === 'site') {
        var siteFont = '';
        try { siteFont = getComputedStyle(document.body).fontFamily || ''; } catch (e) { /* no body yet */ }
        return (siteFont.replace(/[;{}<>]/g, '') || SANS) + ',' + SANS;
      }
      return '';
    }
    function knownFont(k) { return k === 'system' || k === 'site' || k === 'serif' || k === 'mono' || !!HOSTED_FONTS[k]; }
    var fontFamilyKey = knownFont(config.font_family) ? config.font_family : 'system';
    var headingFontKey = knownFont(config.heading_font) ? config.heading_font : '';
    var textSize = ['small', 'medium', 'large'].indexOf(config.text_size) >= 0 ? config.text_size : 'medium';
    var visitorBubbleColor = /^#[0-9a-fA-F]{3,8}$/.test(config.visitor_bubble_color) ? config.visitor_bubble_color : '';
    var botBubbleColor = /^#[0-9a-fA-F]{3,8}$/.test(config.bot_bubble_color) ? config.bot_bubble_color : '';
    var showPoweredBy = Boolean(config.show_powered_by);
    var poweredByText = String(config.powered_by_text || 'Powered by HelpAssist').trim().slice(0, 60) || 'Powered by HelpAssist';
    var rawPoweredByUrl = String(config.powered_by_url || '').trim().slice(0, 300);
    var poweredByUrl = (/^https?:\/\//i.test(rawPoweredByUrl) || rawPoweredByUrl.charAt(0) === '/') ? rawPoweredByUrl : '';
    // @font-face must live in the page (not the shadow root) to be usable inside the widget.
    if ((HOSTED_FONTS[fontFamilyKey] || HOSTED_FONTS[headingFontKey]) && document.head && !document.getElementById('ha-widget-fonts')) {
      var fontLink = document.createElement('link');
      fontLink.id = 'ha-widget-fonts';
      fontLink.rel = 'stylesheet';
      fontLink.href = base + '/widget/fonts/fonts.css';
      document.head.appendChild(fontLink);
    }

    var host = el('div');
    host.style.cssText = 'position:fixed;z-index:2147483000;bottom:0;' + pos + ':0;';
    host.setAttribute('data-helpassist-chat', '');
    // Smooth-scroll libraries (Lenis, Locomotive) hijack wheel/touch events page-wide.
    host.setAttribute('data-lenis-prevent', '');
    host.setAttribute('data-scroll-lock-scrollable', '');
    host.setAttribute('data-theme', ['light', 'dark', 'auto'].indexOf(config.theme) >= 0 ? config.theme : 'light');
    document.body.appendChild(host);
    // A bottom banner pushes the chat button up so it isn't covered.
    // The bubble and panel are position:fixed inside, so they read the lift from a CSS variable.
    liftLauncher = function (px) { host.style.setProperty('--ha-lift', (px || 0) + 'px'); };
    if (bannerLift) liftLauncher(bannerLift);
    var root = host.attachShadow({ mode: 'open' });
    var color = /^#[0-9a-fA-F]{3,8}$/.test(config.color) ? config.color : '#111827';
    var isDarkHex = function (hex) {
      var h = hex.slice(1);
      if (h.length === 3 || h.length === 4) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      var r = parseInt(h.slice(0, 2), 16) || 0;
      var g = parseInt(h.slice(2, 4), 16) || 0;
      var b = parseInt(h.slice(4, 6), 16) || 0;
      return (0.299 * r + 0.587 * g + 0.114 * b) < 120;
    };
    // One rule for dark mode, whether the brand set it or the visitor's device did.
    var inDark = function (sel, css) {
      return ':host([data-theme=dark]) ' + sel + '{' + css + '}' +
        '@media (prefers-color-scheme:dark){:host([data-theme=auto]) ' + sel + '{' + css + '}}';
    };
    var doodleUrl = function (hex) { return 'url("' + base + '/widget/doodles/' + hex.slice(1) + '.svg")'; };
    // The visitor's bubble, and the text, links and file cards inside it.
    var meRules = function (hex, wrap) {
      // Only the pale green needs dark text; the others carry white, as in the Inbox.
      var ink = hex === '#d9fdd3' ? '#111b21' : '#fff';
      return wrap('.msg.me', 'background:' + hex + ';color:' + ink) + wrap('.msg.me a', 'color:' + ink) +
        wrap('.msg.me .msg-file', 'background:' + hex + '!important;color:' + ink + '!important') +
        wrap('.msg.me .msg-file-sub', 'color:' + ink + '!important;opacity:.8');
    };
    var inLight = function (sel, css) { return sel + '{' + css + '}'; };
    var isDarkBrand = isDarkHex(color);
    var darkAccent = isDarkBrand ? '#f4f4f5' : color;
    // Text on the accent colour: dark when dark mode turns a dark brand into near-white.
    var darkOnAccent = isDarkBrand ? '#18181b' : '#fff';
    // iMessage look: the visitor's bubbles use Apple blue when the brand colour is black, grey
    // or near-black; any clearly coloured brand (bronze, purple, teal...) uses its own colour.
    var isNeutralBrand = (function (hex) {
      var h = hex.slice(1);
      if (h.length === 3 || h.length === 4) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      var r = parseInt(h.slice(0, 2), 16) || 0;
      var g = parseInt(h.slice(2, 4), 16) || 0;
      var b = parseInt(h.slice(4, 6), 16) || 0;
      var max = Math.max(r, g, b);
      var min = Math.min(r, g, b);
      var saturation = max === 0 ? 0 : (max - min) / max;
      return max < 70 || saturation < 0.35;
    })(color);
    var meBlue = isDarkBrand && isNeutralBrand ? '#007aff' : color;
    var meBlueDark = isDarkBrand && isNeutralBrand ? '#0a84ff' : color;
    var hBase = headerColor || color;
    var hEnd = headerColor2 || color;
    var headerBgCss = '';
    var homeBgCss = '';  // a cover takes the place of the header colour on Home
    if (headerStyle === 'solid') {
      var hFg = isDarkHex(hBase) ? '#ffffff' : '#111827';
      var hSub = isDarkHex(hBase) ? 'rgba(255,255,255,.78)' : 'rgba(17,24,39,.72)';
      headerBgCss =
        '.head{background:' + hBase + '!important;border-bottom-color:transparent!important}' +
        '.head .title{color:' + hFg + '!important}.head .status,.head .icon-btn{color:' + hSub + '!important}.head .icon-btn:hover{color:' + hFg + '!important;background:rgba(255,255,255,.14)!important}';
      homeBgCss =
        '.home-body{background:' + (solidHeight >= 100 ? hBase : 'linear-gradient(to bottom,' + hBase + ' 0%,' + fadeStops(hBase, 'var(--bg)', solidHeight * 0.3, solidHeight) + ')') + '!important}' +
        '.home-hi{color:' + hSub + '!important}.home-title{color:' + hFg + '!important}';
    } else if (headerStyle === 'gradient') {
      var gFg = isDarkHex(hBase) ? '#ffffff' : '#111827';
      var gSub = isDarkHex(hBase) ? 'rgba(255,255,255,.78)' : 'rgba(17,24,39,.72)';
      var gradExpr =
        headerGradientType === 'vertical'
          ? 'linear-gradient(180deg,' + hBase + ',' + hEnd + ')'
          : headerGradientType === 'horizontal'
            ? 'linear-gradient(90deg,' + hBase + ',' + hEnd + ')'
            : headerGradientType === 'custom'
              ? 'linear-gradient(' + headerGradientAngle + 'deg,' + hBase + ',' + hEnd + ')'
              : headerGradientType === 'diagonal'
                ? 'linear-gradient(135deg,' + hBase + ',' + hEnd + ')'
                : 'radial-gradient(120% 85% at 88% 0%,' + hEnd + ' 0%,' + hBase + ' 55%,var(--bg) 100%)';
      var homeGradBg =
        headerGradientType === 'glow'
          ? 'radial-gradient(125% ' + Math.round(gradientHeight * 0.9) + '% at 88% 0%,' + fadeStops(hEnd, hBase, 0, gradientHeight * 0.5) + ',' + fadeStops(hBase, 'transparent', gradientHeight * 0.5, gradientHeight) + '),var(--bg)'
          : gradientHeight >= 100
            ? gradExpr
            : 'linear-gradient(to bottom,' + fadeStops('transparent', 'var(--bg)', gradientHeight * 0.3, gradientHeight) + '),' + gradExpr;
      headerBgCss =
        '.head{background:' + gradExpr + '!important;border-bottom-color:transparent!important}' +
        '.head .title{color:' + gFg + '!important}.head .status,.head .icon-btn{color:' + gSub + '!important}.head .icon-btn:hover{color:' + gFg + '!important;background:rgba(255,255,255,.14)!important}';
      homeBgCss =
        '.home-body{background:' + homeGradBg + '!important}' +
        '.home-hi{color:' + gSub + '!important}.home-title{color:' + gFg + '!important}';
    }

    // The colour cover, made from the brand's colour (also what shows until a picture has loaded).
    var coverBase = headerStyle !== 'default' && headerColor ? headerColor : meBlue;
    var coverPaint =
      'radial-gradient(90% 150% at 88% 0%,color-mix(in oklab,' + (headerStyle === 'gradient' ? hEnd : coverBase) + ' 45%,#fff),transparent 70%),' +
      'linear-gradient(120deg,' + coverBase + ',color-mix(in oklab,' + coverBase + ' 72%,#000))';

    var style = el('style');
    style.textContent = [
      ':host{all:initial;--bg:#fff;--surface:#f9fafb;--them:#f3f4f6;--them-border:#e5e7eb;--text:#111827;--sub:#4b5563;--muted:#6b7280;--line:#e5e7eb;--field:#fff;--field-border:#d1d5db;--shadow:rgba(0,0,0,.22);--hover:rgba(0,0,0,.05);--accent-fg:' + color + ';--on-accent:#fff}',
      ':host([data-theme=dark]){--bg:#18181b;--surface:#111113;--them:#27272a;--them-border:#3f3f46;--text:#e4e4e7;--sub:#d4d4d8;--muted:#a1a1aa;--line:#27272a;--field:#27272a;--field-border:#3f3f46;--shadow:rgba(0,0,0,.6);--hover:rgba(255,255,255,.07);--accent-fg:' + darkAccent + ';--on-accent:' + darkOnAccent + '}',
      '@media (prefers-color-scheme:dark){:host([data-theme=auto]){--bg:#18181b;--surface:#111113;--them:#27272a;--them-border:#3f3f46;--text:#e4e4e7;--sub:#d4d4d8;--muted:#a1a1aa;--line:#27272a;--field:#27272a;--field-border:#3f3f46;--shadow:rgba(0,0,0,.6);--hover:rgba(255,255,255,.07);--accent-fg:' + darkAccent + ';--on-accent:' + darkOnAccent + '}}',
      '*{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}',
      '.bubble{position:fixed;' + pos + ':' + sidePx + 'px;bottom:calc(' + bottomPx + 'px + var(--ha-lift, 0px));width:54px;height:54px;border-radius:50%;border:0;cursor:pointer;',
      'background:' + color + ';color:#fff;box-shadow:0 8px 28px rgba(0,0,0,.26);display:flex;align-items:center;justify-content:center;',
      'transition:transform .28s cubic-bezier(.34,1.56,.64,1),box-shadow .2s ease}',
      '.bubble.pill{width:auto;max-width:240px;height:48px;padding:0 18px;border-radius:999px;gap:8px;font-size:14px;font-weight:600;white-space:nowrap}',
      '.bubble-logo{width:26px;height:26px;border-radius:50%;object-fit:cover;display:block;flex-shrink:0}',
      '.bubble:hover{transform:scale(1.06)}',
      // Unread replies: a red count on the button and a preview card above it
      '.unread-badge{position:fixed;' + pos + ':' + Math.max(0, sidePx - 6) + 'px;bottom:calc(' + (bottomPx + 38) + 'px + var(--ha-lift, 0px));min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:#ff3b30;color:#fff;font-size:11.5px;font-weight:700;line-height:20px;text-align:center;box-shadow:0 0 0 2px var(--bg);pointer-events:none;opacity:0;visibility:hidden;transform:scale(.4);transition:opacity .2s ease,transform .3s cubic-bezier(.34,1.56,.64,1),visibility .2s}',
      '.unread-badge.show{opacity:1;visibility:visible;transform:none}',
      '.np{position:fixed;' + pos + ':' + sidePx + 'px;bottom:calc(' + (bottomPx + 68) + 'px + var(--ha-lift, 0px));width:300px;max-width:calc(100vw - 40px);display:flex;gap:10px;align-items:flex-start;padding:12px 36px 12px 12px;border-radius:18px;background:var(--bg);color:var(--text);border:1px solid var(--line);box-shadow:0 14px 36px var(--shadow);cursor:pointer;text-align:left;opacity:0;visibility:hidden;transform:translateY(10px) scale(.98);transform-origin:bottom ' + pos + ';transition:opacity .22s ease,transform .32s cubic-bezier(.32,.72,0,1),visibility .22s}',
      '.np.show{opacity:1;visibility:visible;transform:none}',
      '.np .avatar,.np .msg-av{width:32px;height:32px;flex-shrink:0}',
      '.np-body{min-width:0;flex:1}',
      '.np-name{font-size:12.5px;font-weight:600;color:var(--muted);margin-bottom:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.np-text{font-size:14px;line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}',
      '.np-close{position:absolute;top:6px;right:6px;width:26px;height:26px;border:0;border-radius:50%;background:transparent;color:var(--muted);font-size:18px;line-height:26px;cursor:pointer;padding:0}',
      '.np-close:hover{background:var(--hover);color:var(--text)}',
      '@media (prefers-reduced-motion:reduce){.np,.unread-badge{transition:none}}',
      '.bubble:active{transform:scale(.92)}',
      '.bubble svg{transition:transform .28s cubic-bezier(.32,.72,0,1)}',
      '.bubble:focus-visible,.send:focus-visible,.icon-btn:focus-visible,.cta:focus-visible,.nav-btn:focus-visible{outline:3px solid #93c5fd;outline-offset:2px}',
      '.panel{position:fixed;' + pos + ':' + sidePx + 'px;bottom:calc(' + (bottomPx + 66) + 'px + var(--ha-lift, 0px));width:380px;max-width:calc(100vw - 32px);height:560px;max-height:calc(100vh - 112px - var(--ha-lift, 0px));',
      'background:var(--bg);border-radius:34px;box-shadow:0 20px 60px var(--shadow);border:1px solid var(--line);display:flex;flex-direction:column;overflow:hidden;color:var(--text);',
      'transform-origin:bottom ' + pos + ';opacity:0;visibility:hidden;pointer-events:none;transform:translate3d(0,14px,0) scale(.84);will-change:transform,opacity;',
      'transition:transform .26s cubic-bezier(.32,.72,0,1),opacity .22s ease,visibility 0s linear .26s,width .32s cubic-bezier(.32,.72,0,1),height .32s cubic-bezier(.32,.72,0,1)}',
      '.panel.open{opacity:1;visibility:visible;pointer-events:auto;transform:translate3d(0,0,0) scale(1);',
      'transition:transform .36s cubic-bezier(.32,.72,0,1),opacity .24s ease,visibility 0s linear 0s,width .32s cubic-bezier(.32,.72,0,1),height .32s cubic-bezier(.32,.72,0,1)}',
      '.panel.expanded{width:min(640px,calc(100vw - 32px));height:min(760px,calc(100vh - 112px))}',
      '@keyframes ifIn{from{opacity:0;transform:translate3d(0,8px,0) scale(.97)}to{opacity:1;transform:none}}',
      '.view{display:none;flex-direction:column;flex:1;min-height:0}',
      '.view.active{display:flex;animation:ifIn .22s cubic-bezier(.32,.72,0,1)}',
      // Home view
      '.home-body{flex:1;padding:34px 24px 20px;display:flex;flex-direction:column;justify-content:flex-start;gap:22px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:none}',
      '.home-body::-webkit-scrollbar{display:none}',
      '.home-hi{margin:0;font-size:26px;font-weight:700;color:var(--muted);line-height:1.2}',
      '.home-title{margin:4px 0 0;font-size:26px;font-weight:700;color:var(--text);line-height:1.2}',
      '.cta{width:100%;border:0;border-radius:10px;padding:12px 18px;background:' + color + ';color:#fff;font-weight:600;font-size:14px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:8px;box-shadow:0 4px 12px rgba(0,0,0,.12);transition:opacity .15s ease,transform .1s ease}',
      '.cta:hover{opacity:.94}',
      '.cta:active{transform:scale(.99)}',
      // Help tab
      '.help-search{position:relative;padding:12px 16px;border-bottom:1px solid var(--line)}',
      '.help-search svg{position:absolute;left:28px;top:50%;transform:translateY(-50%);color:var(--muted);pointer-events:none}',
      '.help-search input{width:100%;height:40px;border:1px solid var(--field-border);border-radius:12px;background:var(--field);color:var(--text);font-size:14px;padding:0 12px 0 38px;outline:none}',
      '.help-search input:focus{border-color:var(--accent-fg);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent-fg) 18%,transparent)}',
      '.help-body,.help-art-body{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain}',
      '.help-body,.help-art-body{scrollbar-width:thin;scrollbar-color:rgba(155,155,155,.3) transparent}',
      '.help-body::-webkit-scrollbar,.help-art-body::-webkit-scrollbar{width:4px}',
      '.help-body::-webkit-scrollbar-button,.help-art-body::-webkit-scrollbar-button{display:none;height:0}',
      '.help-body::-webkit-scrollbar-track,.help-art-body::-webkit-scrollbar-track{background:transparent}',
      '.help-body::-webkit-scrollbar-thumb,.help-art-body::-webkit-scrollbar-thumb{background:rgba(155,155,155,.3);border-radius:999px}',
      '.help-label{margin:16px 20px 4px;font-size:12px;font-weight:600;color:var(--muted)}',
      '.help-row{display:flex;align-items:center;gap:12px;width:100%;padding:12px 20px;background:transparent;border:0;border-bottom:1px solid var(--line);cursor:pointer;text-align:left;color:var(--text);transition:background .15s ease}',
      '.help-row:hover{background:var(--hover)}',
      '.help-row-main{flex:1;min-width:0}',
      '.help-row-title{display:block;font-size:14px;font-weight:600;line-height:1.35}',
      '.help-row-sub{display:block;font-size:12.5px;color:var(--muted);margin-top:2px;line-height:1.4;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}',
      '.help-chev{color:var(--muted);font-size:18px;flex-shrink:0}',
      '.help-back{display:inline-flex;align-items:center;gap:6px;margin:12px 14px 0;padding:6px 8px;border:0;border-radius:8px;background:transparent;color:var(--muted);font-size:13px;cursor:pointer}',
      '.help-back:hover{background:var(--hover);color:var(--text)}',
      '.help-col-head{padding:6px 20px 12px;border-bottom:1px solid var(--line)}',
      '.help-col-title{margin:0;font-size:18px;font-weight:700;color:var(--text)}',
      '.help-col-desc{margin:4px 0 0;font-size:13px;color:var(--muted);line-height:1.45}',
      '.help-empty{padding:28px 24px;text-align:center;color:var(--muted);font-size:13.5px;line-height:1.5}',
      '.help-empty .cta{margin-top:14px;width:auto}',
      '.help-site{display:flex;align-items:center;justify-content:center;gap:6px;padding:16px;font-size:13px;font-weight:500;color:var(--accent-fg);text-decoration:none}',
      '.help-site:hover{text-decoration:underline}',
      '.help-top{display:flex;align-items:center;gap:6px;padding:10px 12px;border-bottom:1px solid var(--line)}',
      '.help-top-title{flex:1;min-width:0;font-size:14px;font-weight:600;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.help-art{padding:18px 22px 8px;color:var(--text);font-size:14.5px;line-height:1.65;word-wrap:break-word}',
      '.help-art-col{font-size:12px;font-weight:600;color:var(--accent-fg);margin:0 0 6px}',
      '.help-art h1{margin:0 0 6px;font-size:21px;line-height:1.3;font-weight:700}',
      '.help-art-desc{margin:0 0 4px;color:var(--sub);font-size:14px}',
      '.help-art-date{margin:0 0 14px;color:var(--muted);font-size:12px}',
      '.help-art h2{font-size:17px;margin:22px 0 8px;line-height:1.35}',
      '.help-art h3{font-size:15px;margin:18px 0 6px}',
      '.help-art p{margin:0 0 12px}',
      '.help-art ul,.help-art ol{margin:0 0 12px;padding-left:22px}',
      '.help-art li{margin:3px 0}',
      '.help-art a{color:var(--accent-fg)}',
      '.help-art img{max-width:100%;height:auto;border-radius:10px}',
      '.help-art iframe{width:100%;aspect-ratio:16/9;height:auto;border:0;border-radius:10px}',
      '.help-art pre{background:var(--them);border-radius:8px;padding:10px 12px;overflow-x:auto;font-size:12.5px}',
      '.help-art code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.9em}',
      '.help-art blockquote{margin:0 0 12px;padding-left:12px;border-left:3px solid var(--line);color:var(--sub)}',
      '.help-art table{border-collapse:collapse;width:100%;display:block;overflow-x:auto;margin:0 0 12px;font-size:13px}',
      '.help-art th,.help-art td{border:1px solid var(--line);padding:6px 8px;text-align:left}',
      '.help-art hr{border:0;border-top:1px solid var(--line);margin:18px 0}',
      '.help-art [data-callout]{border-radius:10px;padding:10px 12px;margin:0 0 12px;background:color-mix(in srgb,#0a84ff 10%,transparent)}',
      '.help-art [data-callout=tip]{background:color-mix(in srgb,#10b981 12%,transparent)}',
      '.help-art [data-callout=warning]{background:color-mix(in srgb,#f59e0b 14%,transparent)}',
      '.help-art [data-callout] p:last-child{margin-bottom:0}',
      '.help-art details{margin:0 0 12px;border:1px solid var(--line);border-radius:8px;padding:8px 12px}',
      '.help-art summary{cursor:pointer;font-weight:600}',
      '.help-vote{margin:8px 22px 0;padding:16px 0;border-top:1px solid var(--line);text-align:center}',
      '.help-vote p{margin:0 0 10px;font-size:13.5px;color:var(--sub)}',
      '.help-vote-btns{display:flex;justify-content:center;gap:8px}',
      '.help-vote-btn{min-width:72px;padding:7px 14px;border:1px solid var(--field-border);border-radius:999px;background:transparent;color:var(--text);font-size:13px;cursor:pointer}',
      '.help-vote-btn:hover{background:var(--hover)}',
      '.help-vote-btn.on{background:var(--accent-fg);border-color:var(--accent-fg);color:var(--on-accent)}',
      '.help-why{margin-top:14px;text-align:left}',
      '.help-why p{margin:0 0 8px;font-size:13px;color:var(--text)}',
      '.help-why-chips{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px}',
      '.help-why-chip{padding:6px 11px;border:1px solid var(--field-border);border-radius:999px;background:transparent;color:var(--text);font-size:12.5px;cursor:pointer}',
      '.help-why-chip:hover{background:var(--hover)}',
      '.help-why-chip.on{background:var(--accent-fg);border-color:var(--accent-fg);color:var(--on-accent)}',
      '.help-why textarea{display:block;box-sizing:border-box;width:100%;min-height:60px;resize:vertical;padding:8px 10px;border:1px solid var(--field-border);border-radius:12px;background:var(--field);color:var(--text);font:inherit;font-size:13px}',
      '.help-why textarea:focus{outline:none;border-color:var(--accent-fg)}',
      '.help-why-send{margin-top:8px;padding:7px 16px;border:0;border-radius:999px;background:var(--accent-fg);color:var(--on-accent);font-size:13px;font-weight:600;cursor:pointer}',
      '.help-why-send:disabled{opacity:.45;cursor:default}',
      '.help-vote-note{margin:10px 0 0;font-size:12.5px;color:var(--muted)}',
      '.help-ask{padding:6px 22px 4px}',
      '.home-search{display:flex;align-items:center;gap:10px;width:100%;padding:13px 16px;border:1px solid var(--line);border-radius:16px;background:var(--bg);color:var(--muted);font-size:14px;cursor:pointer;text-align:left;box-shadow:0 1px 2px rgba(0,0,0,.04);transition:border-color .15s ease}',
      '.home-search:hover{border-color:var(--field-border)}',
      '.home-search span{flex:1}',
      // Messages view
      '.msgs-head{padding:16px 20px;text-align:center;font-weight:600;font-size:15px;border-bottom:1px solid var(--line);color:var(--text)}',
      '.msgs-body{flex:1;min-height:0;display:flex;flex-direction:column}',
      '.thread-list{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain}',
      '.thread-list::-webkit-scrollbar{width:4px}',
      '.thread-list::-webkit-scrollbar-button{display:none;height:0}',
      '.thread-list::-webkit-scrollbar-track{background:transparent}',
      '.thread-list::-webkit-scrollbar-thumb{background:rgba(155,155,155,.26);border-radius:999px}',
      '.thread-row{display:flex;align-items:center;border-bottom:1px solid var(--line);transition:background .15s ease}',
      '.thread-row:hover{background:var(--hover)}',
      '.thread{display:flex;align-items:center;gap:12px;flex:1;min-width:0;padding:14px 10px 14px 18px;background:transparent;border:0;cursor:pointer;text-align:left;color:var(--text)}',
      '.thread-del{background:transparent;border:0;color:var(--muted);cursor:pointer;padding:8px 12px;margin-right:6px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;transition:color .15s ease,background .15s ease}',
      '.thread-del:hover{color:#ef4444;background:rgba(239,68,68,.1)}',
      '.msgs-empty{padding:36px 20px;text-align:center;font-size:13px;color:var(--muted)}',
      '.avatar{width:36px;height:36px;border-radius:50%;background:var(--surface);border:1px solid var(--line);display:flex;align-items:center;justify-content:center;flex-shrink:0;color:var(--accent-fg);overflow:hidden}',
      '.avatar-img{width:100%;height:100%;object-fit:cover;display:block}',
      '.thread-info{flex:1;min-width:0}',
      '.thread-top{display:flex;align-items:center;justify-content:space-between;gap:8px}',
      '.thread-name{font-weight:600;font-size:14px;color:var(--text);text-overflow:ellipsis;overflow:hidden;white-space:nowrap}',
      '.thread-meta{display:inline-flex;align-items:center;gap:5px;flex-shrink:0;color:var(--muted)}',
      '.thread-unread{width:8px;height:8px;border-radius:50%;background:#0a84ff;flex-shrink:0}',
      '.thread-row.is-unread .thread-preview{color:var(--text);font-weight:500}',
      '.thread-time{font-size:11.5px;color:var(--muted);line-height:1}',
      '.thread-preview{font-size:13px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}',
      '.msgs-cta-wrap{padding:12px 16px;border-top:1px solid var(--line);background:var(--bg)}',
      '.msgs-cta-wrap .cta{width:100%;border-radius:999px;padding:11px 18px}',
      // Bottom tab bar
      '.nav{display:flex;border-top:1px solid var(--line);background:var(--bg);padding:8px 0}',
      '.nav-btn{flex:1;background:transparent;border:0;cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:4px;padding:4px 8px;font-size:12px;font-weight:500;color:var(--muted)}',
      '.nav-btn.active{color:var(--accent-fg)}',
      // Chat view header
      '.head{position:relative;background:var(--bg);color:var(--text);padding:12px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;border-bottom:1px solid var(--line)}',
      headerBgCss,
      homeCover ? '' : homeBgCss,
      '.head-menu{position:absolute;top:calc(100% + 6px);right:14px;z-index:30;width:224px;padding:6px;border-radius:18px;border:1px solid var(--field-border);background:var(--bg);box-shadow:0 18px 44px rgba(0,0,0,.38);opacity:0;visibility:hidden;pointer-events:none;transform:translate3d(0,-6px,0) scale(.92);transform-origin:calc(100% - 22px) top;backface-visibility:hidden;will-change:transform,opacity;transition:opacity .16s ease,transform .26s cubic-bezier(.22,1,.36,1),visibility 0s linear .26s}',
      '.head-menu.open{opacity:1;visibility:visible;pointer-events:auto;transform:translate3d(0,0,0) scale(1);transition:opacity .18s ease,transform .28s cubic-bezier(.22,1,.36,1),visibility 0s linear 0s}',
      '.head-menu-item{width:100%;border:0;background:transparent;color:var(--text);font-size:13.5px;font-weight:500;white-space:nowrap;padding:9px 11px;border-radius:11px;display:flex;align-items:center;gap:10px;cursor:pointer;text-align:left;transition:background .12s ease,transform .1s ease}',
      '.head-menu-item:active{transform:scale(.98)}',
      '.head-menu-item:hover{background:var(--hover)}',
      '.head-menu-item svg{color:var(--muted);flex-shrink:0}',
      '.chat-search{display:none;align-items:center;gap:6px;padding:7px 12px;background:var(--surface);border-bottom:1px solid var(--line)}',
      '.chat-search.open{display:flex;animation:ifIn .18s cubic-bezier(.32,.72,0,1)}',
      '.chat-search-in{flex:1;min-width:0;border:0;outline:none;background:transparent;color:var(--text);font-size:13px}',
      '.chat-search-in::placeholder{color:var(--muted)}',
      '.chat-search-cnt{font-size:11px;color:var(--muted);white-space:nowrap}',
      '.chat-search-btn{width:24px;height:24px;border:0;border-radius:6px;background:transparent;color:var(--muted);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;font-size:13px}',
      '.chat-search-btn:hover{background:var(--hover);color:var(--text)}',
      '.msg.search-hit{box-shadow:0 0 0 2px rgba(250,204,21,.55)!important}',
      '.msg.search-cur{box-shadow:0 0 0 2px #facc15!important}',
      '.head-left{display:flex;align-items:center;gap:10px;min-width:0}',
      '.head-info{min-width:0;display:flex;flex-direction:column;gap:2px}',
      '.title{font-weight:600;font-size:15px;line-height:1.2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text)}',
      '.status{display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--muted);line-height:1.25}',
      // One line always: with several faces beside it, a second line would make the header taller.
      '.status .dot{flex-shrink:0}',
      '.status span:last-child{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dot{width:7px;height:7px;border-radius:50%;background:#22c55e}',
      '.actions{display:flex;align-items:center;gap:2px;flex-shrink:0}',
      '.icon-btn{background:transparent;border:0;color:var(--sub);cursor:pointer;width:32px;height:32px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;transition:background .15s ease,color .15s ease}',
      '.icon-btn:hover{background:var(--hover);color:var(--text)}',
      '.log-wrap{position:relative;isolation:isolate;flex:1;min-height:0;display:flex;flex-direction:column}',
      // The chat's background: behind the messages, the typing box and the line under it.
      '.log-wrap::before{content:"";position:absolute;z-index:-1;inset:0 0 ' + (showPoweredBy ? '-40px' : '0') + ';pointer-events:none;background:var(--bg)}',
      '.log-wrap>.form{position:absolute;left:0;right:0;bottom:0;z-index:14;background:none!important}',
      '.jump-btn{position:absolute;left:50%;bottom:12px;z-index:15;width:34px;height:34px;border-radius:50%;border:1px solid var(--field-border);background:var(--bg);color:var(--text);box-shadow:0 6px 20px rgba(0,0,0,.35);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;opacity:0;visibility:hidden;pointer-events:none;transform:translateX(-50%) translateY(8px) scale(.85);transition:opacity .18s ease,transform .22s cubic-bezier(.32,.72,0,1),visibility 0s linear .22s}',
      '.jump-btn.show{opacity:1;visibility:visible;pointer-events:auto;transform:translateX(-50%) translateY(0) scale(1);transition:opacity .18s ease,transform .22s cubic-bezier(.32,.72,0,1),visibility 0s linear 0s}',
      '.jump-btn:hover{filter:brightness(1.12)}',
      '.jump-badge{position:absolute;top:-5px;right:-5px;min-width:17px;height:17px;padding:0 4px;border-radius:999px;background:#ef4444;color:#fff;font-size:10px;font-weight:700;line-height:17px;text-align:center;box-shadow:0 2px 6px rgba(0,0,0,.35);display:none}',
      '.jump-badge.show{display:inline-block}',
      '.log{flex:1;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:16px;display:flex;flex-direction:column;gap:10px;-webkit-mask-image:linear-gradient(to bottom,#000 calc(100% - var(--low,0px) - 12px),transparent calc(100% - var(--low,0px)));mask-image:linear-gradient(to bottom,#000 calc(100% - var(--low,0px) - 12px),transparent calc(100% - var(--low,0px)))}',
      '.log::-webkit-scrollbar,.emoji-body::-webkit-scrollbar{width:4px}',
      '.log::-webkit-scrollbar-button,.emoji-body::-webkit-scrollbar-button{display:none;height:0}',
      '.log::-webkit-scrollbar-track,.emoji-body::-webkit-scrollbar-track{background:transparent}',
      '.log::-webkit-scrollbar-thumb,.emoji-body::-webkit-scrollbar-thumb{background:rgba(155,155,155,.26);border-radius:999px}',
      '.subtitle{align-self:center;font-size:13px;color:var(--muted);text-align:center;margin:4px 0 8px}',
      '.msg{max-width:82%;padding:10px 14px;border-radius:16px;font-size:14px;line-height:1.45;word-wrap:break-word;animation:ifIn .22s cubic-bezier(.32,.72,0,1)}',
      '.msg-group{display:flex;flex-direction:column;align-items:flex-start;max-width:100%}',
      '.msg-group.me{align-items:flex-end}',
      '.msg-group .msg{max-width:82%}',
      '.msg-time{font-size:10.5px;color:var(--muted);margin-top:3px;padding:0 4px;line-height:1.2}',
      '.msg strong{font-weight:600}',
      '.msg.them{align-self:flex-start;background:var(--them);border:1px solid var(--them-border);border-bottom-left-radius:4px;color:var(--text)}',
      '.msg.me{align-self:flex-end;background:' + color + ';border-bottom-right-radius:4px;color:#fff}',
      '.msg p{margin:0 0 6px}.msg p:last-child{margin-bottom:0}',
      '.msg ul,.msg ol{margin:4px 0 6px;padding-left:18px}.msg ul:last-child,.msg ol:last-child{margin-bottom:0}',
      '.msg li{margin:2px 0}',
      '.msg a{color:var(--accent-fg);text-decoration:underline;word-break:break-word}',
      '.msg.me a{color:#fff}',
      '.msg code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;padding:1px 4px;border-radius:4px;background:rgba(128,128,128,.16)}',
      '.cite{display:inline-flex;align-items:center;justify-content:center;min-width:17px;height:17px;padding:0 4px;margin:0 1px;border:0;border-radius:999px;background:rgba(128,128,128,.25);background:color-mix(in srgb,var(--text) 14%,transparent);color:var(--text);font-family:inherit;font-size:10.5px;font-weight:600;line-height:1;vertical-align:1px;cursor:pointer;transition:background .15s ease,color .15s ease}',
      '.cite:hover,.cite.active{background:var(--text);color:var(--bg)}',
      '.cite-pop{position:absolute;z-index:60;max-width:260px;min-width:150px;padding:10px 12px;border-radius:12px;background:#111113;border:1px solid rgba(255,255,255,.1);color:#fff;box-shadow:0 12px 32px rgba(0,0,0,.35);text-decoration:none;display:none;flex-direction:column;gap:4px;cursor:pointer}',
      '.cite-pop.show{display:flex}',
      '.cite-pop.no-link{cursor:default}',
      '.cite-host{display:flex;align-items:center;gap:6px;font-size:12px;color:#a1a1aa;min-width:0}',
      '.cite-host svg{width:13px;height:13px;flex-shrink:0}',
      '.cite-host span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.cite-title{font-size:13.5px;font-weight:600;line-height:1.3;color:#fff}',
      '.sources{margin-top:8px;padding-top:7px;border-top:1px solid var(--them-border);display:flex;flex-wrap:wrap;align-items:center;gap:5px;font-size:11px;color:var(--muted)}',
      '.source-chip{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;background:var(--surface);border:1px solid var(--them-border);color:var(--sub);text-decoration:none;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;transition:border-color .15s ease,color .15s ease}',
      'a.source-chip:hover{color:var(--accent-fg);border-color:var(--accent-fg)}',
      '.note{align-self:center;font-size:12px;color:var(--muted);text-align:center;padding:2px 8px}',
      '@keyframes ifBounce{0%,60%,100%{transform:translateY(0);opacity:.4}30%{transform:translateY(-4px);opacity:1}}',
      '.typing{align-self:flex-start;background:var(--them);border:1px solid var(--them-border);border-radius:16px;border-bottom-left-radius:4px;padding:12px 15px;display:inline-flex;align-items:center;gap:4px;animation:ifIn .22s cubic-bezier(.32,.72,0,1)}',
      '.typing-dot{width:7px;height:7px;border-radius:50%;background:var(--muted);opacity:.45;animation:ifBounce 1.2s infinite ease-in-out}',
      '.typing-dot:nth-child(2){animation-delay:.16s}',
      // Motion: the button's colour over the growing window, a sent text on its way, fading dots
      '.morph-tint{position:absolute;inset:0;z-index:60;pointer-events:none;color:#fff}',
      '.morph-shade{position:fixed;pointer-events:none;transform-origin:0 0}',
      '.morph-icon{position:absolute;display:flex;align-items:center;justify-content:center;gap:8px;font-size:14px;font-weight:600;white-space:nowrap}',
      '.msg.opening{position:relative;animation:none}',
      '.dots-out{position:absolute;left:15px;top:0;display:flex;align-items:center;gap:4px;pointer-events:none}',
      '.typing-dot:nth-child(3){animation-delay:.32s}',
      '.form{padding:8px 10px 10px;background:var(--bg);position:relative}',
      '.composer{display:flex;flex-direction:column;gap:6px;border:1.5px solid var(--field-border);border-radius:24px;padding:12px 9px 9px 16px;background:var(--bg);transition:border-color .18s ease,box-shadow .18s ease}',
      '.composer:focus-within{border-color:rgba(17,24,39,.55);box-shadow:0 0 0 1px rgba(17,24,39,.12)}',
      ':host([data-theme=dark]) .composer:focus-within{border-color:rgba(255,255,255,.72);box-shadow:0 0 0 1px rgba(255,255,255,.16)}',
      '@media (prefers-color-scheme:dark){:host([data-theme=auto]) .composer:focus-within{border-color:rgba(255,255,255,.72);box-shadow:0 0 0 1px rgba(255,255,255,.16)}}',
      '.composer-bar{display:flex;align-items:center;justify-content:space-between;gap:8px}',
      '.composer-tools{display:flex;align-items:center;gap:2px;margin-left:-4px}',
      '.emoji-pop{position:absolute;left:12px;bottom:calc(100% + 4px);z-index:20;display:none;flex-direction:column;width:278px;max-width:calc(100vw - 44px);border-radius:16px;border:1px solid var(--field-border);background:var(--bg);box-shadow:0 16px 40px rgba(0,0,0,.35);overflow:hidden}',
      '.emoji-pop.open{display:flex}',
      '.emoji-search-wrap{display:flex;align-items:center;gap:7px;padding:9px 12px;border-bottom:1px solid var(--line);color:var(--muted)}',
      '.emoji-search{flex:1;min-width:0;border:0;outline:none;background:transparent;color:var(--text);font-size:13px}',
      '.emoji-search::placeholder{color:var(--muted)}',
      '.emoji-body{max-height:220px;overflow-y:auto;padding:8px 10px 10px;display:flex;flex-direction:column;gap:8px}',
      '.emoji-sec-title{font-size:10px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);padding:2px 4px}',
      '.emoji-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:2px}',
      '.emoji-btn{width:34px;height:34px;border:0;border-radius:8px;background:transparent;font-size:20px;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;transition:background .12s ease,transform .12s ease}',
      '.emoji-btn:hover{background:var(--hover);transform:scale(1.14)}',
      '.contact{position:relative;display:none;flex-direction:column;gap:8px;padding:12px;border-top:1px solid var(--line);background:var(--bg)}',
      '.contact.show{display:flex}.form.hide{display:none}',
      '.closed-bar{position:relative;display:none;flex-direction:column;align-items:center;gap:10px;padding:14px 16px 16px;border-top:1px solid var(--line);background:var(--bg);text-align:center}',
      '.closed-bar.show{display:flex}',
      '.end-ask .cta{width:auto;flex:1;padding:11px 14px}.end-row{display:flex;gap:8px;width:100%}',
      '.privacy{margin:0;text-align:center;font-size:11px;line-height:1.4;color:var(--muted)}',
      '.form .privacy{padding:7px 8px 0}.form .privacy.gone{display:none}',
      '.privacy a{color:var(--sub);text-decoration:underline;text-underline-offset:2px}.privacy a:hover{color:var(--text)}',
      '.closed-bar p{margin:0;font-size:13px;color:var(--sub)}',
      '.contact p{margin:0;font-size:13px;color:var(--sub)}',
      '.field{border:1px solid var(--field-border);border-radius:12px;padding:10px 12px;font-size:14px;color:var(--text);background:var(--field);width:100%}',
      '.field:focus{outline:none;border-color:var(--accent-fg)}',
      '.input{width:100%;border:0;outline:none;padding:2px 2px 2px 0;margin:0;font-size:14px;line-height:1.4;resize:none;max-height:110px;min-height:22px;color:var(--text);background:transparent}',
      '.input::placeholder,.field::placeholder{color:var(--muted)}',
      ':host([data-theme=dark]) .msg.me,:host([data-theme=dark]) .bubble,:host([data-theme=dark]) .cta{box-shadow:0 0 0 1px rgba(255,255,255,.16)}',
      '@media (prefers-color-scheme:dark){:host([data-theme=auto]) .msg.me,:host([data-theme=auto]) .bubble,:host([data-theme=auto]) .cta{box-shadow:0 0 0 1px rgba(255,255,255,.16)}}',
      '.send{border:0;border-radius:50%;width:32px;height:32px;flex-shrink:0;background:' + color + ';color:#fff;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;transition:opacity .15s ease,transform .15s cubic-bezier(.34,1.56,.64,1)}',
      ':host([data-theme=dark]) .send{background:' + darkAccent + ';color:' + (isDarkBrand ? '#111827' : '#fff') + '}',
      '@media (prefers-color-scheme:dark){:host([data-theme=auto]) .send{background:' + darkAccent + ';color:' + (isDarkBrand ? '#111827' : '#fff') + '}}',
      '.send:hover:not(:disabled){transform:scale(1.06)}',
      '.send:active:not(:disabled){transform:scale(.9)}',
      '.send:disabled{opacity:.38;cursor:default}',
      '.contact .send{width:100%;height:auto;border-radius:10px;padding:10px 14px;font-weight:600;font-size:14px}',
      // Rating, reopen, "Your tickets"
      '.rate{align-self:stretch;border:1px solid var(--them-border);background:var(--surface);border-radius:14px;padding:12px;display:flex;flex-direction:column;gap:8px;animation:ifIn .22s cubic-bezier(.32,.72,0,1)}',
      '.rate-title{font-weight:600;font-size:14px;color:var(--text)}',
      '.stars{display:flex;gap:4px}',
      '.star{background:transparent;border:0;cursor:pointer;font-size:26px;line-height:1;padding:0 2px;color:var(--field-border);transition:transform .12s ease,color .12s ease}',
      '.star.on{color:#f59e0b}',
      '.star:hover{transform:scale(1.12)}',
      '.rate .send{width:100%;height:auto;border-radius:10px;padding:9px 14px;font-weight:600;font-size:14px}',
      '.rate .send:hover:not(:disabled),.contact .send:hover:not(:disabled),.tform .send:hover:not(:disabled){transform:none;opacity:.92}',
      '.rate .send:active:not(:disabled),.contact .send:active:not(:disabled),.tform .send:active:not(:disabled){transform:scale(.99)}',
      '.cta.ghost{background:transparent;color:var(--accent-fg);border:1px solid var(--accent-fg);box-shadow:none}',
      '.cta.hidden{display:none}',
      '.my-tickets{padding:12px 18px 4px;border-bottom:1px solid var(--line)}',
      '.my-tickets:empty{display:none}',
      '.my-tickets-title{font-size:12px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin-bottom:6px}',
      '.my-ticket{width:100%;display:flex;align-items:center;gap:8px;padding:8px 0;background:transparent;border:0;border-top:1px solid var(--line);cursor:pointer;text-align:left;color:var(--text)}',
      '.my-ticket:first-of-type{border-top:0}',
      '.my-ticket-main{flex:1;min-width:0}',
      '.my-ticket-num{font-size:13px;font-weight:600}',
      '.my-ticket-sub{font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.tpill.resolved{background:rgba(59,130,246,.14);color:#2563eb}',
      '.tpill.closed{background:rgba(113,113,122,.16);color:var(--muted)}',
      // Chatbot buttons, raise-a-ticket form, ticket banner, team status
      '.choices{display:flex;flex-wrap:wrap;gap:6px;align-self:flex-start;animation:ifIn .22s cubic-bezier(.32,.72,0,1)}',
      '.choice{border:1px solid var(--accent-fg);color:var(--accent-fg);background:var(--bg);border-radius:999px;padding:7px 13px;font-size:13px;font-weight:500;cursor:pointer;transition:background .15s ease}',
      '.choice:hover{background:var(--hover)}',
      '.tform{align-self:stretch;border:1px solid var(--them-border);background:var(--surface);border-radius:14px;padding:12px;display:flex;flex-direction:column;gap:8px;animation:ifIn .22s cubic-bezier(.32,.72,0,1)}',
      '.tform-title{font-weight:600;font-size:14px;color:var(--text)}',
      '.tform-hint{font-size:12px;color:var(--muted);margin:0}',
      '.tform-err{font-size:12px;color:#ef4444;min-height:0}',
      '.tform-row{display:flex;gap:8px;align-items:center}',
      '.tform .send{flex:1;width:auto;height:auto;border-radius:10px;padding:10px 14px;font-weight:600;font-size:14px}',
      '.tform-cancel{background:transparent;border:0;color:var(--muted);font-size:13px;cursor:pointer;padding:8px}',
      '.ask-mail{align-self:flex-start;width:min(100%,290px);margin:12px 0 2px;padding:10px 12px 12px;border-radius:16px;border:1px solid var(--line);background:var(--bg);display:flex;flex-direction:column;gap:8px;animation:ifIn .22s cubic-bezier(.32,.72,0,1)}',
      '.ask-mail-top{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px;color:var(--sub)}',
      '.ask-mail-no{width:26px;height:26px;margin:-4px -6px -4px 0;border:0;border-radius:50%;background:transparent;color:var(--muted);font-size:17px;line-height:1;cursor:pointer}',
      '.ask-mail-no:hover{background:var(--hover);color:var(--text)}',
      '.ask-mail-row{display:flex;gap:6px}',
      '.ask-mail .field{flex:1;min-width:0;padding:8px 11px}',
      '@media (max-width:480px){.ask-mail .field{font-size:16px}}',  // smaller and iPhones zoom in
      '.ask-mail-save{border:0;border-radius:12px;padding:0 14px;background:var(--hover);color:var(--accent-fg);font-size:13.5px;font-weight:600;cursor:pointer}',
      '.ask-mail-save:disabled{opacity:.6}',
      '.ask-mail .tform-err:empty{display:none}',
      '.tbanner{display:none;align-items:center;gap:8px;padding:8px 14px;font-size:12px;color:var(--sub);background:var(--surface);border-bottom:1px solid var(--line)}',
      '.tbanner.show{display:flex}',
      '.tbadge{font-weight:600;color:var(--text)}',
      '.tpill{padding:1px 7px;border-radius:999px;font-size:11px;font-weight:600;background:rgba(34,197,94,.14);color:#16a34a}',
      '.tpill.pending{background:rgba(245,158,11,.16);color:#d97706}',
      '.dot.away{background:#a1a1aa}',
      '.title-row{display:flex;align-items:center;gap:6px;min-width:0}',
      '.live-dot{width:7px;height:7px;border-radius:50%;background:#22c55e;box-shadow:0 0 8px rgba(34,197,94,.7);flex-shrink:0;opacity:0;transform:scale(0);transition:opacity .25s ease,transform .3s cubic-bezier(.34,1.56,.64,1)}',
      '.live-dot.on{opacity:1;transform:scale(1)}',
      '.status-fold{display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:1fr;opacity:1;perspective:420px;transition:grid-template-rows .38s cubic-bezier(.32,.72,0,1),opacity .26s ease}',
      '.status-fold.folded{grid-template-rows:0fr;opacity:0;pointer-events:none}',
      '.status-fold-inner{overflow:hidden;min-height:0;transform-origin:top center;transform:rotateX(0deg);transition:transform .42s cubic-bezier(.32,.72,0,1)}',
      '.status-fold.folded .status-fold-inner{transform:rotateX(-85deg)}',
      '@media (prefers-reduced-motion:reduce){.status-fold,.status-fold-inner,.live-dot{transition:none!important}}',
      '.home-status{display:inline-flex;align-items:center;gap:7px;font-size:13px;color:var(--sub)}',
      '.home-status:empty{display:none}',
      '@media (max-width:480px){.bubble{width:46px;height:46px;' + pos + ':14px;bottom:calc(14px + var(--ha-lift, 0px))}.bubble.pill{width:auto;height:42px;padding:0 14px}.bubble svg{width:22px;height:22px}.panel,.panel.expanded{top:0;right:0;left:0;bottom:0;width:100%;max-width:none;height:100%;max-height:none;border-radius:0;border:0;box-shadow:none;transform-origin:bottom center;transform:translate3d(0,24px,0);padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)}.panel.open{transform:none}.expand-item{display:none}.input{font-size:16px}:host([data-open]) .bubble,:host([data-open]) .np,:host([data-open]) .unread-badge{display:none!important}}',
      '.m-close{display:none}',
      '@media (max-width:480px){.m-close{display:flex;position:absolute;top:calc(env(safe-area-inset-top) + 10px);right:10px;z-index:30;width:34px;height:34px;border:0;border-radius:50%;align-items:center;justify-content:center;cursor:pointer;background:rgba(0,0,0,.28);color:#fff;-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px)}.m-close svg{width:18px;height:18px}}',
      ':host([data-hidden]) .bubble,:host([data-hidden]) .np,:host([data-hidden]) .unread-badge{display:none!important}',
      // iMessage-style conversation (kept last so it wins over the rules above)
      ':host{--im-gray:#e9e9eb}',
      ':host([data-theme=dark]){--im-gray:#2c2c2e}',
      '@media (prefers-color-scheme:dark){:host([data-theme=auto]){--im-gray:#2c2c2e}}',
      '.log{gap:0;padding:14px 12px}',
      '.log>*{margin-top:10px}',
      '.log>.msg-group.cont{margin-top:3px}',
      '.time-sep{align-self:center;font-size:11px;font-weight:500;color:var(--muted);margin:14px 0 2px}',
      '.msg{padding:9px 14px;border-radius:19px;font-size:15px;line-height:1.38;border:0!important;box-shadow:none!important}',
      '.msg.them{background:var(--im-gray);color:var(--text);border-radius:19px}',
      '.msg.me{background:' + meBlue + ';color:#fff;border-radius:19px}',
      ':host([data-theme=dark]) .msg.me{background:' + meBlueDark + '}',
      '@media (prefers-color-scheme:dark){:host([data-theme=auto]) .msg.me{background:' + meBlueDark + '}}',
      // Single messages keep the iMessage tail; stacked groups round outer corners to 19px and inner seams to 5px.
      '.msg-group:not(.me):not(.has-next):not(.cont) .msg{border-bottom-left-radius:6px}',
      '.msg-group.me:not(.has-next):not(.cont) .msg{border-bottom-right-radius:6px}',
      '.msg-group.me.has-next .msg{border-bottom-right-radius:5px}',
      '.msg-group.me.cont .msg{border-top-right-radius:5px}',
      '.msg-group:not(.me).has-next .msg{border-bottom-left-radius:5px}',
      '.msg-group:not(.me).cont .msg{border-top-left-radius:5px}',
      '.msg-group.has-next .msg-time{display:none}',
      '.msg-time{font-size:11px;margin-top:4px;padding:0 6px}',
      // Teammate replies: name above the group, face beside the last bubble
      '.msg-author{font-size:12px;font-weight:500;color:var(--muted);margin:0 0 3px 38px}',
      '.msg-author.bot{margin-left:4px}',
      '.bot-tag{margin-left:6px;padding:1px 6px;border-radius:999px;border:1px solid var(--line);font-size:10px}',
      '.msg-row{display:flex;align-items:flex-end;gap:8px;width:100%;max-width:100%}',
      '.msg-row .msg{max-width:calc(82% - 36px);min-width:0;flex:0 1 auto}',
      '.msg-av{width:28px;height:28px;border-radius:50%;flex-shrink:0;overflow:hidden;display:flex;align-items:center;justify-content:center;background:var(--surface);border:1px solid var(--line);font-size:10.5px;font-weight:700;color:var(--text)}',
      '.msg-av img{width:100%;height:100%;object-fit:cover;display:block}',
      '.msg-group.has-next .msg-av{visibility:hidden}',
      '.msg-group.agent .msg-time{padding-left:42px}',
      '.sys-note{align-self:center;text-align:center;font-size:11.5px;color:var(--muted);margin:14px 0 2px}',
      '.msg .sources{border-top-color:rgba(128,128,128,.25)}',
      '.typing{background:var(--im-gray);border:0;border-radius:19px;border-bottom-left-radius:6px}',
      '.composer{border-radius:24px;padding:12px 9px 9px 16px;background:var(--bg)}',
      '.send{width:30px;height:30px;background:' + meBlue + ';color:#fff}',
      ':host([data-theme=dark]) .send{background:' + meBlueDark + ';color:#fff}',
      '@media (prefers-color-scheme:dark){:host([data-theme=auto]) .send{background:' + meBlueDark + ';color:#fff}}',
      '.send:disabled{opacity:1;background:var(--im-gray);color:var(--muted)}',
      '.composer:has(:placeholder-shown) .send{background:var(--im-gray)!important;color:var(--muted)!important}',
      // Images in bubbles
      '.msg-img-link{display:block}',
      '.msg-img{display:block;max-width:100%;width:230px;max-height:300px;object-fit:cover;border-radius:18px;background:var(--im-gray)}',
      '.msg-img-link+.msg-img-link{margin-top:6px}',
      '.msg .msg-img-link+*{margin-top:8px}',
      '.msg.img-only{padding:0!important;background:transparent!important;overflow:hidden;border-radius:18px}',
      '.msg.img-only .msg-img{border-radius:18px}',
      // File cards (PDF, Word, video…)
      '.msg .msg-file,.msg .msg-file *{text-decoration:none!important;color:inherit}',
      '.msg-file{display:flex;align-items:center;gap:11px;min-width:220px;max-width:270px;padding:10px 14px 10px 10px;border-radius:18px;background:var(--im-gray);color:var(--text)}',
      '.msg:not(.img-only) .msg-file{margin:-2px -5px;background:rgba(128,128,128,.16)}',
      '.msg-file+.msg-file{margin-top:6px}',
      '.msg .msg-file+*{margin-top:8px}',
      '.msg-file:hover{filter:brightness(1.08)}',
      '.msg-file-icon{width:38px;height:38px;border-radius:10px;flex-shrink:0;display:flex;align-items:center;justify-content:center;background:#ff3b30;color:#fff!important}',
      '.msg-file-info{min-width:0;display:flex;flex-direction:column;gap:1px}',
      '.msg-file-name{font-size:14px;font-weight:600;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.msg-file-sub{font-size:12px;color:var(--muted)!important}',
      // Help article cards a teammate sent: open the article inside the chat
      '.msg-article{width:100%;border:0;cursor:pointer;text-align:left;font:inherit}',
      '.msg *+.msg-article{margin-top:10px!important}',
      '.msg-article .msg-file-icon{background:' + color + '}',
      '.msg-file-desc{font-size:12.5px;color:var(--sub)!important;line-height:1.35;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;white-space:normal}',
      // Attach button and uploads
      '.attach{width:30px;height:30px;border:0;background:transparent;border-radius:50%;flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;color:var(--muted);cursor:pointer;transition:background .15s ease,color .15s ease}',
      '.attach:hover{background:var(--hover);color:var(--text)}',
      '.voice-bar{display:none;flex:1;min-width:0;align-items:center;gap:8px;margin-left:-4px}',
      '.composer.listening .voice-bar{display:flex}',
      '.composer.listening .composer-tools,.composer.listening .composer-bar>.send{display:none}',
      '.voice-wave{flex:1;min-width:0;width:0;height:30px;color:var(--text);animation:voiceOpen .32s cubic-bezier(.22,1,.36,1)}',
      '.voice-time{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}',
      '.composer.listening .voice-done{background:' + meBlue + '!important;color:#fff!important}',
      '.voice-bar .attach,.voice-bar .send{animation:voicePop .24s cubic-bezier(.34,1.4,.64,1)}',
      '@keyframes voiceOpen{from{opacity:0;clip-path:inset(0 100% 0 0)}to{opacity:1;clip-path:inset(0)}}',
      '@keyframes voicePop{from{opacity:0;transform:scale(.6)}}',
      '@media (prefers-reduced-motion:reduce){.voice-wave,.voice-bar .attach,.voice-bar .send{animation:none}}',
      '.file-input{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}',
      '.up-photo{position:relative;display:block}',
      '.up-photo .msg-img{opacity:.55}',
      '.up-ring{position:absolute;inset:0;display:flex;align-items:center;justify-content:center}',
      '.up-ring .up-arc{transition:stroke-dashoffset .15s linear}',
      '.up-track{display:block;height:4px;margin-top:6px;border-radius:99px;background:rgba(255,255,255,.25);overflow:hidden}',
      '.up-bar{display:block;height:100%;width:0;border-radius:99px;background:#fff;transition:width .15s linear}',
      '.msg-group.pending .msg-file{opacity:.85}',
      '.up-err{color:#ef4444}',
      '.up-link{border:0;background:transparent;color:var(--text);font:inherit;font-weight:600;cursor:pointer;padding:0 0 0 6px}',
      '.msg.me .msg-file{background:' + meBlue + '!important;color:#fff!important}',
      ':host([data-theme=dark]) .msg.me .msg-file{background:' + meBlueDark + '!important}',
      '.msg.me .msg-file-sub{color:rgba(255,255,255,.8)!important}',
      '.msg.me .msg-file-icon{background:#fff;color:#ff3b30!important}',
      '.msg.img-only{border-radius:18px}',
      // The last photo or file of a group gets the same tail corner as text bubbles.
      '.msg-group:not(.me):not(.has-next) .msg.img-only,.msg-group:not(.me):not(.has-next) .msg.img-only>:last-child,.msg-group:not(.me):not(.has-next) .msg.img-only>:last-child .msg-img{border-bottom-left-radius:6px}',
      '.msg-group.me:not(.has-next) .msg.img-only,.msg-group.me:not(.has-next) .msg.img-only>:last-child,.msg-group.me:not(.has-next) .msg.img-only>:last-child .msg-img{border-bottom-right-radius:6px}',
      // iMessage-style conversation list ("Messages" view)
      '.msgs-head{text-align:' + headerAlign + ';font-size:26px;font-weight:700;letter-spacing:-.02em;padding:18px 20px ' + (headerUnderline ? '12px;border-bottom:1px solid var(--line);margin-bottom:4px' : '8px;border-bottom:0') + '}',
      '.thread-row{position:relative;border-bottom:0}',
      '.thread-row+.thread-row::before{content:"";position:absolute;top:0;left:74px;right:0;border-top:1px solid var(--line)}',
      '.thread{gap:12px;padding:11px 8px 11px 18px}',
      '.thread .avatar{width:44px;height:44px}',
      '.thread-people{position:relative;width:44px;height:44px;flex-shrink:0}',
      '.thread-people .team-av{position:absolute;width:26px;height:26px;border-radius:50%;border:1px solid var(--line);background:var(--surface);color:var(--accent-fg);font-size:10px;font-weight:700;display:flex;align-items:center;justify-content:center;overflow:hidden;box-shadow:0 0 0 2px var(--bg)}',
      '.thread-people .team-av img{width:100%;height:100%;object-fit:cover;display:block}',
      '.thread-people .team-av:nth-child(1){top:0;left:0}',
      '.thread-people .team-av:nth-child(2){right:0;bottom:0}',
      '.thread-people.n3 .team-av{width:22px;height:22px;font-size:9px;box-shadow:0 0 0 1px var(--bg)}',
      '.thread-people.n3 .team-av:nth-child(1){left:11px}',
      '.thread-people.n3 .team-av:nth-child(2){right:auto;left:0}',
      '.thread-people.n3 .team-av:nth-child(3){right:0;bottom:0}',
      '.thread-name{font-size:15px}',
      '.thread-preview{font-size:14px;margin-top:3px}',
      '.thread-del{opacity:0;transition:opacity .15s ease,color .15s ease,background .15s ease}',
      '.thread-row:hover .thread-del,.thread-del:focus-visible{opacity:1}',
      '@media (hover:none){.thread-del{opacity:1}}',
      '.msgs-cta-wrap{border-top:0;padding:10px 16px 14px}',
      '.cta:not(.ghost){background:' + meBlue + ';color:#fff;box-shadow:none!important}',
      ':host([data-theme=dark]) .cta:not(.ghost){background:' + meBlueDark + ';color:#fff}',
      '@media (prefers-color-scheme:dark){:host([data-theme=auto]) .cta:not(.ghost){background:' + meBlueDark + ';color:#fff}}',
      '.cta.ghost{color:' + meBlue + ';border-color:' + meBlue + '}',
      ':host([data-theme=dark]) .cta.ghost{color:' + meBlueDark + ';border-color:' + meBlueDark + '}',
      '.nav-btn.active{color:' + meBlue + '}',
      ':host([data-theme=dark]) .nav-btn.active{color:' + meBlueDark + '}',
      '@media (prefers-color-scheme:dark){:host([data-theme=auto]) .nav-btn.active{color:' + meBlueDark + '}}',
      // iOS-style Home view
      ':host{--im-card:#f2f2f7}',
      ':host([data-theme=dark]){--im-card:#232326}',
      '@media (prefers-color-scheme:dark){:host([data-theme=auto]){--im-card:#232326}}',
      '.home-body{padding:28px 18px 18px;gap:22px}',
      '.home-body>*{flex-shrink:0}',  // a full Home scrolls; its cards are never squashed
      '.home-hero{display:flex;flex-direction:column;padding:0 4px}',
      '.home-hero .avatar{width:52px;height:52px;margin-bottom:16px}',
      '.head-avatars{display:flex;align-items:center;flex-shrink:0}',
      '.head-avatars .team-av{width:30px;height:30px;border-radius:50%;border:2px solid var(--bg);background:var(--surface);color:var(--text);font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;overflow:hidden;flex-shrink:0}',
      '.head-avatars .team-av+.team-av{margin-left:-10px}',
      // Same size and outline as one face alone, so the header doesn't move when someone joins.
      '.head-avatars.people .team-av{width:36px;height:36px;border:1px solid var(--line);color:var(--accent-fg);font-size:12px;box-shadow:0 0 0 2px var(--bg)}',
      '.head-avatars.people .team-av+.team-av{margin-left:-6px}',
      '@media (prefers-reduced-motion:no-preference){.head-avatars .joins{animation:faceJoins .32s cubic-bezier(.22,1,.36,1)}}',
      '@keyframes faceJoins{from{opacity:0;transform:translateX(-10px) scale(.7)}}',
      '.head-avatars .team-av img{width:100%;height:100%;object-fit:cover;display:block}',
      '.home-avatars{display:flex;align-items:center;margin-bottom:16px}',
      '.home-avatars .team-av{width:46px;height:46px;border-radius:50%;border:2.5px solid var(--bg);background:var(--surface);color:var(--text);font-size:14px;font-weight:700;display:flex;align-items:center;justify-content:center;overflow:hidden;flex-shrink:0;box-shadow:0 2px 8px rgba(0,0,0,.15)}',
      '.home-avatars .team-av+.team-av{margin-left:-12px}',
      '.home-avatars .team-av img{width:100%;height:100%;object-fit:cover;display:block}',
      // Online teammates: a small green dot (the circle clips the photo, not the dot)
      '.team-av.online{position:relative;overflow:visible}',
      '.team-av.online img{border-radius:50%}',
      ".team-av.online::after{content:'';position:absolute;right:-1px;bottom:-1px;width:26%;height:26%;min-width:7px;min-height:7px;border-radius:50%;background:#34c759;border:2px solid var(--bg)}",
      '.typing-row{display:flex;align-items:center;gap:8px}',
      '.typing-av{width:24px;height:24px;border-radius:50%;background:var(--surface);border:1px solid var(--line);display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;color:var(--text);overflow:hidden;flex-shrink:0}',
      '.typing-av img{width:100%;height:100%;object-fit:cover;display:block}',
      '.typing-col{align-self:flex-start;display:flex;flex-direction:column;align-items:flex-start;gap:4px;max-width:90%;animation:ifIn .22s cubic-bezier(.32,.72,0,1)}',
      '.typing-label{font-size:11px;color:var(--muted);padding-left:34px;line-height:1.1}',
      '.home-hi{margin:0;font-size:17px;font-weight:600;color:var(--muted);line-height:1.3}',
      '.home-hero{display:flex;flex-direction:column;align-items:stretch;text-align:' + headerAlign + (headerUnderlineHome ? ';border-bottom:1px solid var(--line);padding-bottom:14px' : '') + '}',
      '.home-hero .avatar{margin-bottom:14px;align-self:' + (homeLogoPosition === 'center' ? 'center' : 'flex-start') + '}',
      homeCover ? (
        // The picture runs to the window's edges; the logo sits half on it.
        (config.home_stretch === true ? '.home-body{overscroll-behavior:none;overflow-anchor:none}' : '') +  // no second bounce, no pull-to-refresh
        '.home-cover{flex-shrink:0;height:112px;margin:-28px -18px 0;overflow:hidden;background:' + coverPaint + '}' +
        '.home-cover img{display:block;width:100%;height:100%;object-fit:cover}' +
        '.home-cover+.home-hero{position:relative;margin-top:-48px}' +
        '.home-cover+.home-hero .avatar{border-color:transparent;box-shadow:0 0 0 4px var(--bg)}'
      ) : '',
      askOnHome ? (
        '.home-ask{display:block;margin:0;padding:12px 10px 10px 16px;border:1px solid transparent;border-radius:16px;background:var(--im-card);cursor:text;transition:border-color .15s ease}' +
        '.home-ask:focus-within{border-color:color-mix(in srgb,var(--accent-fg) 55%,transparent)}' +
        '.home-ask textarea{display:block;width:100%;height:44px;max-height:110px;padding:0;border:0;outline:none;resize:none;background:transparent;color:var(--text);font-size:15px;line-height:22px}' +
        '.home-ask textarea::placeholder{color:var(--muted);opacity:1}' +
        '.home-ask-foot{display:flex;align-items:center;gap:10px;margin-top:4px}' +
        '.home-ask .home-status{flex:1;min-width:0;gap:6px;font-size:12.5px;line-height:1.3;color:var(--muted)}' +
        '.home-ask .dot{width:6px;height:6px;flex-shrink:0}' +
        '.home-ask .send{margin-left:auto}' +
        '.home-ask .send:disabled{background:rgba(125,125,135,.2)}' +
        '@media (max-width:480px){.home-ask textarea{font-size:16px}}'  // smaller and iPhones zoom in
      ) : '',
      news ? (
        '.nav-ic{position:relative;display:flex}' +
        '.nav-ic i{position:absolute;top:-3px;right:-5px;width:8px;height:8px;border-radius:50%;background:#ff3b30;box-shadow:0 0 0 2px var(--bg);opacity:0;transform:scale(.4);transition:opacity .2s ease,transform .2s ease}' +
        '.nav-btn.fresh .nav-ic i{opacity:1;transform:none}' +
        '.home-news{display:flex;align-items:center;gap:12px;width:100%;padding:12px 14px;border:0;text-align:left;color:var(--text);cursor:pointer;transition:background .15s ease}' +
        '.home-news:hover{background:color-mix(in srgb,var(--im-card) 92%,var(--text))}' +
        '.home-news .home-row-title{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}' +
        '.news-thumb{width:48px;height:48px;border-radius:10px;object-fit:cover;flex-shrink:0;background:var(--hover)}' +
        '.help-body.news-body{padding:10px 18px 18px;display:flex;flex-direction:column;gap:14px;scrollbar-width:none}' +
        '.news-body>*{flex-shrink:0}' +
        '.news-card{background:var(--im-card);border-radius:18px;overflow:hidden}' +
        '.news-open{display:block;width:100%;padding:0;border:0;background:transparent;text-align:left;color:var(--text);cursor:pointer}' +
        '.news-pic{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;background:var(--hover)}' +
        '.news-words{display:block;padding:14px 16px 2px}' +
        '.news-meta{display:flex;align-items:center;gap:8px;margin-bottom:6px;font-size:12px;color:var(--muted)}' +
        '.news-tag{--tag:var(--accent-fg);padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;color:color-mix(in oklab,var(--tag) 78%,var(--text));background:color-mix(in srgb,var(--tag) 16%,transparent)}' +
        '.news-title{display:block;font-size:16px;font-weight:650;line-height:1.3;letter-spacing:-.01em}' +
        '.news-sum{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin-top:4px;font-size:13.5px;line-height:1.45;color:var(--muted)}' +
        '.news-card.compact.has-pic .news-open{display:flex;flex-direction:row-reverse;align-items:flex-start;padding:14px 14px 0 0}' +
        '.news-card.compact.has-pic .news-words{flex:1;min-width:0;padding-top:0}' +
        '.news-card.compact .news-pic{width:76px;height:76px;aspect-ratio:auto;border-radius:12px;flex-shrink:0}' +
        '.news-card.text{background:transparent;border-radius:0;border-bottom:1px solid var(--line)}' +
        '.news-card.text .news-words{padding:4px 2px 0}' +
        '.news-card.text .news-reacts{padding:10px 0 14px}' +
        '.news-reacts{display:flex;flex-wrap:wrap;gap:6px;padding:10px 14px 14px}' +
        '.news-reacts:empty{display:none}' +
        '.news-react{display:inline-flex;align-items:center;gap:5px;min-width:36px;height:30px;padding:0 9px;justify-content:center;border:1px solid transparent;border-radius:999px;background:var(--hover);color:var(--sub);font-size:15px;line-height:1;cursor:pointer;transition:background .15s ease,border-color .15s ease}' +
        '.news-react span{display:inline-block}' +
        '.news-react b{font-size:12px;font-weight:600;font-variant-numeric:tabular-nums}' +
        '.news-react b:empty{display:none}' +
        '.news-react.on{border-color:color-mix(in srgb,var(--accent-fg) 55%,transparent);background:color-mix(in srgb,var(--accent-fg) 14%,transparent);color:var(--text)}' +
        '.news-older{align-self:center;padding:8px 18px;border:1px solid var(--field-border);border-radius:999px;background:transparent;color:var(--text);font-size:13px;font-weight:500;cursor:pointer}' +
        '.help-art img.news-hero{display:block;width:100%;margin:10px 0 16px;border-radius:14px}' +
        '.help-art a.news-cta{display:block;margin:18px 0 4px;padding:12px 18px;border-radius:14px;text-align:center;font-weight:600;text-decoration:none;background:' + meBlue + ';color:' + (isDarkHex(meBlue) ? '#fff' : '#111827') + '}' +
        '.news-foot{margin:8px 22px 0;padding:16px 0 20px;border-top:1px solid var(--line);display:flex;flex-direction:column;align-items:center;gap:12px}' +
        '.news-foot .news-reacts{padding:0;justify-content:center}' +
        '.news-ask{border:0;background:transparent;color:var(--accent-fg);font-size:13.5px;font-weight:500;cursor:pointer}' +
        '@media (hover:hover){.news-react:not(.on):hover{background:color-mix(in srgb,var(--text) 12%,transparent)}.news-ask:hover{text-decoration:underline}}'
      ) : '',
      helpIcons ? (
        '.help-icon{width:36px;height:36px;border-radius:10px;display:flex;align-items:center;justify-content:center;flex-shrink:0;color:var(--accent-fg);background:color-mix(in srgb,var(--accent-fg) 13%,transparent)}' +
        '.help-icon svg{width:18px;height:18px}' +
        '.help-icon+.help-row-main .help-row-sub{-webkit-line-clamp:1}'
      ) : '',
      homeHeadlineColor ? '.home-hi{color:' + homeHeadlineColor + '!important}' : '',
      homeSubtitleColor ? '.home-title{color:' + homeSubtitleColor + '!important}' : '',
      '.home-title{margin:2px 0 0;font-size:30px;font-weight:700;letter-spacing:-.025em;line-height:1.15;color:var(--text)}',
      '.home-card{background:var(--im-card);border-radius:16px;overflow:hidden}',
      '.home-help .home-search{border:0;border-radius:0;box-shadow:none;background:transparent;padding:14px 16px}',
      '.home-help .home-search+.home-art{border-top:1px solid var(--line)}',
      '.home-help-label{margin:0;padding:12px 16px 2px;font-size:12px;font-weight:600;color:var(--muted)}',
      '.home-art{display:flex;align-items:center;gap:10px;width:100%;padding:11px 16px;background:transparent;border:0;cursor:pointer;text-align:left;color:var(--text);font:inherit;font-size:14px;line-height:1.35;transition:background .15s ease}',
      '.home-art:hover{background:var(--hover)}',
      '.home-art span{flex:1;min-width:0}',
      '.home-art .home-chev{flex:0 0 auto}',
      '.home-row{position:relative;display:flex;align-items:center;gap:12px;width:100%;padding:12px 14px;background:transparent;border:0;cursor:pointer;text-align:left;color:var(--text);font:inherit;text-decoration:none;box-sizing:border-box;transition:background .15s ease}',
      '.home-row:hover{background:var(--hover)}',
      '.home-row:active{background:var(--hover)}',
      '.home-row+.home-row::before{content:"";position:absolute;top:0;left:58px;right:0;border-top:1px solid var(--line)}',
      '.home-icon{width:32px;height:32px;border-radius:9px;display:flex;align-items:center;justify-content:center;flex-shrink:0;color:#fff;background:' + meBlue + '}',
      ':host([data-theme=dark]) .home-icon{background:' + meBlueDark + '}',
      '@media (prefers-color-scheme:dark){:host([data-theme=auto]) .home-icon{background:' + meBlueDark + '}}',
      '.home-icon.alt{background:#8e8e93!important}',
      '.home-icon.link-tile{background:rgba(125,125,135,.18)!important;color:var(--text)}',
      ':host([data-theme=dark]) .home-icon.link-tile{background:rgba(255,255,255,.1)!important}',
      '.home-icon svg{width:17px;height:17px}',
      '.home-row-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}',
      '.home-row-title{font-size:15px;font-weight:600;line-height:1.25}',
      '.home-row-sub,.home-row .home-status{font-size:12.5px;color:var(--muted);line-height:1.3}',
      '.home-row .home-status{gap:5px}',
      '.home-row .dot{width:6px;height:6px}',
      '.home-chev{font-size:22px;line-height:1;color:var(--muted);opacity:.55;flex-shrink:0}',
      '.home-prompts{display:flex;flex-wrap:wrap;gap:8px}',
      '.home-prompt{border:1px solid var(--line);background:var(--im-card);color:var(--text);border-radius:999px;padding:8px 14px;font-size:13px;font-weight:500;cursor:pointer;transition:background .15s ease,border-color .15s ease,transform .1s ease}',
      '.home-prompt:hover{background:var(--hover);border-color:var(--accent-fg)}',
      '.home-prompt:active{transform:scale(.97)}',
      fontStack(fontFamilyKey) ? '*{font-family:' + fontStack(fontFamilyKey) + '}' : '',
      headingFontKey && fontStack(headingFontKey) ? '.home-title,.home-hi,.title,.rate-title,.tform-title,.msgs-head{font-family:' + fontStack(headingFontKey) + '}' : '',
      textSize === 'small' ? '.msg{font-size:13px}.input{font-size:13px}' :
      textSize === 'large' ? '.msg{font-size:16.5px;line-height:1.45}.input{font-size:16px}' : '',
      chatWallpaper === 'dots' ? (
        '.log-wrap::before{background-color:var(--bg);background-image:radial-gradient(rgba(128,128,128,.22) 1px,transparent 1px);background-size:16px 16px}' +
        ':host([data-theme=dark]) .log-wrap::before{background-image:radial-gradient(rgba(255,255,255,.11) 1px,transparent 1px)}' +
        '@media (prefers-color-scheme:dark){:host([data-theme=auto]) .log-wrap::before{background-image:radial-gradient(rgba(255,255,255,.11) 1px,transparent 1px)}}'
      ) : chatWallpaper === 'grid' ? (
        '.log-wrap::before{background-color:var(--bg);background-image:linear-gradient(to right,rgba(128,128,128,.12) 1px,transparent 1px),linear-gradient(to bottom,rgba(128,128,128,.12) 1px,transparent 1px);background-size:22px 22px}' +
        ':host([data-theme=dark]) .log-wrap::before{background-image:linear-gradient(to right,rgba(255,255,255,.06) 1px,transparent 1px),linear-gradient(to bottom,rgba(255,255,255,.06) 1px,transparent 1px)}' +
        '@media (prefers-color-scheme:dark){:host([data-theme=auto]) .log-wrap::before{background-image:linear-gradient(to right,rgba(255,255,255,.06) 1px,transparent 1px),linear-gradient(to bottom,rgba(255,255,255,.06) 1px,transparent 1px)}}'
      ) : chatWallpaper === 'waves' ? (
        '.log-wrap::before{background-color:var(--bg);background-image:repeating-linear-gradient(-45deg,rgba(128,128,128,.07) 0,rgba(128,128,128,.07) 2px,transparent 2px,transparent 14px)}' +
        ':host([data-theme=dark]) .log-wrap::before{background-image:repeating-linear-gradient(-45deg,rgba(255,255,255,.045) 0,rgba(255,255,255,.045) 2px,transparent 2px,transparent 14px)}' +
        '@media (prefers-color-scheme:dark){:host([data-theme=auto]) .log-wrap::before{background-image:repeating-linear-gradient(-45deg,rgba(255,255,255,.045) 0,rgba(255,255,255,.045) 2px,transparent 2px,transparent 14px)}}'
      ) : chatWallpaper === 'mesh' ? (
        '.log-wrap::before{background-color:var(--bg);background-image:radial-gradient(90% 55% at 10% 0%,color-mix(in srgb,' + color + ' 16%,transparent),transparent 70%),radial-gradient(80% 55% at 95% 100%,color-mix(in srgb,' + color + ' 14%,transparent),transparent 70%)}'
      ) : doodle ? (
        // --bg is what the reply box fades into, so it takes the wallpaper's colour too.
        '.log-wrap{--bg:' + doodle[3] + '}' + inDark('.log-wrap', '--bg:#0a0a0a') +
        '.log-wrap::before{background:var(--bg) ' + doodleUrl(doodle[4]) + ' 0 0/540px 540px}' +
        inDark('.log-wrap::before', 'background-image:' + doodleUrl(doodle[1])) +
        '.msg.them{background:#fff}' + inDark('.msg.them', 'background:#242626') +
        // Unless the brand picked its own colour for the visitor's bubbles.
        (visitorBubbleColor ? '' : meRules(doodle[2], inLight) + meRules(doodle[0], inDark))
      ) : '',
      bubbleStyle === 'compact' ? (
        '.msg{padding:7px 12px;border-radius:12px;font-size:14px}' +
        '.msg.them,.msg.me{border-radius:12px}' +
        '.msg-group:not(.me):not(.has-next):not(.cont) .msg{border-bottom-left-radius:4px}' +
        '.msg-group.me:not(.has-next):not(.cont) .msg{border-bottom-right-radius:4px}' +
        '.msg-group.me.has-next .msg{border-bottom-right-radius:4px}' +
        '.msg-group.me.cont .msg{border-top-right-radius:4px}' +
        '.msg-group:not(.me).has-next .msg{border-bottom-left-radius:4px}' +
        '.msg-group:not(.me).cont .msg{border-top-left-radius:4px}'
      ) : bubbleStyle === 'pill' ? (
        '.msg{padding:10px 16px;border-radius:22px}' +
        '.msg.them,.msg.me{border-radius:22px}' +
        '.msg-group:not(.me):not(.has-next):not(.cont) .msg{border-bottom-left-radius:8px}' +
        '.msg-group.me:not(.has-next):not(.cont) .msg{border-bottom-right-radius:8px}' +
        '.msg-group.me.has-next .msg{border-bottom-right-radius:6px}' +
        '.msg-group.me.cont .msg{border-top-right-radius:6px}' +
        '.msg-group:not(.me).has-next .msg{border-bottom-left-radius:6px}' +
        '.msg-group:not(.me).cont .msg{border-top-left-radius:6px}'
      ) : '',
      visitorBubbleColor ? (
        '.msg.me,:host([data-theme=dark]) .msg.me{background:' + visitorBubbleColor + '!important;color:' + (isDarkHex(visitorBubbleColor) ? '#fff' : '#111827') + '!important}' +
        '@media (prefers-color-scheme:dark){:host([data-theme=auto]) .msg.me{background:' + visitorBubbleColor + '!important;color:' + (isDarkHex(visitorBubbleColor) ? '#fff' : '#111827') + '!important}}'
      ) : '',
      botBubbleColor ? (
        '.msg.them{background:' + botBubbleColor + '!important;color:' + (isDarkHex(botBubbleColor) ? '#fff' : '#111827') + '!important}'
      ) : '',
      '.powered-by{position:relative;flex-shrink:0;padding:2px 12px 8px;text-align:center;font-size:11px;color:var(--muted);background:var(--bg)}',
      '.view.active:has(.log-wrap)~.powered-by{background:none}',
      '.powered-by a{color:var(--sub);text-decoration:none;font-weight:500}',
      '.powered-by a:hover{text-decoration:underline;color:var(--text)}',
      '@media (prefers-reduced-motion:reduce){.panel,.panel.open,.bubble,.bubble svg,.view.active,.msg,.typing,.typing-row,.typing-dot{transition:none!important;animation:none!important}}',
    ].join('');
    root.appendChild(style);

    var CHAT_ICON =
      '<svg width="28" height="28" viewBox="0 0 64 64" fill="none" aria-hidden="true">' +
      '<circle cx="32" cy="11" r="4.5" fill="currentColor"/>' +
      '<rect x="30.5" y="14" width="3" height="8" rx="1.5" fill="currentColor"/>' +
      '<rect x="12" y="22" width="40" height="30" rx="10" stroke="currentColor" stroke-width="4.5"/>' +
      '<rect x="22" y="31" width="6.5" height="11" rx="3.25" fill="currentColor"/>' +
      '<rect x="35.5" y="31" width="6.5" height="11" rx="3.25" fill="currentColor"/>' +
      '<rect x="5" y="32" width="4" height="11" rx="2" fill="currentColor"/>' +
      '<rect x="55" y="32" width="4" height="11" rx="2" fill="currentColor"/>' +
      '</svg>';
    var CHEVRON_ICON =
      '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';
    var EXPAND_ICON =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
    var COLLAPSE_ICON =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
    var BACK_ICON =
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>';
    var SEND_ICON =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>';
    var HOME_ICON =
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>';
    var MSGS_ICON =
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
    var TICKETS_ICON =
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M13 5v2"/><path d="M13 17v2"/><path d="M13 11v2"/></svg>';
    var UPDATE_ICONS = {
      megaphone: '<path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>',
      sparkles: '<path d="M12 3l1.9 5.6a2 2 0 0 0 1.3 1.3L21 12l-5.8 2.1a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.6a2 2 0 0 0-1.3-1.3L3 12l5.8-2.1a2 2 0 0 0 1.3-1.3z"/>',
      bell: '<path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/><path d="M3.3 15.3A1 1 0 0 0 4 17h16a1 1 0 0 0 .7-1.7C19.4 14 18 12.6 18 8A6 6 0 0 0 6 8c0 4.6-1.4 6-2.7 7.3"/>',
      gift: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7M7.5 8a2.5 2.5 0 0 1 0-5C11 3 12 8 12 8s1-5 4.5-5a2.5 2.5 0 0 1 0 5"/>',
      star: '<path d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5-5.9-3.1-5.9 3.1 1.2-6.5L2.5 9.4l6.6-.9z"/>'
    };
    var newsIcon = news ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (UPDATE_ICONS[news.icon] || UPDATE_ICONS.megaphone) + '</svg>' : '';
    var newsDots = [];
    var HELP_ICON =
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
    var SEARCH_ICON =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';
    var SPARK_ICON =
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2L12 2z"/></svg>';
    var CLIP_ICON =
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>';
    var SMILE_ICON =
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>';
    var MIC_ICON =
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/></svg>';
    var SEARCH_ICON =
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';
    var MORE_ICON =
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';
    var CLOSE_ICON =
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
    var END_ICON =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-12 7.6L3 21l1.9-5.7A8.4 8.4 0 1 1 21 11.5z"/><path d="m10 9 5 5m0-5-5 5"/></svg>';
    var DOWNLOAD_ICON =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
    var FILE_ICON =
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>';
    var TRASH_ICON =
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';

    var bubble = el('button', 'bubble');
    bubble.setAttribute('aria-label', 'Open chat');
    function renderBubbleContent(open) {
      bubble.classList.toggle('is-open', open);
      bubble.classList.toggle('pill', !open && launcherStyle === 'pill');
      bubble.innerHTML = '';
      if (open) {
        bubble.innerHTML = CHEVRON_ICON;
        return;
      }
      var customLauncherLogo = config.launcher_logo_url || config.avatar_url;
      if (launcherIcon === 'logo' && customLauncherLogo) {
        var img = el('img', 'bubble-logo');
        img.src = customLauncherLogo;
        img.alt = '';
        bubble.appendChild(img);
      } else {
        var iconHtml = CHAT_ICON;
        if (launcherIcon === 'chat') {
          iconHtml = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
        } else if (launcherIcon === 'sparkles') {
          iconHtml = '<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2L12 2z"/></svg>';
        }
        bubble.innerHTML = iconHtml;
      }
      if (launcherStyle === 'pill' && launcherLabel) {
        bubble.appendChild(el('span', null, launcherLabel));
      }
    }
    renderBubbleContent(false);

    var panel = el('div', 'panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', config.title);

    function makeAvatar() {
      var box = el('div', 'avatar');
      if (config.avatar_url) {
        var img = el('img', 'avatar-img');
        img.src = config.avatar_url;
        img.alt = '';
        img.onerror = function () { box.innerHTML = SPARK_ICON; };
        box.appendChild(img);
      } else {
        box.innerHTML = SPARK_ICON;
      }
      return box;
    }

    var ticketNavBtns = [];
    var helpOn = config.help_tab === true && config.help_articles !== false;
    function setTicketsTabVisible(show) {
      ticketNavBtns.forEach(function (btn) { btn.style.display = show ? '' : 'none'; });
    }
    function makeNav(activeTab) {
      var nav = el('div', 'nav');
      var hBtn = el('button', 'nav-btn' + (activeTab === 'home' ? ' active' : ''));
      hBtn.type = 'button';
      hBtn.innerHTML = HOME_ICON + '<span>Home</span>';
      hBtn.addEventListener('click', function () { setView('home'); });
      var mBtn = el('button', 'nav-btn' + (activeTab === 'messages' ? ' active' : ''));
      mBtn.type = 'button';
      mBtn.innerHTML = MSGS_ICON + '<span>Messages</span>';
      mBtn.addEventListener('click', function () { setView('messages'); });
      var tBtn = el('button', 'nav-btn' + (activeTab === 'tickets' ? ' active' : ''));
      tBtn.type = 'button';
      tBtn.innerHTML = TICKETS_ICON + '<span>Tickets</span>';
      tBtn.style.display = 'none';
      tBtn.addEventListener('click', function () { setView('tickets'); });
      ticketNavBtns.push(tBtn);
      nav.appendChild(hBtn);
      nav.appendChild(mBtn);
      if (helpOn) {
        var helpBtn = el('button', 'nav-btn' + (activeTab === 'help' ? ' active' : ''));
        helpBtn.type = 'button';
        helpBtn.innerHTML = HELP_ICON + '<span>Help</span>';
        helpBtn.addEventListener('click', function () { setView('help'); });
        nav.appendChild(helpBtn);
      }
      if (news) {
        var newsBtn = el('button', 'nav-btn' + (activeTab === 'updates' ? ' active' : ''));
        newsBtn.type = 'button';
        newsBtn.innerHTML = '<span class="nav-ic">' + newsIcon + '<i></i></span><span></span>';
        newsBtn.lastChild.textContent = news.name;
        newsBtn.addEventListener('click', function () { setView('updates'); });
        newsDots.push(newsBtn);
        nav.appendChild(newsBtn);
      }
      nav.appendChild(tBtn);
      return nav;
    }

    // 1. Home View
    var homeView = el('div', 'view active');
    var homeBody = el('div', 'home-body');
    var homeHero = el('div', 'home-hero');
    var teamAvatars = Array.isArray(config.team_avatars) ? config.team_avatars.slice(0, 3) : [];
    state.replyTime = typeof config.reply_time === 'string' ? config.reply_time : null;
    function formatHomeHeadline() {
      var rawName = state.user && state.user.name ? String(state.user.name).trim() : '';
      var firstName = rawName ? rawName.split(/\s+/)[0] : '';
      if (homeHeadline.indexOf('{name}') !== -1) {
        return homeHeadline.replace(/\{name\}/g, firstName || 'there');
      }
      if (firstName && /^hi\s+there\b/i.test(homeHeadline)) {
        return homeHeadline.replace(/^(hi\s+)there\b/i, '$1' + firstName);
      }
      return homeHeadline;
    }
    var homeHiEl = el('p', 'home-hi', formatHomeHeadline());
    function renderHomeHeadline() {
      homeHiEl.textContent = formatHomeHeadline();
    }
    homeHero.appendChild(makeAvatar());
    homeHero.appendChild(homeHiEl);
    homeHero.appendChild(el('p', 'home-title', homeSubtitle));
    // iOS-style grouped card: one row per action, with an icon tile and a chevron.
    var homeStatus = el('div', 'home-status');
    function homeRow(iconClass, title, sub, onClick) {
      var row = el('button', 'home-row');
      row.type = 'button';
      var icon = el('span', 'home-icon' + (iconClass ? ' ' + iconClass : ''));
      icon.innerHTML = MSGS_ICON;
      var main = el('span', 'home-row-main');
      main.appendChild(el('span', 'home-row-title', title));
      main.appendChild(sub);
      row.appendChild(icon);
      row.appendChild(main);
      row.appendChild(el('span', 'home-chev', '›'));
      row.addEventListener('click', onClick);
      return row;
    }
    var homeCard = el('div', 'home-card');
    var homeAsk = null;
    if (askOnHome) {
      // Type the question right here: the chat opens with it already sent.
      homeAsk = el('form', 'home-ask');
      var askBox = el('textarea');
      askBox.rows = 2;
      askBox.maxLength = 1000;
      askBox.placeholder = inputPlaceholder;
      askBox.setAttribute('aria-label', 'Ask a question');
      var askSend = el('button', 'send');
      askSend.type = 'submit';
      askSend.disabled = true;
      askSend.setAttribute('aria-label', 'Send question');
      askSend.innerHTML = SEND_ICON;
      var askFoot = el('div', 'home-ask-foot');
      askFoot.appendChild(homeStatus);
      askFoot.appendChild(askSend);
      homeAsk.appendChild(askBox);
      homeAsk.appendChild(askFoot);
      var askFit = function () {
        askBox.style.height = 'auto';
        askBox.style.height = Math.max(44, Math.min(askBox.scrollHeight, 110)) + 'px';
        askSend.disabled = !askBox.value.trim();
      };
      askBox.addEventListener('input', askFit);
      askBox.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); homeAsk.requestSubmit(); }
      });
      homeAsk.addEventListener('click', function (e) { if (!askSend.contains(e.target)) askBox.focus(); });
      homeAsk.addEventListener('submit', function (e) {
        e.preventDefault();
        var text = askBox.value.trim();
        if (!text) return;
        askBox.value = '';
        askBox.style.height = '';
        askSend.disabled = true;
        askFromHome(text);
      });
    } else {
      homeCard.appendChild(homeRow('', 'Send us a message', homeStatus, function () { setView('chat'); }));
    }
    homeCard.appendChild(
      homeRow('alt', 'Your conversations', el('span', 'home-row-sub', 'See your past chats and tickets'), function () {
        setView('messages');
      }),
    );
    var coverImg = null;
    if (homeCover) {
      var cover = el('div', 'home-cover');
      if (coverUrl) {
        coverImg = el('img');
        coverImg.alt = '';
        coverImg.style.display = 'none';  // the colour shows until the picture is there
        coverImg.onload = function () { coverImg.style.display = ''; };
        cover.appendChild(coverImg);
      }
      homeBody.appendChild(cover);
    }
    if (homeCover && config.home_stretch === true) stretchCover(cover);
    // Pulled down past the top (wheel, trackpad or finger), the cover grows like a rubber band and
    // everything under it moves along; let go and it springs back.
    function stretchCover(box) {
      var REST = 112;
      var MOST = 130;  // it gets harder to pull and never quite reaches this
      var pull = 0;    // how far the hand has pulled
      var now = 0;
      var speed = 0;
      var frame = 0;
      var last = 0;
      function stretched(by) { return MOST * (1 - 1 / (by * 0.6 / MOST + 1)); }
      function pullFor(size) { return MOST / 0.6 * (1 / (1 - Math.min(size, MOST * 0.95) / MOST) - 1); }
      function step(t) {
        var dt = Math.min(0.032, last ? (t - last) / 1000 : 0.016);
        last = t;
        var held = Boolean(finger && finger.on);
        if (held) {
          // Under a finger it follows closely (evened out, as screens draw more often than fingers
          // are read), and remembers how fast for when it lets go.
          var by = (stretched(pull) - now) * (1 - Math.exp(-dt / 0.014));
          if (dt > 0.001) speed += (by / dt - speed) * 0.4;
          now += by;
        } else {
          // A wheel or trackpad never says "let go": what was pulled runs out by itself.
          if (t > holdUntil) pull *= Math.exp(-dt / 0.065);
          if (pull < 0.5) pull = 0;
          var goal = stretched(pull);
          // Small steps keep the spring steady on slow screens.
          for (var i = 0; i < 4; i++) {
            speed += ((goal - now) * 210 - speed * 27) * dt / 4;
            now += speed * dt / 4;
          }
          if (!pull && Math.abs(now) < 0.3 && Math.abs(speed) < 6) {
            now = speed = last = frame = 0;
            box.style.height = '';
            return;
          }
        }
        box.style.height = (REST + now).toFixed(1) + 'px';
        frame = requestAnimationFrame(step);
      }
      function start() { if (!frame) { last = 0; frame = requestAnimationFrame(step); } }
      function atTop() { return homeBody.scrollTop < 1; }
      // A long question being typed scrolls by itself first.
      function ownScroll(e) {
        var t = e.target;
        return Boolean(t && t.tagName === 'TEXTAREA' && t.scrollHeight > t.clientHeight + 1);
      }

      var holdUntil = 0;
      var wheelAt = 0;
      var strongest = 0;
      homeBody.addEventListener('wheel', function (e) {
        if (e.ctrlKey || !canMove() || !atTop() || ownScroll(e)) return;
        var by = -e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 300 : 1);
        if (by <= 0 && pull <= 0) return;  // an ordinary scroll down
        if (e.cancelable) e.preventDefault();
        else if (by < 0) { pull = 0; return; }  // the page is already scrolling down
        var t = performance.now();
        var gap = t - wheelAt;
        wheelAt = t;
        if (by < 0) { pull = Math.max(0, pull + by); return; }
        if (gap > 200) strongest = 0;
        strongest = Math.max(strongest * Math.exp(-gap / 1000), by);
        // One click of a mouse wheel is a big step on its own: wait for the next one, or the cover
        // would jump in and out between clicks. A trackpad sends a stream instead, and glides on
        // after the fingers have left: a steady push holds it, a fading one counts less and less.
        if (e.deltaMode === 1 || (by >= 50 && gap > 30)) holdUntil = t + 200;
        else if (by > strongest * 0.7) holdUntil = Math.max(holdUntil, t + 60);
        else by *= by / strongest;
        pull = Math.min(600, pull + by);
        start();
      }, { passive: false });

      var finger = null;
      var touchedAt = 0;
      homeBody.addEventListener('touchstart', function (e) {
        letGo();
        if (e.touches.length !== 1 || !canMove() || ownScroll(e)) return;
        var y = e.touches[0].clientY;
        // Caught while it springs back: it stays under the finger, right where it is.
        finger = { x: e.touches[0].clientX, y: y, last: y, on: now > 4 && atTop() };
        if (finger.on) { pull = pullFor(now); finger.y = y - pull; speed = 0; start(); }
      }, { passive: true });
      homeBody.addEventListener('touchmove', function (e) {
        if (!finger) return;
        if (e.touches.length !== 1) { letGo(); return; }
        var y = e.touches[0].clientY;
        var down = y - finger.last;
        if (!finger.on) {
          // It can begin halfway: a finger that scrolls up to the top and keeps going.
          if (!finger.moved && Math.abs(e.touches[0].clientX - finger.x) > Math.abs(y - finger.y)) { finger = null; return; }
          if (down) finger.moved = true;
          if (down > 0 && atTop()) {
            finger.on = true;
            finger.y = finger.last;
          }
          finger.last = y;
          if (!finger.on) return;
        }
        finger.last = y;
        touchedAt = 0;
        pull = Math.max(0, y - finger.y);
        if (e.cancelable) {
          e.preventDefault();
          finger.ours = true;
        }
        // Pushed back up past where it began: the page scrolls again, by hand if we stopped it.
        if (y < finger.y) {
          if (finger.ours) homeBody.scrollTop = finger.y - y;
          else { finger.on = false; now = speed = 0; box.style.height = ''; }
        } else if (homeBody.scrollTop) homeBody.scrollTop = 0;
        start();
      }, { passive: false });
      function letGo() {
        if (finger && finger.on) {
          speed = Math.max(-2500, Math.min(1500, speed));
          pull = 0;
        }
        finger = null;
        touchedAt = performance.now();
      }
      homeBody.addEventListener('touchend', letGo, { passive: true });
      homeBody.addEventListener('touchcancel', letGo, { passive: true });

      // A flick that glides up into the top gives it a small bump, as strong as the flick.
      var from = { top: 0, at: 0, speed: 0 };
      homeBody.addEventListener('scroll', function () {
        var t = performance.now();
        var top = homeBody.scrollTop;
        var gap = t - from.at;
        var was = from.speed;
        if (gap > 120) was = 0;
        var v = gap > 0 && gap <= 120 ? (from.top - top) / gap * 1000 : 0;
        if (top < 1 && from.top >= 1 && !finger && touchedAt && t - touchedAt < 2500 && canMove()) {
          speed = Math.min(1500, Math.max(v, was) * 0.7);
          touchedAt = 0;
          if (speed > 120) start();
          else speed = 0;
        }
        from = { top: top, at: t, speed: v };
      }, { passive: true });
    }
    // The picture is only fetched once the chat is opened, so it never slows the website down.
    function loadCover() {
      if (newsThumb && !newsThumb.src) newsThumb.src = news.latest.image_url;
      if (coverImg && !coverImg.src) coverImg.src = coverUrl;
    }
    homeBody.appendChild(homeHero);
    if (homeAsk) homeBody.appendChild(homeAsk);
    homeBody.appendChild(homeCard);
    // Help on Home: the search box (with the Help tab) and suggested articles, like Intercom.
    var suggestedCfg = config.suggested_articles && typeof config.suggested_articles === 'object' ? config.suggested_articles : null;
    var homeHelp = el('div', 'home-card home-help');
    var homeArts = el('div', '');
    function pickSuggested() {
      if (!suggestedCfg) return [];
      var rules = Array.isArray(suggestedCfg.rules) ? suggestedCfg.rules : [];
      if (script.getAttribute('data-preview') !== '1') {
        for (var i = 0; i < rules.length; i++) {
          var rule = String(rules[i].page || '').trim().toLowerCase();
          if (rule && pageMatches(rule) && Array.isArray(rules[i].articles) && rules[i].articles.length) return rules[i].articles;
        }
      }
      return Array.isArray(suggestedCfg.articles) ? suggestedCfg.articles : [];
    }
    function renderSuggested() {
      var list = pickSuggested().slice(0, 5);
      homeArts.textContent = '';
      if (list.length && !helpOn) homeArts.appendChild(el('p', 'home-help-label', 'Suggested articles'));
      list.forEach(function (a) {
        var row = el('button', 'home-art');
        row.type = 'button';
        row.appendChild(el('span', '', a.title || 'Article'));
        row.appendChild(el('span', 'home-chev', '›'));
        row.addEventListener('click', function () { openArticle(Number(a.id), a.title); });
        homeArts.appendChild(row);
      });
      homeHelp.style.display = helpOn || list.length ? '' : 'none';
    }
    if (helpOn) {
      var homeSearch = el('button', 'home-search');
      homeSearch.type = 'button';
      homeSearch.innerHTML = '<span></span>' + SEARCH_ICON;
      homeSearch.firstChild.textContent = 'Search for help';
      homeSearch.addEventListener('click', function () {
        setView('help');
        showHelpHome();
        setTimeout(function () { helpInput.focus(); }, 30);
      });
      homeHelp.appendChild(homeSearch);
    }
    homeHelp.appendChild(homeArts);
    if (news && news.on_home) {
      var newsHome = el('button', 'home-card home-news');
      newsHome.type = 'button';
      if (news.latest.image_url) {
        var newsThumb = el('img', 'news-thumb');
        newsThumb.alt = '';
        newsHome.appendChild(newsThumb);
      } else {
        var newsTile = el('span', 'home-icon');
        newsTile.innerHTML = newsIcon;
        newsHome.appendChild(newsTile);
      }
      var newsMain = el('span', 'home-row-main');
      newsMain.appendChild(el('span', 'home-row-sub', news.name + (news.show_dates ? ' · ' + newsDate(news.latest.at_ms) : '')));
      newsMain.appendChild(el('span', 'home-row-title', news.latest.title));
      newsHome.appendChild(newsMain);
      newsHome.appendChild(el('span', 'home-chev', '›'));
      newsHome.addEventListener('click', function () { openNews(news.latest); });
      homeBody.appendChild(newsHome);
    }
    homeBody.appendChild(homeHelp);
    renderSuggested();
    if (homeLinks.length) {
      var linkIcons = {
        book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
        calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
        sparkles: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2L12 2z"/></svg>',
        tag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>',
        globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>',
        link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
      };
      var linksCard = el('div', 'home-card home-links-card');
      homeLinks.forEach(function (item) {
        var row = el('a', 'home-row');
        row.href = item.url;
        if (item.newTab) {
          row.target = '_blank';
          row.rel = 'noopener noreferrer';
        }
        var icon = el('span', 'home-icon link-tile');
        icon.innerHTML = linkIcons[item.icon] || linkIcons.link;
        var main = el('span', 'home-row-main');
        main.appendChild(el('span', 'home-row-title', item.title));
        if (item.subtitle) main.appendChild(el('span', 'home-row-sub', item.subtitle));
        row.appendChild(icon);
        row.appendChild(main);
        row.appendChild(el('span', 'home-chev', item.newTab ? '↗' : '›'));
        linksCard.appendChild(row);
      });
      homeBody.appendChild(linksCard);
    }
    var pendingStarterPrompt = '';
    if (starterPrompts.length) {
      var promptWrap = el('div', 'home-prompts');
      starterPrompts.forEach(function (promptText) {
        var btn = el('button', 'home-prompt', promptText);
        btn.type = 'button';
        btn.addEventListener('click', function () {
          setView('chat');
          if (state.token && !contact.classList.contains('show')) {
            input.value = promptText;
            send.disabled = false;
            form.dispatchEvent(new Event('submit', { cancelable: true }));
          } else {
            pendingStarterPrompt = promptText;
            input.value = promptText;
            send.disabled = false;
          }
        });
        promptWrap.appendChild(btn);
      });
      homeBody.appendChild(promptWrap);
    }
    homeView.appendChild(homeBody);
    homeView.appendChild(makeNav('home'));

    // 2. Messages View
    var msgsView = el('div', 'view');
    msgsView.appendChild(el('div', 'msgs-head', 'Messages'));
    var msgsBody = el('div', 'msgs-body');
    var threadList = el('div', 'thread-list');
    var threads = readThreads();
    if (threads.length === 0 && state.token) {
      threads = [{ token: state.token, preview: config.greeting, updatedAt: Date.now() }];
      saveThreads(threads);
    }

    function upsertThread(token, preview, visitorId, prevToken, updatedAt) {
      if (!token) return;
      var vid = visitorId || state.visitorId || null;
      var ts = updatedAt || Date.now();
      var next = [{
        id: vid,
        token: token,
        preview: preview || config.greeting,
        updatedAt: ts,
        humanHandoff: Boolean(state.humanHandoff),
        assignedAgent: state.assignedAgent || null,
        people: peopleHere(),
      }];
      threads.forEach(function (t) {
        if (t.token === token || (prevToken && t.token === prevToken)) return;
        if (vid && t.id === vid) return;
        next.push(t);
      });
      next.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
      threads = next.slice(0, 25);
      saveThreads(threads);
      renderThreads();
    }

    function syncCurrentThreadHandoff() {
      if (!state.token) return;
      var changed = false;
      threads.forEach(function (t) {
        if (t.token === state.token || (state.visitorId && t.id === state.visitorId)) {
          t.humanHandoff = Boolean(state.humanHandoff);
          t.assignedAgent = state.assignedAgent || null;
          t.people = peopleHere();
          changed = true;
        }
      });
      if (changed) {
        saveThreads(threads);
        renderThreads();
      }
    }

    function setThreadUnread(token, count) {
      if (!token) return;
      var changed = false;
      threads.forEach(function (t) {
        if (t.token === token || (state.visitorId && t.id === state.visitorId)) {
          var next = Math.max(0, count || 0);
          if ((t.unread || 0) !== next) {
            t.unread = next;
            changed = true;
          }
        }
      });
      if (changed) {
        saveThreads(threads);
        renderThreads();
      }
    }

    function deleteThread(token) {
      threads = threads.filter(function (t) { return t.token !== token; });
      saveThreads(threads);
      if (state.token === token) {
        state.token = threads[0] ? threads[0].token : null;
        state.visitorId = threads[0] ? (threads[0].id || null) : null;
        saveToken(state.token);
        disconnect();
        state.started = false;
        state.hasMessages = false;
        state.humanHandoff = false;
        state.assignedAgent = null;
        renderHeadAvatar();
        log.textContent = '';
      }
      renderThreads();
      fetch(base + '/api/widget/session/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: token }),
      }).catch(function () { /* already removed locally */ });
    }

    function plainText(s) {
      return String(s || '')
        .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\*([^*]+)\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/^\s*#{1,6}\s+/gm, '')
        .replace(/^\s*[-*•]\s+/gm, '')
        .replace(/\s+/g, ' ')
        .trim();
    }

    function shortAge(ts) {
      if (!ts) return '';
      var d = Math.max(0, Date.now() - ts);
      if (d < 60000) return 'now';
      var m = Math.floor(d / 60000);
      if (m < 60) return m + 'm';
      var h = Math.floor(m / 60);
      if (h < 24) return h + 'h';
      return Math.floor(h / 24) + 'd';
    }

    function renderThreads() {
      threadList.textContent = '';
      if (threads.length === 0) {
        threadList.appendChild(el('div', 'msgs-empty', 'No conversations yet.'));
        return;
      }
      threads.forEach(function (t) {
        var row = el('div', 'thread-row' + (t.unread > 0 ? ' is-unread' : ''));
        var btn = el('button', 'thread');
        btn.type = 'button';
        var people = t.humanHandoff && Array.isArray(t.people) ? t.people : [];
        if (t.humanHandoff && !people.length && !t.assignedAgent) people = teamAvatars;  // waiting for the team
        var av;
        if (people.length > 1) {
          // Together in the space of one face, so every name in the list still lines up.
          av = el('div', 'thread-people n' + Math.min(3, people.length));
          people.slice(0, 3).forEach(function (p) { av.appendChild(makeTeamCircle(p)); });
        } else {
          av = buildAvatarNode(Boolean(t.humanHandoff), people[0] || t.assignedAgent || null);
        }
        var info = el('div', 'thread-info');
        var top = el('div', 'thread-top');
        top.appendChild(el('div', 'thread-name', config.title));
        var meta = el('span', 'thread-meta');
        if (t.unread > 0) {
          var dot = el('span', 'thread-unread');
          dot.setAttribute('aria-label', 'Unread');
          meta.appendChild(dot);
        }
        if (t.updatedAt) meta.appendChild(el('span', 'thread-time', shortAge(t.updatedAt)));
        meta.appendChild(el('span', null, '›'));
        top.appendChild(meta);
        info.appendChild(top);
        info.appendChild(el('div', 'thread-preview', plainText(t.preview || config.greeting)));
        btn.appendChild(av);
        btn.appendChild(info);
        btn.addEventListener('click', function () {
          if (state.token !== t.token) {
            state.token = t.token;
            state.visitorId = t.id || null;
            saveToken(t.token);
            disconnect();
            state.started = false;
            log.textContent = '';
          }
          setView('chat');
        });
        var del = el('button', 'thread-del');
        del.type = 'button';
        del.setAttribute('aria-label', 'Delete conversation');
        del.title = 'Delete conversation';
        del.innerHTML = TRASH_ICON;
        del.addEventListener('click', function (e) {
          e.stopPropagation();
          deleteThread(t.token);
        });
        row.appendChild(btn);
        row.appendChild(del);
        threadList.appendChild(row);
      });
    }
    renderThreads();

    var msgsCtaWrap = el('div', 'msgs-cta-wrap');
    var msgsCta = el('button', 'cta', 'Start conversation');
    msgsCta.type = 'button';
    msgsCta.addEventListener('click', function () {
      if (!state.token) { setView('chat'); return; }
      // Ask the server for a new thread (it keeps the visitor's name and email, and a logged-in
      // visitor would otherwise be sent back to their usual thread).
      disconnect();
      state.started = true;
      state.hasMessages = false;
      state.humanHandoff = false;
      state.assignedAgent = null;
      renderHeadAvatar();
      log.textContent = '';
      msgsCta.disabled = true;
      setView('chat');
      postSession({ new_conversation: true })
        .then(function (data) { applySession(data); input.focus(); })
        .catch(function (err) { note(err.message || 'Could not start a new conversation.'); })
        .finally(function () { msgsCta.disabled = false; });
    });
    msgsCtaWrap.appendChild(msgsCta);
    var myTickets = el('div', 'my-tickets');
    myTickets.style.flex = '1';
    myTickets.style.minHeight = '0';
    myTickets.style.overflowY = 'auto';
    myTickets.style.borderBottom = '0';
    msgsBody.appendChild(threadList);
    msgsBody.appendChild(msgsCtaWrap);
    msgsView.appendChild(msgsBody);
    msgsView.appendChild(makeNav('messages'));

    // 2b. Tickets View (shown in bottom bar only when visitor has 1+ tickets)
    var ticketsView = el('div', 'view');
    ticketsView.appendChild(el('div', 'msgs-head', 'Tickets'));
    var ticketsBody = el('div', 'msgs-body');
    ticketsBody.appendChild(myTickets);
    ticketsView.appendChild(ticketsBody);
    ticketsView.appendChild(makeNav('tickets'));

    // 2d. Updates tab: the team's news, newest first, and the full story of one of them
    var newsView = el('div', 'view');
    var newsOneView = el('div', 'view');
    var newsBody = el('div', 'help-body news-body');
    var newsOneBody = el('div', 'help-art-body');
    var newsTitle = el('div', 'help-top-title');
    var newsList = null;
    var newsMore = false;
    var newsAt = 0;
    var newsFrom = 'updates';
    var newsScroll = 0;
    var newsSeenKey = 'ha_updates_seen:' + key;
    var isPreviewPage = script.getAttribute('data-preview') === '1';
    function newsDate(ms) {
      return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    }
    // A random id kept in this browser, so one visitor's reaction counts once.
    var newsVisitor = '';
    function newsMe() {
      if (newsVisitor) return newsVisitor;
      try { newsVisitor = localStorage.getItem('ha_updates_id') || ''; } catch (e) { /* private mode */ }
      if (!/^[a-z0-9]{12,40}$/.test(newsVisitor)) {
        newsVisitor = 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12) + 'x0';
        try { localStorage.setItem('ha_updates_id', newsVisitor); } catch (e) { /* private mode */ }
      }
      return newsVisitor;
    }
    function newsApi(path, body) {
      return fetch(base + '/api/widget/' + encodeURIComponent(key) + '/updates' + path, body === undefined ? {} : {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
      }).then(function (r) {
        if (!r.ok) throw new Error('updates ' + r.status);
        return r.status === 204 ? null : r.json();
      });
    }
    // A small dot on the tab when there is something new (nothing pops up; a month later it is old news).
    function renderNewsDot() {
      if (!news) return;
      var seen = 0;
      try { seen = Number(localStorage.getItem(newsSeenKey)) || 0; } catch (e) { /* private mode */ }
      var fresh = news.show_dot && news.latest.at_ms > seen && Date.now() - news.latest.at_ms < 30 * 86400000;
      newsDots.forEach(function (b) { b.classList.toggle('fresh', fresh); });
    }
    function newsSeen() {
      try { localStorage.setItem(newsSeenKey, String(news.latest.at_ms)); } catch (e) { /* private mode */ }
      renderNewsDot();
    }
    function newsMeta(u) {
      var meta = el('div', 'news-meta');
      if (u.tag) {
        var tag = el('span', 'news-tag', u.tag);
        if (/^#[0-9a-f]{6}$/i.test(u.tag_color)) tag.style.setProperty('--tag', u.tag_color);
        meta.appendChild(tag);
      }
      if (news.show_dates && u.at_ms) meta.appendChild(el('span', null, newsDate(u.at_ms)));
      return meta.childNodes.length ? meta : null;
    }
    // The emojis under a post. A tap counts right away and is put back if it could not be saved.
    function newsReactions(u) {
      if (!news.emojis.length) return null;
      var row = el('div', 'news-reacts');
      news.emojis.forEach(function (em) {
        var b = el('button', 'news-react');
        b.type = 'button';
        b.appendChild(el('span', null, em));
        var n = el('b');
        b.appendChild(n);
        var paint = function () {
          var count = (u.reactions || {})[em] || 0;
          var on = (u.mine || []).indexOf(em) >= 0;
          n.textContent = count ? String(count) : '';
          b.classList.toggle('on', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
          b.setAttribute('aria-label', em + (count ? ' ' + count : ''));
        };
        var flip = function (on) {
          u.reactions = u.reactions || {};
          u.mine = (u.mine || []).filter(function (x) { return x !== em; });
          if (on) u.mine.push(em);
          u.reactions[em] = Math.max(0, (u.reactions[em] || 0) + (on ? 1 : -1));
          paint();
        };
        var busy = false;
        b.addEventListener('click', function () {
          if (busy) return;
          var on = (u.mine || []).indexOf(em) < 0;
          flip(on);
          if (on && canMove()) b.firstChild.animate({ transform: ['scale(1)', 'scale(1.35)', 'scale(1)'] }, { duration: 260, easing: 'ease-out' });
          if (isPreviewPage) return;
          busy = true;
          newsApi('/' + u.id + '/react', { visitor: newsMe(), emoji: em, on: on })
            .then(function (d) { u.reactions = d.reactions; u.mine = d.mine; paint(); }, function () { flip(!on); })
            .then(function () { busy = false; });
        });
        paint();
        row.appendChild(b);
      });
      return row;
    }
    function newsCard(u) {
      var box = el('article', 'news-card ' + news.layout + (u.image_url && news.layout !== 'text' ? ' has-pic' : ''));
      var open = el('button', 'news-open');
      open.type = 'button';
      if (u.image_url && news.layout !== 'text') {
        var img = el('img', 'news-pic');
        img.alt = '';
        img.loading = 'lazy';
        img.src = u.image_url;
        img.onerror = function () { img.remove(); box.classList.remove('has-pic'); };
        open.appendChild(img);
      }
      var words = el('span', 'news-words');
      var meta = newsMeta(u);
      if (meta) words.appendChild(meta);
      words.appendChild(el('span', 'news-title', u.title));
      if (u.summary) words.appendChild(el('span', 'news-sum', u.summary));
      open.appendChild(words);
      open.addEventListener('click', function () { openNews(u); });
      box.appendChild(open);
      var reacts = newsReactions(u);
      if (reacts) box.appendChild(reacts);
      return box;
    }
    function renderNews() {
      newsBody.textContent = '';
      if (!newsList) { newsBody.appendChild(el('div', 'help-empty', 'Loading…')); return; }
      if (!newsList.length) newsBody.appendChild(el('div', 'help-empty', 'Nothing new right now.'));
      newsList.forEach(function (u) { newsBody.appendChild(newsCard(u)); });
      if (newsMore) {
        var older = el('button', 'news-older', 'Show older');
        older.type = 'button';
        older.addEventListener('click', function () {
          older.disabled = true;
          newsApi('?skip=' + newsList.length + '&visitor=' + newsMe()).then(function (d) {
            var had = newsList.map(function (u) { return u.id; });
            var added = d.updates.filter(function (u) { return had.indexOf(u.id) < 0; });
            newsList = newsList.concat(added);
            newsMore = d.more && added.length > 0;
            added.forEach(function (u) { newsBody.insertBefore(newsCard(u), older); });
            older.disabled = false;
            if (!newsMore) older.remove();
          }).catch(function () { older.disabled = false; });
        });
        newsBody.appendChild(older);
      }
    }
    function showNews() {
      newsSeen();
      renderNews();
      newsBody.scrollTop = newsScroll;
      if (newsList && Date.now() - newsAt < 300000) return;
      newsApi('?visitor=' + newsMe()).then(function (d) {
        newsList = d.updates;
        newsMore = d.more;
        newsAt = Date.now();
        renderNews();
      }).catch(function () {
        if (newsList) return;
        newsBody.textContent = '';
        newsBody.appendChild(el('div', 'help-empty', 'Couldn\u2019t load this. Please try again.'));
      });
    }
    function openNews(u) {
      newsFrom = activeView === 'home' ? 'home' : 'updates';
      newsScroll = newsBody.scrollTop;
      newsTitle.textContent = u.title;
      newsOneBody.textContent = '';
      newsOneBody.appendChild(el('div', 'help-empty', 'Loading…'));
      newsOneBody.scrollTop = 0;
      setView('update');
      var wanted = u.id;
      newsOneBody.dataset.id = wanted;
      newsApi('/' + u.id + '?visitor=' + newsMe()).then(function (a) {
        if (newsOneBody.dataset.id !== String(wanted)) return;
        // The list shows the same numbers when the visitor goes back.
        var item = (newsList || []).filter(function (x) { return x.id === a.id; })[0] || a;
        item.reactions = a.reactions;
        item.mine = a.mine;
        newsOneBody.textContent = '';
        var art = el('div', 'help-art');
        var meta = newsMeta(a);
        if (meta) art.appendChild(meta);
        art.appendChild(el('h1', '', a.title));
        if (a.image_url) {
          var pic = el('img', 'news-hero');
          pic.alt = '';
          pic.src = a.image_url;
          pic.onerror = function () { pic.remove(); };
          art.appendChild(pic);
        }
        var content = el('div', '');
        content.innerHTML = a.body_html || '';  // cleaned by the server when it was saved
        content.querySelectorAll('a[href]').forEach(function (link) {
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
        });
        art.appendChild(content);
        if (a.button_url) {
          var cta = el('a', 'news-cta', a.button_label);
          cta.href = a.button_url;
          if (/^https?:/i.test(a.button_url)) { cta.target = '_blank'; cta.rel = 'noopener noreferrer'; }
          cta.addEventListener('click', function () { if (!isPreviewPage) newsApi('/' + a.id + '/click', null).catch(function () {}); });
          art.appendChild(cta);
        }
        newsOneBody.appendChild(art);
        var foot = el('div', 'news-foot');
        var reacts = newsReactions(item);
        if (reacts) foot.appendChild(reacts);
        var ask = el('button', 'news-ask', 'Ask us about this');
        ask.type = 'button';
        ask.addEventListener('click', function () { askUs('About \u201c' + a.title + '\u201d: '); });
        foot.appendChild(ask);
        newsOneBody.appendChild(foot);
        if (!isPreviewPage) newsApi('/' + a.id + '/view', null).catch(function () {});
        if (a.id === news.latest.id) newsSeen();
      }).catch(function () {
        if (newsOneBody.dataset.id !== String(wanted)) return;
        newsOneBody.textContent = '';
        newsOneBody.appendChild(el('div', 'help-empty', 'This update is no longer available.'));
      });
    }
    if (news) {
      newsView.appendChild(el('div', 'msgs-head', news.name));
      newsView.appendChild(newsBody);
      newsView.appendChild(makeNav('updates'));
      var newsTop = el('div', 'help-top');
      var newsBack = el('button', 'icon-btn');
      newsBack.type = 'button';
      newsBack.setAttribute('aria-label', 'Back');
      newsBack.innerHTML = BACK_ICON;
      newsBack.addEventListener('click', function () { setView(newsFrom); });
      newsTop.appendChild(newsBack);
      newsTop.appendChild(newsTitle);
      newsOneView.appendChild(newsTop);
      newsOneView.appendChild(newsOneBody);
      newsOneView.appendChild(makeNav('updates'));
    }

    // 2c. Help tab: search, collections and articles from the Help Center
    var helpView = el('div', 'view');
    var helpArtView = el('div', 'view');
    var helpInput = el('input', '');
    var helpBody = el('div', 'help-body');
    var helpArtBody = el('div', 'help-art-body');
    var helpTopTitle = el('div', 'help-top-title', 'Help');
    var helpData = null;
    var helpLoading = null;
    var helpOpenCol = null;
    var helpSearchTimer = null;
    var helpLogTimer = null;
    var helpQuery = '';
    var helpArtFrom = 'help';
    var helpDataToken = null;
    var helpSessionWait = null;
    function signedInUser() { return !!(state.user && state.user.email && state.user.hash); }
    // A customer the website signed in may read signed-in-only articles. The server knows them
    // by the chat's visitor pass, which is made when the chat starts; start it now if needed.
    function helpSession() {
      if (!signedInUser() || state.token) return helpSessionWait || Promise.resolve();
      if (!helpSessionWait) {
        state.started = true;
        helpSessionWait = postSession({}).then(applySession).catch(function () { state.started = false; })
          .then(function () { helpSessionWait = null; });
      }
      return helpSessionWait;
    }
    function helpApi(path, opts) {
      opts = opts || {};
      var headers = {};
      for (var h in opts.headers || {}) headers[h] = opts.headers[h];
      // Only signed-in customers send the pass (it costs every other visitor an extra request).
      if (signedInUser() && state.token) headers['X-Widget-Token'] = state.token;
      opts.headers = headers;
      return fetch(base + '/api/widget/' + encodeURIComponent(key) + '/help' + path, opts).then(function (r) {
        if (!r.ok) {
          var err = new Error('help ' + r.status);
          err.status = r.status;
          throw err;
        }
        return r.status === 204 ? null : r.json();
      });
    }
    function helpRow(title, sub, onClick, iconSvg) {
      var row = el('button', 'help-row');
      row.type = 'button';
      if (iconSvg) {
        var icon = el('span', 'help-icon');
        icon.innerHTML = iconSvg;
        row.appendChild(icon);
      }
      var main = el('span', 'help-row-main');
      main.appendChild(el('span', 'help-row-title', title || ''));
      if (sub) main.appendChild(el('span', 'help-row-sub', sub));
      row.appendChild(main);
      row.appendChild(el('span', 'help-chev', '›'));
      row.addEventListener('click', onClick);
      return row;
    }
    function articleRows(list, into) {
      list.forEach(function (a) {
        into.appendChild(helpRow(a.title, a.snippet || a.description, function () { openArticle(a.id, a.title); }));
      });
    }
    function helpSiteLink(into) {
      if (!helpData || !helpData.help_url) return;
      var a = el('a', 'help-site', 'Open Help Center ↗');
      a.href = helpData.help_url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      into.appendChild(a);
    }
    function askUs(question) {
      setView('chat');
      if (question) {
        input.value = question;
        send.disabled = false;
      }
    }
    function loadHelp() {
      // A signed-in customer without a pass yet must not reuse the anonymous list.
      var pass = signedInUser() ? (state.token || 'pending') : null;
      if (helpData && helpDataToken === pass) return Promise.resolve(helpData);
      if (!helpLoading) {
        helpLoading = helpSession().then(function () {
          var asked = signedInUser() ? state.token : null;
          return helpApi('').then(function (d) {
            helpData = d;
            helpDataToken = asked;  // signing in or out later shows a different list
            helpLoading = null;
            return d;
          });
        }).catch(function (e) { helpLoading = null; throw e; });
      }
      return helpLoading;
    }
    function showHelpHome() {
      helpOpenCol = null;
      if (helpQuery) return;
      helpBody.textContent = '';
      if (!helpData) {
        helpBody.appendChild(el('div', 'help-empty', 'Loading…'));
        loadHelp().then(showHelpHome).catch(function () {
          helpBody.textContent = '';
          helpBody.appendChild(el('div', 'help-empty', 'Couldn\u2019t load help articles. Please try again.'));
        });
        return;
      }
      if (!helpData.total) {
        helpBody.appendChild(el('div', 'help-empty', 'No help articles yet.'));
        return;
      }
      if (helpData.popular && helpData.popular.length) {
        helpBody.appendChild(el('p', 'help-label', 'Popular'));
        articleRows(helpData.popular, helpBody);
      }
      if (helpData.collections.length) {
        helpBody.appendChild(el('p', 'help-label', 'Collections'));
        helpData.collections.forEach(function (c) {
          var n = c.articles.length;
          var count = n + (n === 1 ? ' article' : ' articles');
          helpBody.appendChild(
            helpRow(c.title, (helpIcons && c.description) || count, function () { showCollection(c); }, helpIcons ? c.icon_svg : '')
          );
        });
      }
      if (helpData.other.length) {
        helpBody.appendChild(el('p', 'help-label', helpData.collections.length ? 'More articles' : 'Articles'));
        articleRows(helpData.other, helpBody);
      }
      helpSiteLink(helpBody);
    }
    function showCollection(c) {
      helpOpenCol = c;
      helpBody.textContent = '';
      var back = el('button', 'help-back');
      back.type = 'button';
      back.innerHTML = BACK_ICON + '<span>All collections</span>';
      back.addEventListener('click', showHelpHome);
      helpBody.appendChild(back);
      var head = el('div', 'help-col-head');
      head.appendChild(el('p', 'help-col-title', c.title));
      if (c.description) head.appendChild(el('p', 'help-col-desc', c.description));
      helpBody.appendChild(head);
      if (Array.isArray(c.sections) && c.sections.length) {
        articleRows(c.loose || [], helpBody);
        c.sections.forEach(function (sec) {
          helpBody.appendChild(el('p', 'help-label', sec.title));
          articleRows(sec.articles || [], helpBody);
        });
      } else {
        articleRows(c.articles, helpBody);
      }
      helpBody.scrollTop = 0;
    }
    function runHelpSearch(q) {
      helpApi('/search?q=' + encodeURIComponent(q)).then(function (hits) {
        if (q !== helpQuery) return;
        helpBody.textContent = '';
        if (!hits.length) {
          var empty = el('div', 'help-empty');
          empty.appendChild(el('div', '', 'No articles match \u201c' + q + '\u201d.'));
          var ask = el('button', 'cta', 'Ask us instead');
          ask.type = 'button';
          ask.addEventListener('click', function () { askUs(q); });
          empty.appendChild(ask);
          helpBody.appendChild(empty);
          return;
        }
        helpBody.appendChild(el('p', 'help-label', hits.length + (hits.length === 1 ? ' result' : ' results')));
        articleRows(hits, helpBody);
      }).catch(function () {});
    }
    helpInput.type = 'search';
    helpInput.placeholder = 'Search for help';
    helpInput.setAttribute('aria-label', 'Search for help');
    helpInput.maxLength = 200;
    helpInput.addEventListener('input', function () {
      var q = helpInput.value.trim();
      helpQuery = q;
      clearTimeout(helpSearchTimer);
      clearTimeout(helpLogTimer);
      if (!q) {
        if (helpOpenCol) showCollection(helpOpenCol); else showHelpHome();
        return;
      }
      helpSearchTimer = setTimeout(function () { runHelpSearch(q); }, 220);
      // Tell the team what people looked for, once they stop typing.
      helpLogTimer = setTimeout(function () {
        if (q.length >= 2) helpApi('/search?log=true&q=' + encodeURIComponent(q)).catch(function () {});
      }, 1500);
    });
    helpView.appendChild(el('div', 'msgs-head', 'Help'));
    var helpSearchWrap = el('div', 'help-search');
    helpSearchWrap.innerHTML = SEARCH_ICON;
    helpSearchWrap.appendChild(helpInput);
    helpView.appendChild(helpSearchWrap);
    helpView.appendChild(helpBody);
    helpView.appendChild(makeNav('help'));

    var helpTop = el('div', 'help-top');
    var helpBackBtn = el('button', 'icon-btn');
    helpBackBtn.type = 'button';
    helpBackBtn.setAttribute('aria-label', 'Back');
    helpBackBtn.innerHTML = BACK_ICON;
    helpBackBtn.addEventListener('click', function () { setView(helpArtFrom); });
    helpTop.appendChild(helpBackBtn);
    helpTop.appendChild(helpTopTitle);
    helpArtView.appendChild(helpTop);
    helpArtView.appendChild(helpArtBody);
    helpArtView.appendChild(makeNav('help'));

    function voteKey(id) { return 'helpassist_vote_' + key + '_' + id; }
    function readVote(id) {
      try { var v = localStorage.getItem(voteKey(id)); return v === 'yes' ? true : v === 'no' ? false : null; } catch (e) { return null; }
    }
    function articleLinkId(href) {
      var m = /\/help\/[^/]+\/articles\/(\d+)-/.exec(href || '');
      return m && href.indexOf(base) === 0 ? Number(m[1]) : null;
    }
    function openArticle(id, title) {
      // Back goes where the visitor came from (Home, the chat, or the Help tab).
      if (activeView !== 'help-article') helpArtFrom = activeView === 'home' || activeView === 'chat' ? activeView : 'help';
      helpTopTitle.textContent = title || 'Help';
      helpArtBody.textContent = '';
      helpArtBody.appendChild(el('div', 'help-empty', 'Loading…'));
      setView('help-article');
      helpSession().then(function () { return helpApi('/articles/' + id); }).then(function (a) {
        helpTopTitle.textContent = a.title || 'Help';
        helpArtBody.textContent = '';
        var art = el('div', 'help-art');
        if (a.collection) art.appendChild(el('p', 'help-art-col', a.collection));
        art.appendChild(el('h1', '', a.title || ''));
        if (a.description) art.appendChild(el('p', 'help-art-desc', a.description));
        if (a.updated_ms) {
          art.appendChild(el('p', 'help-art-date', 'Updated ' + new Date(a.updated_ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })));
        }
        var content = el('div', '');
        content.innerHTML = a.body_html || '';  // cleaned by the server when the article was saved
        content.querySelectorAll('a[href]').forEach(function (link) {
          var href = link.getAttribute('href') || '';
          if (href.charAt(0) === '#') return;
          if (articleLinkId(href) == null) {
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
          }
        });
        content.addEventListener('click', function (e) {
          var link = e.target && e.target.closest ? e.target.closest('a[href]') : null;
          if (!link) return;
          var href = link.getAttribute('href') || '';
          if (href.charAt(0) === '#') {
            e.preventDefault();
            var target = null;
            try { target = content.querySelector('#' + CSS.escape(decodeURIComponent(href.slice(1)))); } catch (err) {}
            if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return;
          }
          var other = articleLinkId(href);
          if (other != null) {
            e.preventDefault();
            openArticle(other, link.textContent);
          }
        });
        art.appendChild(content);
        helpArtBody.appendChild(art);

        var vote = el('div', 'help-vote');
        vote.appendChild(el('p', '', 'Did this answer your question?'));
        var btns = el('div', 'help-vote-btns');
        var current = readVote(a.id);
        var yes = el('button', 'help-vote-btn', 'Yes');
        var no = el('button', 'help-vote-btn', 'No');
        yes.type = no.type = 'button';
        function paint() {
          yes.classList.toggle('on', current === true);
          no.classList.toggle('on', current === false);
        }
        function castVote(helpful) {
          if (current === helpful) return;
          var previous = current;
          current = helpful;
          paint();
          try { localStorage.setItem(voteKey(a.id), helpful ? 'yes' : 'no'); } catch (e) {}
          helpApi('/articles/' + a.id + '/feedback', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ helpful: helpful, previous: previous }),
          }).catch(function () {});
        }
        // After "No": ask what went wrong (once per article), so the team knows what to fix.
        var whyKey = 'ha-help-why-' + a.id;
        var note = el('p', 'help-vote-note');
        note.hidden = true;
        var why = el('div', 'help-why');
        why.hidden = true;
        why.appendChild(el('p', '', 'What went wrong?'));
        var chips = el('div', 'help-why-chips');
        var reason = null;
        var send = el('button', 'help-why-send', 'Send');
        send.type = 'button';
        send.disabled = true;
        [['unclear', 'Hard to understand'], ['outdated', 'Out of date or wrong'],
          ['missing', 'Didn\u2019t answer my question'], ['other', 'Something else']].forEach(function (r) {
          var chip = el('button', 'help-why-chip', r[1]);
          chip.type = 'button';
          chip.addEventListener('click', function () {
            reason = r[0];
            Array.prototype.forEach.call(chips.children, function (c) { c.classList.toggle('on', c === chip); });
            send.disabled = false;
          });
          chips.appendChild(chip);
        });
        var whyText = document.createElement('textarea');
        whyText.maxLength = 500;
        whyText.rows = 2;
        whyText.placeholder = 'Anything else? (optional)';
        whyText.setAttribute('aria-label', 'More details (optional)');
        why.appendChild(chips);
        why.appendChild(whyText);
        why.appendChild(send);
        function whyAsked() {
          try { return localStorage.getItem(whyKey) === '1'; } catch (e) { return false; }
        }
        send.addEventListener('click', function () {
          if (!reason) return;
          helpApi('/articles/' + a.id + '/feedback/reason', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reason: reason, comment: whyText.value.slice(0, 500) }),
          }).catch(function () {});
          try { localStorage.setItem(whyKey, '1'); } catch (e) {}
          why.hidden = true;
          note.textContent = 'Thanks! Your note goes straight to our team.';
          note.hidden = false;
        });
        yes.addEventListener('click', function () {
          castVote(true);
          why.hidden = true;
          note.hidden = true;
        });
        no.addEventListener('click', function () {
          var changed = current !== false;
          castVote(false);
          if (changed && !whyAsked()) why.hidden = false;
        });
        paint();
        btns.appendChild(yes);
        btns.appendChild(no);
        vote.appendChild(btns);
        vote.appendChild(why);
        vote.appendChild(note);
        helpArtBody.appendChild(vote);

        var askWrap = el('div', 'help-ask');
        var ask = el('button', 'cta', 'Still need help? Chat with us');
        ask.type = 'button';
        ask.addEventListener('click', function () { askUs(''); });
        askWrap.appendChild(ask);
        helpArtBody.appendChild(askWrap);
        if (a.url) {
          var full = el('a', 'help-site', 'Open in Help Center ↗');
          full.href = a.url;
          full.target = '_blank';
          full.rel = 'noopener noreferrer';
          helpArtBody.appendChild(full);
        }
        helpArtBody.scrollTop = 0;
        helpApi('/articles/' + a.id + '/view', { method: 'POST' }).catch(function () {});
      }).catch(function (e) {
        helpArtBody.textContent = '';
        helpArtBody.appendChild(el('div', 'help-empty', e && e.status === 403
          ? 'This article is for signed-in customers. Sign in on this website to read it.'
          : 'This article isn\u2019t available right now.'));
      });
    }

    // 3. Chat View
    var chatView = el('div', 'view');
    var head = el('div', 'head');
    var headLeft = el('div', 'head-left');
    var back = el('button', 'icon-btn');
    back.type = 'button';
    back.setAttribute('aria-label', 'Back to messages');
    back.innerHTML = BACK_ICON;
    back.addEventListener('click', function () { setView('messages'); });
    var headAvatarWrap = el('div', '');
    headAvatarWrap.style.display = 'flex';
    headAvatarWrap.style.alignItems = 'center';
    headAvatarWrap.style.flexShrink = '0';
    function makeTeamCircle(t) {
      var item = el('div', 'team-av' + (t && t.online ? ' online' : ''));
      if (t && t.name) item.title = String(t.name) + (t.online ? ' · online' : '');
      if (t && t.avatar_url && /^(https?:|\/)/.test(String(t.avatar_url))) {
        var img = document.createElement('img');
        img.src = String(t.avatar_url);
        img.alt = t.name ? String(t.name) : '';
        item.appendChild(img);
      } else {
        item.textContent = (t && t.initials) ? String(t.initials) : 'T';
      }
      return item;
    }
    function buildAvatarNode(handoff, agent) {
      if (!handoff) return makeAvatar();
      if (agent) {
        var av = el('div', 'avatar');
        if (agent.name) av.title = String(agent.name);
        if (agent.avatar_url && /^(https?:|\/)/.test(String(agent.avatar_url))) {
          var img = document.createElement('img');
          img.className = 'avatar-img';
          img.src = String(agent.avatar_url);
          img.alt = agent.name ? String(agent.name) : '';
          av.appendChild(img);
        } else {
          av.style.fontSize = '12px';
          av.style.fontWeight = '700';
          av.textContent = agent.initials ? String(agent.initials) : 'T';
        }
        return av;
      }
      if (teamAvatars.length > 0) {
        var stack = el('div', 'head-avatars');
        teamAvatars.forEach(function (t) { stack.appendChild(makeTeamCircle(t)); });
        return stack;
      }
      return makeAvatar();
    }
    function renderHeadAvatar() {
      headAvatarWrap.textContent = '';
      var people = state.humanHandoff ? peopleHere() : [];
      if (people.length < 2) {
        headAvatarWrap.appendChild(buildAvatarNode(Boolean(state.humanHandoff), people[0] || null));
        state.headFaces = people.length;
        return;
      }
      var stack = el('div', 'head-avatars people');
      people.forEach(function (p) { stack.appendChild(makeTeamCircle(p)); });
      if (people.length > (state.headFaces || 0) && state.headFaces && !state.replaying) stack.lastChild.classList.add('joins');
      state.headFaces = people.length;
      headAvatarWrap.appendChild(stack);
    }
    // Who the visitor is talking to: the teammate who has the chat, then the others who wrote
    // since the bot last did. The three newest, so the title keeps its room.
    function peopleHere() {
      var owner = state.assignedAgent;
      var others = (state.joined || []).filter(function (p) { return !owner || p.name !== owner.name; });
      return owner ? [owner].concat(others.slice(-2)) : others.slice(-3);
    }
    function personJoined(agent) {
      if (!agent || !agent.name) return;
      state.joined = (state.joined || []).filter(function (p) { return p.name !== agent.name; }).concat([agent]);
    }
    var headAvatar = headAvatarWrap;
    renderHeadAvatar();
    var headInfo = el('div', 'head-info');
    var titleRow = el('div', 'title-row');
    titleRow.appendChild(el('div', 'title', config.title));
    var titleDot = el('span', 'live-dot');
    titleDot.setAttribute('aria-hidden', 'true');
    titleRow.appendChild(titleDot);
    headInfo.appendChild(titleRow);
    var statusFold = el('div', 'status-fold');
    var statusRow = el('div', 'status status-fold-inner');
    statusFold.appendChild(statusRow);
    headInfo.appendChild(statusFold);
    headLeft.appendChild(back);
    headLeft.appendChild(headAvatar);
    headLeft.appendChild(headInfo);

    var actions = el('div', 'actions');
    var moreBtn = el('button', 'icon-btn');
    moreBtn.type = 'button';
    moreBtn.setAttribute('aria-label', 'More options');
    moreBtn.setAttribute('aria-haspopup', 'menu');
    moreBtn.setAttribute('aria-expanded', 'false');
    moreBtn.title = 'More options';
    moreBtn.innerHTML = MORE_ICON;
    var closeHeadBtn = el('button', 'icon-btn');
    closeHeadBtn.type = 'button';
    closeHeadBtn.setAttribute('aria-label', 'Close');
    closeHeadBtn.title = 'Close';
    closeHeadBtn.innerHTML = CLOSE_ICON;
    actions.appendChild(moreBtn);
    actions.appendChild(closeHeadBtn);

    var headMenu = el('div', 'head-menu');
    headMenu.setAttribute('role', 'menu');
    var expandItem = el('button', 'head-menu-item expand-item');
    expandItem.type = 'button';
    expandItem.setAttribute('role', 'menuitem');
    expandItem.innerHTML = EXPAND_ICON + '<span>Expand window</span>';
    var searchMenuItem = el('button', 'head-menu-item');
    searchMenuItem.type = 'button';
    searchMenuItem.setAttribute('role', 'menuitem');
    searchMenuItem.innerHTML = SEARCH_ICON + '<span>Search conversation</span>';
    var transcriptMenuItem = el('button', 'head-menu-item');
    transcriptMenuItem.type = 'button';
    transcriptMenuItem.setAttribute('role', 'menuitem');
    transcriptMenuItem.innerHTML = DOWNLOAD_ICON + '<span>Download transcript</span>';
    headMenu.appendChild(expandItem);
    headMenu.appendChild(searchMenuItem);
    headMenu.appendChild(transcriptMenuItem);
    var endMenuItem = el('button', 'head-menu-item');
    endMenuItem.type = 'button';
    endMenuItem.setAttribute('role', 'menuitem');
    endMenuItem.innerHTML = END_ICON + '<span>End chat</span>';
    headMenu.appendChild(endMenuItem);

    head.appendChild(headLeft);
    head.appendChild(actions);
    head.appendChild(headMenu);

    var chatSearchBar = el('div', 'chat-search');
    var chatSearchIcon = el('span', null);
    chatSearchIcon.style.display = 'inline-flex';
    chatSearchIcon.style.color = 'var(--muted)';
    chatSearchIcon.innerHTML = SEARCH_ICON;
    var chatSearchIn = el('input', 'chat-search-in');
    chatSearchIn.type = 'search';
    chatSearchIn.placeholder = 'Search messages…';
    chatSearchIn.setAttribute('aria-label', 'Search conversation');
    var chatSearchCnt = el('span', 'chat-search-cnt');
    var chatSearchPrev = el('button', 'chat-search-btn', '↑');
    chatSearchPrev.type = 'button';
    chatSearchPrev.title = 'Previous match';
    var chatSearchNext = el('button', 'chat-search-btn', '↓');
    chatSearchNext.type = 'button';
    chatSearchNext.title = 'Next match';
    var chatSearchClose = el('button', 'chat-search-btn');
    chatSearchClose.type = 'button';
    chatSearchClose.title = 'Close search';
    chatSearchClose.innerHTML = CLOSE_ICON;
    chatSearchBar.appendChild(chatSearchIcon);
    chatSearchBar.appendChild(chatSearchIn);
    chatSearchBar.appendChild(chatSearchCnt);
    chatSearchBar.appendChild(chatSearchPrev);
    chatSearchBar.appendChild(chatSearchNext);
    chatSearchBar.appendChild(chatSearchClose);

    var logWrap = el('div', 'log-wrap');
    var chatSearchBar = el('div', 'chat-search');
    var chatSearchIcon = el('span', null);
    chatSearchIcon.style.display = 'inline-flex';
    chatSearchIcon.style.color = 'var(--muted)';
    chatSearchIcon.innerHTML = SEARCH_ICON;
    var chatSearchIn = el('input', 'chat-search-in');
    chatSearchIn.type = 'search';
    chatSearchIn.placeholder = 'Search messages…';
    chatSearchIn.setAttribute('aria-label', 'Search conversation');
    var chatSearchCnt = el('span', 'chat-search-cnt');
    var chatSearchPrev = el('button', 'chat-search-btn', '↑');
    chatSearchPrev.type = 'button';
    chatSearchPrev.title = 'Previous match';
    var chatSearchNext = el('button', 'chat-search-btn', '↓');
    chatSearchNext.type = 'button';
    chatSearchNext.title = 'Next match';
    var chatSearchClose = el('button', 'chat-search-btn');
    chatSearchClose.type = 'button';
    chatSearchClose.title = 'Close search';
    chatSearchClose.innerHTML = CLOSE_ICON;
    chatSearchBar.appendChild(chatSearchIcon);
    chatSearchBar.appendChild(chatSearchIn);
    chatSearchBar.appendChild(chatSearchCnt);
    chatSearchBar.appendChild(chatSearchPrev);
    chatSearchBar.appendChild(chatSearchNext);
    chatSearchBar.appendChild(chatSearchClose);

    var logWrap = el('div', 'log-wrap');
    var log = el('div', 'log');
    log.setAttribute('aria-live', 'polite');
    var jumpBtn = el('button', 'jump-btn');
    jumpBtn.type = 'button';
    jumpBtn.setAttribute('aria-label', 'Jump to latest message');
    jumpBtn.title = 'Jump to latest';
    jumpBtn.innerHTML = CHEVRON_ICON;
    var jumpBadge = el('span', 'jump-badge');
    jumpBtn.appendChild(jumpBadge);
    logWrap.appendChild(log);
    logWrap.appendChild(jumpBtn);

    // "By chatting, you agree to our privacy policy.": the words "privacy policy" are the link, or
    // the whole line when the team wrote it without them.
    function privacyLine() {
      var p = el('p', 'privacy');
      var at = privacyText.toLowerCase().indexOf('privacy policy');
      var from = at < 0 ? 0 : at;
      var to = at < 0 ? privacyText.length : at + 14;
      p.appendChild(document.createTextNode(privacyText.slice(0, from)));
      var a = el('a', null, privacyText.slice(from, to));
      a.href = privacyUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      p.appendChild(a);
      p.appendChild(document.createTextNode(privacyText.slice(to)));
      return p;
    }
    var privacyEl = null;
    // Only before the first message: after that it would just be in the way.
    function syncPrivacy() {
      if (privacyEl) privacyEl.classList.toggle('gone', Boolean(state.hasMessages));
    }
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
    if (privacyUrl) contact.appendChild(privacyLine());

    var form = el('form', 'form');
    var composer = el('div', 'composer');
    var input = el('textarea', 'input');
    input.rows = 1;
    input.maxLength = 1000;
    input.placeholder = inputPlaceholder;
    input.setAttribute('aria-label', 'Message');
    var send = el('button', 'send');
    send.type = 'submit';
    send.setAttribute('aria-label', 'Send message');
    send.innerHTML = SEND_ICON;
    // Attach a photo or document (screenshots of an error, a bill...).
    var attach = el('label', 'attach');
    attach.setAttribute('aria-label', 'Attach a photo or file');
    attach.title = 'Attach a photo or file';
    attach.innerHTML = CLIP_ICON;
    var fileInput = el('input');
    fileInput.type = 'file';
    fileInput.multiple = true;
    fileInput.accept = 'image/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv,.txt,.zip';
    fileInput.className = 'file-input';
    attach.appendChild(fileInput);
    fileInput.addEventListener('change', function () {
      var files = Array.prototype.slice.call(fileInput.files || []);
      fileInput.value = '';
      files.forEach(sendFile);
    });

    var emojiBtn = el('button', 'attach');
    emojiBtn.type = 'button';
    emojiBtn.setAttribute('aria-label', 'Add emoji');
    emojiBtn.title = 'Add emoji';
    emojiBtn.innerHTML = SMILE_ICON;
    var emojiPop = el('div', 'emoji-pop');
    emojiPop.setAttribute('role', 'menu');
    var emojiSearchWrap = el('div', 'emoji-search-wrap');
    emojiSearchWrap.innerHTML = SEARCH_ICON;
    var emojiSearch = el('input', 'emoji-search');
    emojiSearch.type = 'search';
    emojiSearch.placeholder = 'Search emoji…';
    emojiSearch.setAttribute('aria-label', 'Search emoji');
    emojiSearchWrap.appendChild(emojiSearch);
    var emojiBody = el('div', 'emoji-body');
    emojiPop.appendChild(emojiSearchWrap);
    emojiPop.appendChild(emojiBody);

    var EMOJI_CATS = [
      {
        title: 'Smileys & Emotion',
        items: [
          ['😀', 'grin smile happy'], ['😃', 'smile happy'], ['😄', 'laugh happy'], ['😁', 'grin teeth'],
          ['😆', 'laugh haha'], ['😅', 'sweat nervous'], ['🤣', 'rofl laugh'], ['😂', 'joy tears laugh'],
          ['🙂', 'smile'], ['🙃', 'upside down'], ['😉', 'wink'], ['😊', 'blush happy'],
          ['😇', 'angel innocent'], ['🥰', 'love hearts'], ['😍', 'heart eyes love'], ['🤩', 'star struck'],
          ['😘', 'kiss love'], ['😋', 'yum'], ['😛', 'tongue'], ['😜', 'wink tongue'],
          ['🤪', 'crazy'], ['🤨', 'skeptical'], ['🧐', 'monocle inspect'], ['🤓', 'nerd glasses'],
          ['😎', 'cool sunglasses'], ['🥳', 'party celebrate'], ['😏', 'smirk'], ['😒', 'unamused'],
          ['😞', 'sad disappointed'], ['😔', 'pensive sad'], ['😟', 'worried'], ['😕', 'confused'],
          ['🙁', 'frown sad'], ['😣', 'persevere'], ['😖', 'confounded'], ['😫', 'tired'],
          ['😩', 'weary'], ['🥺', 'pleading puppy'], ['😢', 'cry sad'], ['😭', 'sob cry'],
          ['😤', 'angry huff'], ['😠', 'angry mad'], ['😡', 'rage angry'], ['🤯', 'mind blown'],
          ['😳', 'flushed surprised'], ['🥵', 'hot'], ['🥶', 'cold'], ['😱', 'scream shocked'],
          ['😨', 'fear'], ['😰', 'anxious'], ['😥', 'relieved sad'], ['😓', 'sweat'],
          ['🤗', 'hug'], ['🤔', 'think hmm'], ['🤭', 'giggle'], ['🤫', 'shh quiet'],
          ['😐', 'neutral'], ['😑', 'expressionless'], ['😶', 'silent'], ['🙄', 'eyeroll'],
          ['😬', 'grimace awkward'], ['😴', 'sleep tired'], ['😷', 'mask sick'], ['🤒', 'sick'],
        ],
      },
      {
        title: 'Hands & People',
        items: [
          ['👍', 'thumbs up yes good ok'], ['👎', 'thumbs down no bad'], ['👏', 'clap bravo'], ['🙌', 'raised hands hooray'],
          ['🤝', 'handshake deal agree'], ['🙏', 'pray thanks please'], ['👋', 'wave hi hello bye'], ['✌️', 'peace victory'],
          ['🤞', 'crossed fingers luck'], ['👌', 'ok perfect'], ['🤏', 'pinch small'], ['👉', 'point right'],
          ['👈', 'point left'], ['👆', 'point up'], ['👇', 'point down'], ['💪', 'strong muscle'],
          ['✍️', 'write'], ['👀', 'eyes look'], ['🧠', 'brain smart'], ['💬', 'speech chat'],
        ],
      },
      {
        title: 'Objects & Symbols',
        items: [
          ['❤️', 'heart love red'], ['🧡', 'orange heart'], ['💛', 'yellow heart'], ['💚', 'green heart'],
          ['💙', 'blue heart'], ['💜', 'purple heart'], ['💔', 'broken heart'], ['🔥', 'fire hot lit'],
          ['✨', 'sparkles magic'], ['⭐', 'star'], ['🌟', 'glowing star'], ['💯', '100 perfect'],
          ['🎉', 'party confetti'], ['🎊', 'celebrate'], ['🎁', 'gift present'], ['🏆', 'trophy win'],
          ['✅', 'check done yes'], ['❌', 'cross no cancel'], ['⚠️', 'warning alert'], ['❓', 'question help'],
          ['💡', 'idea bulb'], ['📌', 'pin'], ['📎', 'clip attach'], ['📄', 'document file'],
          ['📦', 'package box order delivery'], ['🚚', 'truck shipping delivery'], ['💳', 'card payment'], ['💰', 'money bag refund'],
          ['🔒', 'lock security'], ['🔑', 'key'], ['🚀', 'rocket launch'], ['⚡', 'fast lightning'],
        ],
      },
    ];
    var FREQ_KEY = 'ha_freq_emojis';
    function getFreq() {
      try {
        var raw = JSON.parse(localStorage.getItem(FREQ_KEY) || '[]');
        return Array.isArray(raw) && raw.length ? raw : ['👍', '👎', '😭', '😕', '😊', '😍', '🙏'];
      } catch (e) {
        return ['👍', '👎', '😭', '😕', '😊', '😍', '🙏'];
      }
    }
    function bumpFreq(em) {
      try {
        var list = getFreq().filter(function (x) { return x !== em; });
        list.unshift(em);
        localStorage.setItem(FREQ_KEY, JSON.stringify(list.slice(0, 14)));
      } catch (e) { /* ignore */ }
    }
    function insertEmoji(em) {
      bumpFreq(em);
      var pos = input.selectionStart != null ? input.selectionStart : input.value.length;
      input.value = input.value.slice(0, pos) + em + input.value.slice(pos);
      emojiPop.classList.remove('open');
      input.focus();
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    function renderEmojis(q) {
      emojiBody.innerHTML = '';
      var query = (q || '').trim().toLowerCase();
      var addSection = function (title, chars) {
        if (!chars.length) return;
        emojiBody.appendChild(el('div', 'emoji-sec-title', title));
        var grid = el('div', 'emoji-grid');
        chars.forEach(function (em) {
          var eb = el('button', 'emoji-btn', em);
          eb.type = 'button';
          eb.addEventListener('click', function () { insertEmoji(em); });
          grid.appendChild(eb);
        });
        emojiBody.appendChild(grid);
      };
      if (!query) {
        addSection('Frequently used', getFreq());
        EMOJI_CATS.forEach(function (cat) {
          addSection(cat.title, cat.items.map(function (it) { return it[0]; }));
        });
      } else {
        var matches = [];
        EMOJI_CATS.forEach(function (cat) {
          cat.items.forEach(function (it) {
            if (it[1].indexOf(query) !== -1 || it[0] === query) matches.push(it[0]);
          });
        });
        if (matches.length) {
          addSection('Results', matches);
        } else {
          emojiBody.appendChild(el('div', 'emoji-sec-title', 'No matching emojis'));
        }
      }
    }
    emojiSearch.addEventListener('input', function () { renderEmojis(emojiSearch.value); });
    emojiBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var willOpen = !emojiPop.classList.contains('open');
      if (willOpen) {
        emojiSearch.value = '';
        renderEmojis('');
        emojiPop.classList.add('open');
        setTimeout(function () { emojiSearch.focus(); }, 20);
      } else {
        emojiPop.classList.remove('open');
      }
    });
    root.addEventListener('click', function (e) {
      if (!emojiPop.contains(e.target) && !emojiBtn.contains(e.target)) {
        emojiPop.classList.remove('open');
      }
    });

    var voiceBtn = el('button', 'attach');
    voiceBtn.type = 'button';
    voiceBtn.setAttribute('aria-label', 'Voice input');
    voiceBtn.title = 'Voice input';
    voiceBtn.innerHTML = MIC_ICON;
    // Talking instead of typing. While it listens, the row under the message box becomes
    // cancel, a sound wave that follows the voice, the time, and done; the words appear above.
    // Nothing is sent by itself.
    var voiceBar = el('div', 'voice-bar');
    voiceBar.setAttribute('role', 'group');
    voiceBar.setAttribute('aria-label', 'Listening');
    var voiceCancel = el('button', 'attach');
    voiceCancel.type = 'button';
    voiceCancel.title = 'Cancel';
    voiceCancel.setAttribute('aria-label', 'Cancel voice typing');
    voiceCancel.innerHTML = CLOSE_ICON;
    var voiceWave = el('canvas', 'voice-wave');
    voiceWave.setAttribute('aria-hidden', 'true');
    var voiceTime = el('span', 'voice-time', '0:00');
    var voiceDone = el('button', 'send voice-done');
    voiceDone.type = 'button';
    voiceDone.title = 'Done';
    voiceDone.setAttribute('aria-label', 'Done, keep the words');
    voiceDone.innerHTML =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
    [voiceCancel, voiceWave, voiceTime, voiceDone].forEach(function (n) { voiceBar.appendChild(n); });

    var voice = null;
    var touchOnly = !!(window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches);

    // The wave: one bar every 70 ms, new ones on the right, gliding left. Quiet moments are dots.
    function drawWave(v, now) {
      if (voice !== v) return;
      v.raf = requestAnimationFrame(function (t) { drawWave(v, t); });
      var STEP = 5, EVERY = 70;
      var w = voiceWave.clientWidth, h = voiceWave.clientHeight;
      if (!w) return;
      if (!v.last || now - v.last > 1000) v.last = now;
      while (now - v.last >= EVERY) {
        v.last += EVERY;
        var loud = 0;
        if (v.sound && v.ctx.state === 'running') {
          v.sound.getByteTimeDomainData(v.data);
          var sum = 0;
          for (var i = 0; i < v.data.length; i++) { var d = (v.data[i] - 128) / 128; sum += d * d; }
          loud = Math.min(1, Math.max(0, Math.sqrt(sum / v.data.length) - 0.008) * 6);
        } else if (v.talking || now < v.heardUntil) {
          // Phones lend the microphone to one listener only, so there the wave moves while words arrive.
          loud = 0.25 + Math.random() * 0.5;
        }
        v.level += (loud - v.level) * (loud > v.level ? 0.7 : 0.4);
        v.bars.push(v.level);
        if (v.bars.length > 200) v.bars.shift();
      }
      var dpr = window.devicePixelRatio || 1;
      if (voiceWave.width !== Math.round(w * dpr) || voiceWave.height !== Math.round(h * dpr)) {
        voiceWave.width = Math.round(w * dpr);
        voiceWave.height = Math.round(h * dpr);
      }
      var g = voiceWave.getContext('2d');
      if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      g.strokeStyle = getComputedStyle(voiceWave).color;
      g.lineWidth = 2.5;
      g.lineCap = 'round';
      var slide = v.still ? 0 : ((now - v.last) / EVERY) * STEP;
      for (var k = 0; k * STEP < w + STEP; k++) {
        var x = w - 2 - k * STEP - slide + STEP;
        if (x > w - 1.5 || x < 1.5) continue;
        var level = v.bars[v.bars.length - 1 - k] || 0;
        var half = Math.max(0.01, level * (h / 2 - 2));
        g.globalAlpha = (0.35 + Math.min(0.65, level * 1.6)) * Math.min(1, x / 28);  // fades out at the left
        g.beginPath();
        g.moveTo(x, h / 2 - half);
        g.lineTo(x, h / 2 + half);
        g.stroke();
      }
    }

    function hearSound(v) {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (touchOnly || v.stream || !Ctx || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
      v.stream = 'asked';
      navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
        if (voice !== v) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
        v.stream = stream;
        v.ctx = new Ctx();
        var sound = v.ctx.createAnalyser();
        sound.fftSize = 512;
        v.data = new Uint8Array(sound.fftSize);
        v.ctx.createMediaStreamSource(stream).connect(sound);
        v.sound = sound;
      }).catch(function () { /* the wave then moves with the words */ });
    }

    // keep: the words stay in the box. Otherwise the box goes back to what it held before.
    function stopVoice(keep, refocus) {
      var v = voice;
      if (!v) return;
      voice = null;
      cancelAnimationFrame(v.raf);
      clearInterval(v.tick);
      clearTimeout(v.quiet);
      if (v.stream && v.stream.getTracks) v.stream.getTracks().forEach(function (t) { t.stop(); });
      if (v.ctx) { try { v.ctx.close(); } catch (e) { /* ignore */ } }
      try { v.rec.abort(); } catch (e) { /* ignore */ }
      composer.classList.remove('listening');
      input.readOnly = false;
      input.placeholder = inputPlaceholder;
      if (!keep && input.value !== v.before) {
        input.value = v.before;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (refocus && !touchOnly) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }

    voiceBtn.addEventListener('click', function () {
      if (voice) return;
      var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) {
        note('Voice input is not supported in this browser.');
        return;
      }
      var rec = new SR();
      var v = {
        rec: rec, before: input.value, bars: [], level: 0, last: 0, heardUntil: 0, talking: false,
        still: !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches),
      };
      var baseText = input.value ? input.value.replace(/\s+$/, '') + ' ' : '';
      rec.interimResults = true;
      rec.continuous = !touchOnly;  // Android repeats words when it listens on and on
      rec.lang = navigator.language || 'en-US';
      var armQuiet = function () {  // nobody talking: stop by itself, keep the words
        clearTimeout(v.quiet);
        v.quiet = setTimeout(function () { if (voice === v) stopVoice(true, true); }, 12000);
      };
      rec.onaudiostart = function () {  // the microphone is allowed: time starts now
        if (voice !== v || v.tick) return;
        var began = Date.now();
        v.tick = setInterval(function () {
          var sec = Math.floor((Date.now() - began) / 1000);
          voiceTime.textContent = Math.floor(sec / 60) + ':' + (sec % 60 < 10 ? '0' : '') + (sec % 60);
        }, 250);
        armQuiet();
        hearSound(v);
      };
      rec.onspeechstart = function () { v.talking = true; };
      rec.onspeechend = function () { v.talking = false; };
      rec.onresult = function (ev) {
        if (voice !== v) return;
        armQuiet();
        v.heardUntil = performance.now() + 500;
        var spoken = '';
        for (var i = 0; i < ev.results.length; i++) spoken += ev.results[i][0].transcript;
        input.value = (baseText + spoken.replace(/^\s+/, '')).slice(0, input.maxLength > 0 ? input.maxLength : 1000);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.scrollTop = input.scrollHeight;
      };
      rec.onerror = function (ev) {
        if (voice !== v || !ev) return;
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          note('Microphone permission is needed for voice input.');
        } else if (ev.error === 'audio-capture') {
          note('No microphone was found.');
        } else if (ev.error === 'network') {
          note('Voice input needs an internet connection. Please try again.');
        }
      };
      rec.onend = function () { if (voice === v) stopVoice(true, true); };
      voice = v;
      try {
        rec.start();
      } catch (e) {
        voice = null;
        return;
      }
      emojiPop.classList.remove('open');
      voiceTime.textContent = '0:00';
      composer.classList.add('listening');
      input.placeholder = 'Listening…';
      input.readOnly = true;
      voiceDone.focus({ preventScroll: true });
      v.raf = requestAnimationFrame(function (t) { drawWave(v, t); });
    });
    voiceDone.addEventListener('click', function () {
      if (!voice) return;
      // The last word may still be on its way: let the browser finish it, but never wait long.
      var v = voice;
      try { v.rec.stop(); } catch (e) { /* ignore */ }
      setTimeout(function () { if (voice === v) stopVoice(true, true); }, 700);
    });
    voiceCancel.addEventListener('click', function () { stopVoice(false, true); });
    form.addEventListener('keydown', function (e) {
      if (!voice || e.isComposing) return;
      if (e.key === 'Escape') {  // cancels the talking, not the whole chat
        e.preventDefault();
        e.stopPropagation();
        stopVoice(false, true);
      } else if (e.key === 'Enter' && e.target === input) {
        e.preventDefault();
        e.stopPropagation();
        voiceDone.click();
      }
    }, true);
    document.addEventListener('visibilitychange', function () { if (document.hidden) stopVoice(true); });

    var tools = el('div', 'composer-tools');
    if (showAttachments) tools.appendChild(attach);
    if (showEmoji) tools.appendChild(emojiBtn);
    if (showVoice) tools.appendChild(voiceBtn);
    var composerBar = el('div', 'composer-bar');
    composerBar.appendChild(tools);
    composerBar.appendChild(send);
    composerBar.appendChild(voiceBar);

    composer.appendChild(input);
    composer.appendChild(composerBar);
    form.appendChild(emojiPop);
    form.appendChild(composer);
    if (privacyUrl) { privacyEl = privacyLine(); form.appendChild(privacyEl); }

    // Shown instead of the message box once the team closes the conversation.
    var closedBar = el('div', 'closed-bar');
    closedBar.appendChild(el('p', null, 'This conversation has been closed.'));
    var reopenBtn = el('button', 'cta ghost hidden', 'Reopen ticket');
    reopenBtn.type = 'button';
    closedBar.appendChild(reopenBtn);
    var newConvBtn = el('button', 'cta', 'Start a new conversation');
    newConvBtn.type = 'button';
    closedBar.appendChild(newConvBtn);

    // "End chat" asks once first, in the same place, so a slip never ends a conversation.
    var endAsk = el('div', 'closed-bar end-ask');
    endAsk.setAttribute('role', 'group');
    endAsk.setAttribute('aria-label', 'End chat');
    var endAskText = el('p');
    var keepBtn = el('button', 'cta ghost', 'Keep chatting');
    keepBtn.type = 'button';
    var endBtn = el('button', 'cta', 'End chat');
    endBtn.type = 'button';
    var endRow = el('div', 'end-row');
    endRow.appendChild(keepBtn);
    endRow.appendChild(endBtn);
    endAsk.appendChild(endAskText);
    endAsk.appendChild(endRow);

    var ticketBanner = el('div', 'tbanner');
    chatView.appendChild(head);
    chatView.appendChild(chatSearchBar);
    chatView.appendChild(ticketBanner);
    chatView.appendChild(logWrap);
    chatView.appendChild(contact);
    chatView.appendChild(closedBar);
    chatView.appendChild(endAsk);
    logWrap.appendChild(form);
    // Keep room under the last message for the floating typing box, and the jump button above it.
    var fitToComposer = function () {
      var h = form.offsetHeight;
      var nearEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
      log.style.paddingBottom = (h ? h + 6 : 16) + 'px';
      log.style.setProperty('--low', (h ? Math.round(h / 2) : -12) + 'px');  // messages end behind the box
      jumpBtn.style.bottom = (h ? h + 6 : 12) + 'px';
      if (nearEnd) log.scrollTop = log.scrollHeight;
    };
    if (typeof ResizeObserver === 'function') new ResizeObserver(fitToComposer).observe(form);
    fitToComposer();
    panel.appendChild(homeView);
    panel.appendChild(msgsView);
    panel.appendChild(ticketsView);
    panel.appendChild(helpView);
    panel.appendChild(helpArtView);
    panel.appendChild(newsView);
    panel.appendChild(newsOneView);
    renderNewsDot();
    panel.appendChild(chatView);
    if (showPoweredBy) {
      var pb = el('div', 'powered-by');
      if (poweredByUrl) {
        var pba = el('a', '', poweredByText);
        pba.href = poweredByUrl;
        pba.target = '_blank';
        pba.rel = 'noopener noreferrer';
        pb.appendChild(pba);
      } else {
        pb.textContent = poweredByText;
      }
      panel.appendChild(pb);
    }
    root.appendChild(panel);
    root.appendChild(bubble);

    var typing = null;
    var activeView = 'home';

    function setView(name) {
      activeView = name;
      if (name !== 'chat') { setExpanded(false); stopVoice(true); }
      homeView.classList.toggle('active', name === 'home');
      msgsView.classList.toggle('active', name === 'messages');
      ticketsView.classList.toggle('active', name === 'tickets');
      helpView.classList.toggle('active', name === 'help');
      helpArtView.classList.toggle('active', name === 'help-article');
      newsView.classList.toggle('active', name === 'updates');
      newsOneView.classList.toggle('active', name === 'update');
      if (name === 'updates') showNews();
      chatView.classList.toggle('active', name === 'chat');
      if (name === 'help' && !helpQuery && !helpOpenCol) showHelpHome();
      if (name === 'home') renderSuggested();
      if ((name === 'home' || name === 'chat') && window.parent && window.parent !== window) {
        try {
          window.parent.postMessage({ type: 'instaflow-preview-view', view: name }, window.location.origin);
        } catch (e) {}
      }
      if (name === 'home' || name === 'messages' || name === 'tickets') loadMyTickets();
      if (name === 'chat') {
        start();
        if (state.started && isViewing()) markSeen();
        scroll();
        if (isViewing()) markSeen();
        if (panel.classList.contains('open')) {
          setTimeout(function () {
            (contact.classList.contains('show') ? nameField : input).focus();
          }, 30);
        }
      }
    }

    // Keep scroll gestures inside the chat from reaching page-level scroll hijackers.
    ['wheel', 'touchmove'].forEach(function (type) {
      panel.addEventListener(type, function (e) { e.stopPropagation(); }, { passive: true });
    });

    function safeHref(url) {
      return /^https?:\/\/\S+$/i.test(url) ? url : '';
    }
    // Numbered sources: "[1]" in a bot answer is a small badge; hover or tap shows the page.
    var citeMap = null;
    var citePop = null;
    var citeHideTimer = null;
    var citePinned = false; // opened by a click: stays until tapped again or elsewhere
    var LINK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';
    function hideCite() {
      citePinned = false;
      if (!citePop) return;
      citePop.classList.remove('show');
      var on = root.querySelector('.cite.active');
      if (on) on.classList.remove('active');
    }
    function showCite(btn, src) {
      clearTimeout(citeHideTimer);
      if (!citePop) {
        citePop = el('a', 'cite-pop');
        citePop.target = '_blank';
        citePop.rel = 'noopener noreferrer';
        citePop.addEventListener('mouseenter', function () { clearTimeout(citeHideTimer); });
        citePop.addEventListener('mouseleave', function () { if (!citePinned) citeHideTimer = setTimeout(hideCite, 180); });
        panel.appendChild(citePop);
        log.addEventListener('scroll', hideCite, { passive: true });
        root.addEventListener('click', function (e) {
          var t = e.target;
          if (citePop.classList.contains('show') && !(t && t.closest && (t.closest('.cite') || t.closest('.cite-pop')))) hideCite();
        });
      }
      var href = src.url ? safeHref(src.url) : '';
      var host = 'Help document';
      if (href) {
        try { host = new URL(href).host.replace(/^www\./, ''); } catch (e) { /* keep the default */ }
      }
      citePop.innerHTML = '';
      var hostRow = el('span', 'cite-host');
      hostRow.innerHTML = href ? LINK_ICON : FILE_ICON;
      hostRow.appendChild(el('span', null, host));
      citePop.appendChild(hostRow);
      citePop.appendChild(el('span', 'cite-title', String(src.label || 'Source')));
      if (href) citePop.href = href;
      else citePop.removeAttribute('href');
      citePop.classList.toggle('no-link', !href);
      var active = root.querySelector('.cite.active');
      if (active) active.classList.remove('active');
      btn.classList.add('active');
      citePop.classList.add('show');
      // Above the badge, kept inside the chat window.
      var pr = panel.getBoundingClientRect();
      var br = btn.getBoundingClientRect();
      var w = citePop.offsetWidth;
      var h = citePop.offsetHeight;
      var left = Math.max(8, Math.min(br.left - pr.left + br.width / 2 - w / 2, pr.width - w - 8));
      var top = br.top - pr.top - h - 8;
      if (top < 8) top = br.bottom - pr.top + 8;
      citePop.style.left = left + 'px';
      citePop.style.top = top + 'px';
    }
    function citeBadge(n, src) {
      var b = el('button', 'cite', String(n));
      b.type = 'button';
      b.setAttribute('aria-label', 'Source ' + n + ': ' + String(src.label || ''));
      b.addEventListener('mouseenter', function () { if (!citePinned) showCite(b, src); });
      b.addEventListener('mouseleave', function () { if (!citePinned) citeHideTimer = setTimeout(hideCite, 180); });
      b.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (citePinned && b.classList.contains('active')) { hideCite(); return; }
        showCite(b, src);
        citePinned = true;
      });
      return b;
    }
    function appendInline(parent, str) {
      var tokenRe = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*|`([^`]+)`|(https?:\/\/[^\s<]+)|\[(\d{1,2})\](?!\()/g;
      var last = 0;
      var m;
      while ((m = tokenRe.exec(str)) !== null) {
        if (m.index > last) parent.appendChild(document.createTextNode(str.slice(last, m.index)));
        if (m[1] && m[2]) {
          var href = safeHref(m[2]);
          if (href) {
            var a = el('a', null, m[1]);
            a.href = href;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            parent.appendChild(a);
          } else {
            parent.appendChild(document.createTextNode(m[0]));
          }
        } else if (m[3]) {
          parent.appendChild(el('strong', null, m[3]));
        } else if (m[4]) {
          parent.appendChild(el('code', null, m[4]));
        } else if (m[6]) {
          var cited = citeMap && citeMap[m[6]];
          if (cited) parent.appendChild(citeBadge(m[6], cited));
          else parent.appendChild(document.createTextNode(m[0]));
        } else if (m[5]) {
          var rawUrl = m[5];
          var trimmed = rawUrl.replace(/[.,;:!?)]+$/, '');
          var trail = rawUrl.slice(trimmed.length);
          var linkHref = safeHref(trimmed);
          if (linkHref) {
            var link = el('a', null, trimmed);
            link.href = linkHref;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            parent.appendChild(link);
            if (trail) parent.appendChild(document.createTextNode(trail));
          } else {
            parent.appendChild(document.createTextNode(rawUrl));
          }
        }
        last = tokenRe.lastIndex;
      }
      if (last < str.length) parent.appendChild(document.createTextNode(str.slice(last)));
    }
    function appendFormatted(container, text) {
      var lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
      var listEl = null;
      var listTag = null;
      var paraLines = [];

      function flushPara() {
        if (!paraLines.length) return;
        var p = el('p');
        paraLines.forEach(function (ln, idx) {
          if (idx > 0) p.appendChild(document.createElement('br'));
          appendInline(p, ln);
        });
        container.appendChild(p);
        paraLines = [];
      }
      function flushList() {
        if (listEl) {
          container.appendChild(listEl);
          listEl = null;
          listTag = null;
        }
      }

      lines.forEach(function (line) {
        var trimmed = line.trim();
        var ul = trimmed.match(/^(?:[-*•])\s+(.+)$/);
        var ol = trimmed.match(/^\d+\.\s+(.+)$/);
        if (ul) {
          flushPara();
          if (listTag !== 'ul') {
            flushList();
            listTag = 'ul';
            listEl = el('ul');
          }
          var liU = el('li');
          appendInline(liU, ul[1]);
          listEl.appendChild(liU);
        } else if (ol) {
          flushPara();
          if (listTag !== 'ol') {
            flushList();
            listTag = 'ol';
            listEl = el('ol');
          }
          var liO = el('li');
          appendInline(liO, ol[1]);
          listEl.appendChild(liO);
        } else if (!trimmed) {
          flushPara();
          flushList();
        } else {
          flushList();
          paraLines.push(line);
        }
      });
      flushPara();
      flushList();
    }

    var GROUP_MS = 2 * 60 * 1000; // same side within 2 minutes: one group, one time
    var GAP_MS = 15 * 60 * 1000; // 15+ minutes apart: a centred time label

    function formatBytes(bytes) {
      if (!bytes || typeof bytes !== 'number') return '';
      if (bytes < 1024) return bytes + ' B';
      if (bytes < 1048576) return Math.round(bytes / 1024) + ' KB';
      return (bytes / 1048576).toFixed(1) + ' MB';
    }

    function formatSeparator(ms) {
      try {
        var d = new Date(ms);
        var today = new Date();
        var yesterday = new Date(today.getTime() - 86400000);
        var clock = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        if (d.toDateString() === today.toDateString()) return 'Today ' + clock;
        if (d.toDateString() === yesterday.toDateString()) return 'Yesterday ' + clock;
        return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) + ' ' + clock;
      } catch (e) {
        return '';
      }
    }

    function formatClock(ms) {
      if (!ms) return '';
      try {
        return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      } catch (e) {
        return '';
      }
    }

    // --- Motion ----------------------------------------------------------------------------------
    // Only decoration: every element is in its final place first, then drawn on its way there.
    var SOFT = 'cubic-bezier(.32,.72,0,1)';
    function canMove() {
      return !!panel.animate && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }
    function px(n) { return Math.round(n * 10) / 10 + 'px'; }

    // The window grows out of the button, or shrinks back into it.
    // from: where the button is (or will be). Pressed again halfway: it turns around.
    var morph = null;
    function morphPanel(open, from, look) {
      if (!from || !from.width || !canMove()) return;
      panel.style.transition = 'none';
      var isOpen = panel.classList.contains('open');
      panel.classList.add('open');
      var to = panel.getBoundingClientRect();
      var corner = getComputedStyle(panel).borderTopLeftRadius || '0px';
      var style = getComputedStyle(panel);
      var shadow = style.boxShadow;
      var layer = style.zIndex;
      if (!isOpen) panel.classList.remove('open');
      // On computers the button sits below the window: start with the window moved over it.
      var dx = from.right > to.right ? from.right - to.right : from.left < to.left ? from.left - to.left : 0;
      var dy = from.bottom > to.bottom ? from.bottom - to.bottom : 0;
      var cut = [from.top - to.top - dy, to.right + dx - from.right, to.bottom + dy - from.bottom, from.left - to.left - dx];
      var button = {
        transform: 'translate(' + px(dx) + ',' + px(dy) + ')',
        clipPath: 'inset(' + cut.map(px).join(' ') + ' round ' + px(from.height / 2) + ')',
      };
      var whole = { transform: 'translate(0px,0px)', clipPath: 'inset(0px 0px 0px 0px round ' + corner + ')' };
      [button, whole].forEach(function (k) { k.opacity = 1; k.visibility = 'visible'; k.boxShadow = '0 0 0 transparent'; });

      var tint = el('div', 'morph-tint');
      tint.style.background = look.background;
      var icon = el('div', 'morph-icon');
      icon.style.cssText = 'top:' + px(cut[0]) + ';right:' + px(cut[1]) + ';bottom:' + px(cut[2]) + ';left:' + px(cut[3]);
      icon.innerHTML = look.html;
      tint.appendChild(icon);
      panel.appendChild(tint);

      // The growing shape cuts off the window's own shadow, so a separate one travels behind it
      // at the same pace. At full size both look the same, and the real one takes over unseen.
      var shade = null;
      if (shadow && shadow !== 'none') {
        shade = el('div', 'morph-shade');
        shade.style.cssText = 'left:' + to.left + 'px;top:' + to.top + 'px;width:' + to.width + 'px;height:' + to.height +
          'px;border-radius:' + corner + ';box-shadow:' + shadow + ';z-index:' + layer;
        root.insertBefore(shade, panel);
      }
      // Its corners are drawn stretched along the way, so they still look as round as the window's.
      var steps = [0, 0.06, 0.14, 0.25, 0.4, 0.65, 1].map(function (t) {
        var sx = from.width / to.width * (1 - t) + t;
        var sy = from.height / to.height * (1 - t) + t;
        var r = from.height / 2 * (1 - t) + (parseFloat(corner) || 0) * t;
        return {
          offset: open ? t : 1 - t,
          transform: 'translate(' + (from.left - to.left) * (1 - t) + 'px,' + (from.top - to.top) * (1 - t) + 'px) scale(' + sx + ',' + sy + ')',
          borderRadius: r / sx + 'px / ' + r / sy + 'px',
        };
      });
      if (!open) steps.reverse();

      var time = open ? 460 : 320;
      var pace = open ? 'cubic-bezier(.3,.9,.25,1)' : SOFT;
      var parts = open
        ? [
            panel.animate([button, whole], { duration: time, easing: pace }),
            tint.animate({ opacity: [1, 0] }, { duration: time * 0.55, easing: 'ease-out', fill: 'both' }),
            icon.animate({ opacity: [1, 0] }, { duration: time * 0.25, fill: 'both' }),
          ]
        : [
            panel.animate([whole, button], { duration: time, easing: pace }),
            tint.animate({ opacity: [0, 1] }, { duration: time * 0.6, easing: 'ease-in', fill: 'both' }),
            icon.animate({ opacity: [0, 0, 1] }, { duration: time * 0.8, fill: 'both' }),
          ];
      if (shade) parts.push(shade.animate(steps, { duration: time, easing: pace, fill: 'both' }));
      var mine = { parts: parts };
      morph = mine;
      parts[0].onfinish = function () {
        tint.remove();
        if (shade) shade.remove();
        if (morph !== mine) return;
        morph = null;
        void panel.offsetWidth;  // settle in place before the usual transitions are back
        panel.style.transition = '';
      };
      if (open) riseIn();
    }
    // The first screen comes up in order while the window grows.
    function riseIn() {
      var body = panel.querySelector('.home-body');
      if (activeView !== 'home' || !body) return;
      Array.prototype.slice.call(body.children, 0, 9).forEach(function (child, i) {
        if (child.classList.contains('home-cover')) return;  // part of the window: it stays put
        child.animate(
          { opacity: [0, 1], transform: ['translateY(18px)', 'none'] },
          { duration: 380, delay: 70 + i * 45, easing: SOFT, fill: 'backwards' }
        );
      });
    }

    // Run a change to the conversation; what was already there glides to its new place.
    var gliding = [];
    var glided = 0;  // how far the last message still had to come up
    function glide(change) {
      glided = 0;
      if (state.replaying || !isOnScreen() || !canMove()) { change(); return; }
      var kids = Array.prototype.slice.call(log.children, -14).filter(function (k) { return k !== typing; });
      var before = kids.map(function (k) { return k.getBoundingClientRect().top; });
      if (isNearBottom()) springs.rest();  // from where they are now, this takes over
      change();
      gliding.forEach(function (a) { a.cancel(); });  // still on its way: go on from where it is
      var after = kids.map(function (k) { return k.isConnected ? k.getBoundingClientRect().top : null; });
      gliding = [];
      kids.forEach(function (k, i) {
        var by = after[i] === null ? 0 : before[i] - after[i];
        glided = by;
        if (Math.abs(by) < 1) return;
        gliding.push(k.animate({ transform: ['translateY(' + px(by) + ')', 'none'] }, { duration: 380, easing: SOFT }));
      });
    }
    function isOnScreen() { return panel.classList.contains('open') && activeView === 'chat' && !document.hidden; }

    // Every new message opens the same way: a small bubble stretches into the full one. The text
    // only fades in: it is in its final place from the start.
    // An answer starts right where the typing dots are; the visitor's own message is the mirror
    // image, from its right end, coming up from the typing box together with the messages above.
    function stretchOpen(msg, dots) {
      if (!canMove()) return;
      msg.classList.add('opening');  // without its own small pop, which would be measured too
      var to = msg.getBoundingClientRect();
      if (!to.width) return;
      var corners = getComputedStyle(msg);
      var round = [corners.borderTopLeftRadius, corners.borderTopRightRadius, corners.borderBottomRightRadius, corners.borderBottomLeftRadius].join(' ');
      var time = msg.closest('.msg-group').querySelector('.msg-time');
      if (time) time.animate({ opacity: [0, 1] }, { duration: 200, delay: 260, fill: 'backwards' });
      var wide = dots ? dots.width : 58;
      var high = Math.min(to.height, dots ? dots.height : 38);
      var down = dots ? Math.max(0, Math.min(dots.top - to.top, to.height - high)) : to.height - high;
      var aside = px(Math.max(0, to.width - wide));
      Array.prototype.forEach.call(msg.children, function (child) {
        child.animate({ opacity: [0, 1] }, { duration: 220, delay: 90, easing: 'ease-out', fill: 'backwards' });
      });
      var ghost = null;
      if (dots) {
        ghost = el('span', 'dots-out');
        ghost.style.top = px(down);
        ghost.style.height = px(high);
        for (var i = 0; i < 3; i += 1) ghost.appendChild(el('span', 'typing-dot'));
        msg.insertBefore(ghost, msg.firstChild);  // last would give the last paragraph its gap back
        ghost.animate({ opacity: [1, 0] }, { duration: 130, fill: 'forwards' });
      } else {
        msg.animate({ opacity: [0, 1] }, { duration: 90, easing: 'ease-out' });
      }
      msg.animate(
        {
          transform: [dots ? 'translateX(' + px(dots.left - to.left) + ')' : 'translateY(' + px(Math.max(16, glided)) + ')', 'none'],
          clipPath: [
            'inset(' + px(down) + ' ' + (dots ? aside : '0px') + ' ' + px(Math.max(0, to.height - high - down)) + ' ' + (dots ? '0px' : aside) + ' round ' + round + ')',
            'inset(0px 0px 0px 0px round ' + round + ')',
          ],
        },
        { duration: 380, easing: SOFT }
      ).onfinish = function () { if (ghost) ghost.remove(); };
    }

    var scrollUnread = 0;
    function isNearBottom() { return log.scrollHeight - log.scrollTop - log.clientHeight < 64; }
    function syncJumpBtn() {
      var away = !isNearBottom() && log.scrollHeight > log.clientHeight + 40;
      jumpBtn.classList.toggle('show', away);
      if (!away && scrollUnread > 0) {
        scrollUnread = 0;
        jumpBadge.textContent = '';
        jumpBadge.classList.remove('show');
      }
    }
    log.addEventListener('scroll', syncJumpBtn, { passive: true });
    jumpBtn.addEventListener('click', function () {
      scrollUnread = 0;
      jumpBadge.textContent = '';
      jumpBadge.classList.remove('show');
      try { log.scrollTo({ top: log.scrollHeight, behavior: 'smooth' }); } catch (e) { log.scrollTop = log.scrollHeight; }
    });
    function scroll() { log.scrollTop = log.scrollHeight; syncJumpBtn(); }
    function agentAvatar(agent) {
      var av = el('span', 'msg-av');
      var src = safeHref(agent.avatar_url || '');
      if (src) {
        var img = el('img');
        img.src = src;
        img.alt = '';
        img.onerror = function () { av.textContent = agent.initials || typingInitials(agent.name); };
        av.appendChild(img);
      } else {
        av.textContent = agent.initials || typingInitials(agent.name);
      }
      return av;
    }

    // Messages hang together by soft springs: while the chat is scrolled by hand the gaps between
    // them open a little, more the faster it goes, and close again when it stops. One spring for
    // all of them, each moved by how far it is from the edge the chat moves to: gaps only ever
    // open, so messages never touch.
    var springs = (function () {
      var FINGER = { pull: 0.24, most: 36 };
      var WHEEL = { pull: 0.18, most: 28 };  // goes in steps, so a little less
      var SPEED = 12;
      var DAMPING = 0.75;  // under 1: a hair too far, then it settles, also when a finger pauses
      var LONG = 150;  // far more than is ever loaded: moving them would make a slow phone stutter
      var NEAR = 200;  // a fast flick brings messages in from this far before the next frame
      var feel = WHEEL;
      var byHand = -1e9;  // a flick goes on by itself after the finger is gone
      var last = 0;
      var moved = 0;
      var at = 0;
      var speed = 0;
      var frame = 0;
      var before = 0;
      var room = 0;
      var rows = [];
      var measured = null;
      var shifted = [];
      function calm(node) { node.style.translate = ''; node.style.willChange = ''; }
      function rest() {
        if (frame) cancelAnimationFrame(frame);
        frame = at = speed = moved = 0;
        byHand = -1e9;
        measured = null;
        shifted.forEach(calm);
        shifted = [];
      }
      // Offsets, not what is on screen: messages may be on their way somewhere at this moment.
      function measure() {
        var now = [log.childElementCount, log.scrollHeight, log.clientWidth, log.lastElementChild];
        if (measured && now.every(function (v, i) { return v === measured[i]; })) return;
        measured = now;
        room = parseFloat(getComputedStyle(log).paddingBottom) || 0;
        var from = log.offsetTop;
        rows = Array.prototype.map.call(log.children, function (node) {
          var top = node.offsetTop - from;
          return { node: node, top: top, bottom: top + node.offsetHeight };
        });
      }
      function step(time) {
        frame = 0;
        var left = Math.min(0.05, Math.max(0.001, (time - before) / 1000));
        before = time;
        at += moved * feel.pull;
        moved = 0;
        while (left > 0) {
          var dt = Math.min(left, 0.008);
          speed += (-SPEED * SPEED * at - 2 * DAMPING * SPEED * speed) * dt;
          at += speed * dt;
          left -= dt;
        }
        if (Math.abs(at) < 0.15 && Math.abs(speed) < 4) {
          var hand = byHand;
          rest();
          byHand = hand;  // maybe only a slow moment of the same scroll
          return;
        }
        measure();
        var high = log.clientHeight;
        var top = log.scrollTop;
        // Never past the free space under the last message, which would make the chat longer.
        var most = at > 0 ? Math.min(feel.most, Math.max(0, room - 4)) : feel.most;
        var swing = most > 0 ? most * Math.tanh(at / most) : 0;
        var seen = [];
        // The first message near the window, without going through a long chat one by one.
        var i = 0;
        for (var to = rows.length; i < to;) {
          var mid = (i + to) >> 1;
          if (rows[mid].bottom < top - NEAR) i = mid + 1; else to = mid;
        }
        for (; i < rows.length; i += 1) {
          var row = rows[i];
          if (row.top > top + high + NEAR) break;
          var part = Math.min(1, Math.max(0, (swing > 0 ? row.top - top : top + high - row.bottom) / high));
          if (shifted.indexOf(row.node) < 0) row.node.style.willChange = 'translate';
          row.node.style.translate = '0 ' + (swing * part).toFixed(2) + 'px';
          seen.push(row.node);
        }
        shifted.forEach(function (node) { if (seen.indexOf(node) < 0) calm(node); });
        shifted = seen;
        frame = requestAnimationFrame(step);
      }
      if (config.springy_messages !== false && 'translate' in log.style) {
        log.addEventListener('scroll', function () {
          // A phone bounces past the ends: that is not scrolling.
          var top = Math.min(Math.max(0, log.scrollTop), Math.max(0, log.scrollHeight - log.clientHeight));
          var by = top - last;
          last = top;
          var now = performance.now();
          if (now - byHand > 140 || !canMove()) return;
          byHand = now;
          if (!by || Math.abs(by) > log.clientHeight / 2) return;  // that far at once is a jump
          if (log.childElementCount > LONG) return;
          moved += by;
          if (!frame) {
            before = now;
            frame = requestAnimationFrame(step);
          }
        }, { passive: true });
        log.addEventListener('wheel', function (e) {
          if (e.ctrlKey) return;
          feel = WHEEL;
          byHand = performance.now();
        }, { passive: true });
        log.addEventListener('touchmove', function (e) {
          if (e.touches.length !== 1) return;
          feel = FINGER;
          byHand = performance.now();
        }, { passive: true });
        // With a mouse, a press is the scroll bar or a button: no longer the same scroll.
        logWrap.addEventListener('pointerdown', function (e) {
          if (e.pointerType !== 'touch') byHand = -1e9;
        }, { passive: true });
        jumpBtn.addEventListener('click', function () { byHand = -1e9; });
      }
      return { rest: rest };
    })();

    // agent: { name, initials, avatar_url } of the teammate who sent an Inbox reply.
    function add(role, text, sources, createdAtMs, agent) {
      var dots = typing && role !== 'lead' && isOnScreen() && (typing.classList.contains('typing') ? typing : typing.querySelector('.typing'));
      var dotsAt = dots ? dots.getBoundingClientRect() : null;
      var made;
      glide(function () { made = addNow(role, text, sources, createdAtMs, agent); });
      if (role === 'agent' && !state.replaying) setWaiting(false);
      else if (!state.replaying) askEmailSoon();
      if (!made) return;
      if (dotsAt) stretchOpen(made, dotsAt);
      else if (role === 'lead' && !state.replaying && isOnScreen() && !made.classList.contains('img-only')) stretchOpen(made, null);
    }
    function addNow(role, text, sources, createdAtMs, agent) {
      if (role === 'lead') springs.rest();
      var following = isNearBottom();  // before a long reply makes the bottom far away
      hideTyping();
      clearChoices();
      if (role === 'lead') { state.hasMessages = true; syncPrivacy(); }
      else state.replyCount = (state.replyCount || 0) + 1;
      var side = role === 'lead' ? 'me' : 'them';
      var who = role === 'agent' && agent && agent.name ? agent : null;
      // The bot and each teammate are separate senders: their messages never merge.
      var sender = role === 'lead' ? 'me' : role === 'agent' ? 'agent:' + (who ? who.name : '') : 'bot';
      var groups = log.querySelectorAll('.msg-group');
      var prev = groups.length ? groups[groups.length - 1] : null;
      var prevAt = prev ? Number(prev.getAttribute('data-at')) || 0 : 0;
      if (prevAt && createdAtMs && createdAtMs - prevAt >= GAP_MS) {
        var sepText = formatSeparator(createdAtMs);
        if (sepText) addLast(el('div', 'time-sep', sepText));
      }
      // "Rudra joined the conversation" when a person first replies, or another one takes over.
      if (who) {
        var agentGroups = log.querySelectorAll('[data-agent]');
        var lastAgent = agentGroups.length ? agentGroups[agentGroups.length - 1].getAttribute('data-agent') : null;
        if (lastAgent !== who.name) addLast(el('div', 'sys-note', who.name + ' joined the conversation'));
      }
      var sameRun =
        prev &&
        prev === lastItem() &&
        prev.getAttribute('data-sender') === sender &&
        (!prevAt || !createdAtMs || createdAtMs - prevAt < GROUP_MS);
      var group = el('div', 'msg-group' + (side === 'me' ? ' me' : '') + (sameRun ? ' cont' : ''));
      group.setAttribute('data-side', side);
      group.setAttribute('data-sender', sender);
      if (who) {
        group.setAttribute('data-agent', who.name);
        group.classList.add('agent');
      }
      if (createdAtMs) group.setAttribute('data-at', String(createdAtMs));
      if (sameRun) prev.classList.add('has-next');
      var list = Array.isArray(sources) ? sources : [];
      // Images a teammate sent from the Inbox: shown in the bubble, tap to open full size.
      var isDoc = function (s) { return /\.(pdf|docx?|xlsx?|pptx?|csv|txt|zip)(\?|$)/i.test(s.url || ''); };
      var images = list.filter(function (s) { return s && s.type === 'image' && safeHref(s.url) && !isDoc(s); });
      var files = list.filter(function (s) {
        return s && safeHref(s.url) && (s.type === 'file' || s.type === 'video' || (s.type === 'image' && isDoc(s)));
      });
      var articles = role === 'lead' ? [] : list.filter(function (s) { return s && s.type === 'article' && s.id; });
      var mediaOnly = !text && (images.length || files.length || articles.length);
      var bubbleEl = el('div', 'msg ' + (role === 'lead' ? 'me' : 'them') + (mediaOnly ? ' img-only' : ''));
      images.forEach(function (im) {
        var link = el('a', 'msg-img-link');
        link.href = safeHref(im.url);
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        var img = el('img', 'msg-img');
        img.src = safeHref(im.url);
        img.alt = 'Image';
        img.loading = 'lazy';
        img.addEventListener('load', scroll);
        link.appendChild(img);
        bubbleEl.appendChild(link);
      });
      // Documents (PDF, Word…) and videos: a file card that opens the file.
      files.forEach(function (f) {
        var card = el('a', 'msg-file');
        card.href = safeHref(f.url);
        card.target = '_blank';
        card.rel = 'noopener noreferrer';
        var tail = f.url.split('?')[0].split('/').pop() || '';
        try { tail = decodeURIComponent(tail); } catch (e) { /* keep it as is */ }
        var name = f.name || tail || (f.type === 'video' ? 'Video' : 'File');
        var ext = (name.split('.').pop() || '').toUpperCase();
        var icon = el('span', 'msg-file-icon');
        icon.innerHTML = FILE_ICON;
        var info = el('span', 'msg-file-info');
        info.appendChild(el('span', 'msg-file-name', name));
        var kind = f.type === 'video' ? 'Video' : ext && ext.length <= 5 ? ext : 'File';
        var size = formatBytes(f.size);
        info.appendChild(el('span', 'msg-file-sub', kind + (size ? ' · ' + size : '') + ' · Tap to open'));
        card.appendChild(icon);
        card.appendChild(info);
        bubbleEl.appendChild(card);
      });
      var buttons = list.filter(function (s) { return s && s.type === 'actions'; });
      sources = list.filter(function (s) { return s && (s.type === 'source' || !s.type); });
      var numbered = sources.filter(function (s) { return s && s.n; });
      citeMap = null;
      if (role !== 'lead' && numbered.length) {
        citeMap = {};
        numbered.forEach(function (s) { citeMap[String(s.n)] = s; });
      }
      if (text) appendFormatted(bubbleEl, text);
      articles.forEach(function (a) {
        var card = el('button', 'msg-file msg-article');
        card.type = 'button';
        var icon = el('span', 'msg-file-icon');
        icon.innerHTML = HELP_ICON;
        var info = el('span', 'msg-file-info');
        info.appendChild(el('span', 'msg-file-name', a.title || 'Help article'));
        if (a.description) info.appendChild(el('span', 'msg-file-desc', a.description));
        info.appendChild(el('span', 'msg-file-sub', 'Read article'));
        card.appendChild(icon);
        card.appendChild(info);
        card.addEventListener('click', function () { openArticle(Number(a.id), a.title); });
        bubbleEl.appendChild(card);
      });
      citeMap = null;
      if (numbered.length) sources = [];  // shown as numbered badges in the text instead
      if (role !== 'lead' && sources.length > 0) {
        var srcWrap = el('div', 'sources');
        srcWrap.appendChild(el('span', null, 'Sources:'));
        sources.forEach(function (s) {
          if (!s || !s.label) return;
          var href = s.url ? safeHref(s.url) : '';
          if (href) {
            var chip = el('a', 'source-chip', s.label);
            chip.href = href;
            chip.target = '_blank';
            chip.rel = 'noopener noreferrer';
            srcWrap.appendChild(chip);
          } else {
            srcWrap.appendChild(el('span', 'source-chip', s.label));
          }
        });
        bubbleEl.appendChild(srcWrap);
      }
      if (who) {
        // The teammate's name above their first message, their face beside the last one.
        if (!sameRun) group.appendChild(el('div', 'msg-author', who.name));
        var row = el('div', 'msg-row');
        row.appendChild(agentAvatar(who));
        row.appendChild(bubbleEl);
        group.appendChild(row);
      } else {
        if (role !== 'lead' && botName && !sameRun) {
          var named = el('div', 'msg-author bot', botName);
          if (!/\b(bot|ai|assistant)\b/i.test(botName)) named.appendChild(el('span', 'bot-tag', 'Bot'));
          group.appendChild(named);
        }
        group.appendChild(bubbleEl);
      }
      var timeStr = formatClock(createdAtMs);
      if (timeStr) group.appendChild(el('span', 'msg-time', timeStr));
      addLast(group);
      if (role === 'lead' && !state.replaying) renderAgentSeen();
      var lastButtons = buttons[buttons.length - 1];
      if (role !== 'lead' && lastButtons) {
        if (lastButtons.kind === 'rate') renderRating(lastButtons.ticket);
        else renderChoices(lastButtons.kind, lastButtons);
      }
      if (state.token && state.hasMessages && !state.replaying) upsertThread(state.token, text || (images.length ? '📷 Photo' : files.length ? '📄 ' + (files[0].name || 'File') : articles.length ? '📖 ' + (articles[0].title || 'Help article') : ''), state.visitorId, null, createdAtMs);
      if (!state.replaying && role !== 'lead' && !following) {
        scrollUnread += 1;
        jumpBadge.textContent = scrollUnread > 9 ? '9+' : String(scrollUnread);
        jumpBadge.classList.add('show');
        syncJumpBtn();
      } else {
        scroll();
        // A reply taller than the window: start at its first line, not at its end.
        var above = log.getBoundingClientRect().top + 14 - group.getBoundingClientRect().top;
        if (!state.replaying && role !== 'lead' && above > 0) { log.scrollTop -= above; syncJumpBtn(); }
      }
      return mediaOnly ? null : bubbleEl;
    }

    // --- Tickets: "Did this solve your issue?", raise-a-ticket form, ticket banner -------
    var CHOICES = {
      solved: [['Yes, that solved it', 'solved'], ['No, I still need help', 'not_solved']],
      raise_ticket: [['Yes, raise a ticket', 'raise'], ['No ticket, thanks', 'no_ticket']],
    };
    // While they wait for a person: one small, optional line to get the reply by email too, for
    // when they close the page. It stays under the newest message, so nothing moves around it.
    var emailAsk = null;
    var EMAIL_ASK_KEY = 'instaflow_email_ask_' + key;
    function askIsShown() { return Boolean(emailAsk && emailAsk.parentNode === log); }
    function addLast(node) { log.insertBefore(node, askIsShown() ? emailAsk : null); }
    function lastItem() { return askIsShown() ? emailAsk.previousElementSibling : log.lastElementChild; }
    function mayAskEmail() {
      if (!config.email_ask || !state.waiting || !state.ready || state.knownEmail || state.ticket || state.closed) return false;
      if (askIsShown() || contact.classList.contains('show') || log.querySelector('.tform')) return false;
      try { return window.localStorage.getItem(EMAIL_ASK_KEY) !== 'no'; } catch (e) { return true; }
    }
    function askEmailSoon() {
      clearTimeout(state.askTimer);
      if (!mayAskEmail()) return;
      // Buttons to choose from come first: only when those are left alone for a while.
      var busy = log.querySelector('.choices:not(.links)');
      state.askTimer = setTimeout(function () {
        if (!mayAskEmail()) return;
        if (typing || input.value.trim() || !isOnScreen()) { askEmailSoon(); return; }
        glide(showEmailAsk);
      }, busy ? 12000 : 2500);
    }
    function setWaiting(waiting) {
      state.waiting = Boolean(waiting);
      if (state.waiting) { askEmailSoon(); return; }
      clearTimeout(state.askTimer);
      // Answered: no need to ask any more, unless they are just filling it in.
      if (askIsShown() && !emailAsk.contains(root.activeElement) && !emailAsk.querySelector('input').value) hideEmailAsk();
    }
    function hideEmailAsk() {
      if (askIsShown()) glide(function () { emailAsk.remove(); });
      emailAsk = null;
    }
    function showEmailAsk() {
      var following = isNearBottom();
      var f = el('form', 'ask-mail');
      f.noValidate = true;
      var top = el('div', 'ask-mail-top');
      top.appendChild(el('span', null, 'Want the reply by email too?'));
      var no = el('button', 'ask-mail-no', '×');
      no.type = 'button';
      no.setAttribute('aria-label', 'No thanks');
      top.appendChild(no);
      var row = el('div', 'ask-mail-row');
      var field = el('input', 'field');
      field.type = 'email';
      field.placeholder = 'you@example.com';
      field.maxLength = 256;
      field.autocomplete = 'email';
      field.setAttribute('aria-label', 'Your email');
      var save = el('button', 'ask-mail-save', 'Save');
      save.type = 'submit';
      row.appendChild(field);
      row.appendChild(save);
      var err = el('div', 'tform-err');
      err.setAttribute('role', 'alert');
      f.appendChild(top);
      f.appendChild(row);
      f.appendChild(err);
      function fail(why) {
        var low = isNearBottom();
        err.textContent = why;
        if (low) scroll();
      }
      no.addEventListener('click', function () {
        try { window.localStorage.setItem(EMAIL_ASK_KEY, 'no'); } catch (e) { /* asked again next time */ }
        hideEmailAsk();
      });
      f.addEventListener('submit', function (e) {
        e.preventDefault();
        var email = field.value.trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { fail('Please enter a valid email.'); field.focus(); return; }
        err.textContent = '';
        save.disabled = true;
        postJson('/api/widget/email', { token: state.token, email: email })
          .then(function (data) {
            state.knownEmail = true;
            var said = data.status === 'known' ? 'We’ll email you the reply too.' : 'We’ll email the reply to ' + email + ' too.';
            glide(function () {
              addLast(el('div', 'sys-note', '✓ ' + said));
              f.remove();
            });
            emailAsk = null;
            input.focus({ preventScroll: true });
          })
          .catch(function (error) { fail(error.message); })
          .finally(function () { save.disabled = false; });
      });
      log.appendChild(f);
      emailAsk = f;
      if (following) scroll();
    }
    function clearChoices() {
      var old = log.querySelectorAll('.choices:not(.links)');
      for (var i = 0; i < old.length; i++) old[i].remove();
    }
    function renderChoices(kind, button) {
      if (kind === 'choices') { renderFlowChoices(button); return; }
      var options = CHOICES[kind];
      if (!options || state.closed) return;
      var wrap = el('div', 'choices');
      options.forEach(function (opt) {
        var b = el('button', 'choice', opt[0]);
        b.type = 'button';
        b.addEventListener('click', function () {
          wrap.remove();
          if (opt[1] === 'raise') { openTicketForm(); return; }
          add('lead', opt[0]);
          sendAction(opt[1]);
        });
        wrap.appendChild(b);
      });
      addLast(wrap);
    }
    // An automation's own buttons: links open a page and stay in the chat; quick replies are sent
    // as the visitor's words and go away once the chat moves on.
    function renderFlowChoices(button) {
      var links = el('div', 'choices links');
      (Array.isArray(button.links) ? button.links : []).forEach(function (l) {
        var href = l && l.title ? safeHref(l.url) : '';
        if (!href) return;
        var a = el('a', 'choice', l.title);
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.style.textDecoration = 'none';
        links.appendChild(a);
      });
      if (links.childNodes.length) addLast(links);
      if (state.closed) return;
      var wrap = el('div', 'choices');
      (Array.isArray(button.options) ? button.options : []).forEach(function (title) {
        var b = el('button', 'choice', String(title));
        b.type = 'button';
        b.addEventListener('click', function () { sendChatText(String(title), false); });
        wrap.appendChild(b);
      });
      if (wrap.childNodes.length) addLast(wrap);
    }
    function postJson(path, body) {
      return fetch(base + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (data) {
          if (!r.ok) throw new Error(typeof data.detail === 'string' ? data.detail : 'Something went wrong. Please try again.');
          return data;
        });
      });
    }
    function sendAction(action) {
      if (!state.token) return;
      showTyping();
      postJson('/api/widget/action', { token: state.token, action: action })
        .catch(function (err) { hideTyping(); note(err.message); });
    }
    function formatDue(ms) {
      try {
        return new Date(ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
      } catch (e) { return ''; }
    }
    var STATUS_TEXT = { open: 'Open', pending: 'Waiting for you', resolved: 'Resolved', closed: 'Closed' };

    // Star rating card, shown under a resolved ticket or when a normal chat is closed.
    function renderRating(number) {
      var isChat = number === 'chat';
      if (isChat) {
        if (!state.closed || state.chatRated || !state.hasMessages) return;
        if (state.lastTicket && state.lastTicket.status === 'resolved' && !state.lastTicket.rating) return;
      } else {
        var last = state.lastTicket;
        if (!number || !last || last.number !== number || last.rating) return;
      }
      var old = log.querySelectorAll('.rate');
      for (var i = 0; i < old.length; i++) old[i].remove();
      var card = el('div', 'rate');
      card.appendChild(el('div', 'rate-title', customCsatPrompt || 'How did we do?'));
      var stars = el('div', 'stars');
      var chosen = 0;
      var buttons = [];
      function paint(n) { buttons.forEach(function (b, idx) { b.classList.toggle('on', idx < n); }); }
      for (var s = 1; s <= 5; s++) {
        (function (n) {
          var b = el('button', 'star', '★');
          b.type = 'button';
          b.setAttribute('aria-label', n + ' star' + (n > 1 ? 's' : ''));
          b.addEventListener('mouseenter', function () { paint(n); });
          b.addEventListener('mouseleave', function () { paint(chosen); });
          b.addEventListener('click', function () {
            chosen = n;
            paint(n);
            extra.style.display = 'flex';
            comment.focus({ preventScroll: true });
            scroll();  // "Send rating" must be in view
          });
          buttons.push(b);
          stars.appendChild(b);
        })(s);
      }
      card.appendChild(stars);
      var extra = el('form');
      extra.style.cssText = 'display:none;flex-direction:column;gap:8px';
      var comment = el('textarea', 'field');
      comment.rows = 2;
      comment.maxLength = 1000;
      comment.placeholder = 'Anything to add? (optional)';
      comment.setAttribute('aria-label', 'Comment (optional)');
      var err = el('div', 'tform-err');
      var submit = el('button', 'send', 'Send rating');
      submit.type = 'submit';
      extra.appendChild(comment);
      extra.appendChild(err);
      extra.appendChild(submit);
      card.appendChild(extra);
      extra.addEventListener('submit', function (e) {
        e.preventDefault();
        if (!chosen) return;
        submit.disabled = true;
        var text = comment.value.trim();
        postJson('/api/widget/rate', { token: state.token, ticket: number, rating: chosen, comment: text || null })
          .then(function (data) {
            card.remove();
            if (isChat) state.chatRated = true;
            else state.lastTicket = data.ticket;
            add('lead', 'Rated ' + new Array(chosen + 1).join('⭐') + ' (' + chosen + '/5)' + (text ? ': ' + text : ''), null, Date.now());
            if (!isChat) showTyping();
          })
          .catch(function (error) { err.textContent = error.message; })
          .finally(function () { submit.disabled = false; });
      });
      addLast(card);
      scroll();
    }

    function setLastTicket(t) {
      state.lastTicket = t || null;
      var reopenable = Boolean(t && t.status === 'resolved' && t.can_reopen !== false);
      reopenBtn.classList.toggle('hidden', !reopenable);
      closedBar.querySelector('p').textContent = reopenable
        ? 'Ticket #' + t.number + ' is resolved. Not fixed? Reopen it within 3 days.'
        : state.ended ? 'You ended this chat.' : 'This conversation has been closed.';
    }

    reopenBtn.addEventListener('click', function () {
      var t = state.lastTicket;
      if (!t) return;
      reopenBtn.disabled = true;
      postJson('/api/widget/reopen', { token: state.token, ticket: t.number })
        .then(function (data) {
          add('lead', 'Reopen ticket');
          setLastTicket(data.ticket);
          setTicket(data.ticket);
          showClosed(false);
        })
        .catch(function (error) { note(error.message); })
        .finally(function () { reopenBtn.disabled = false; });
    });

    // "Your tickets" in the Tickets tab, shown only when the visitor has 1+ tickets.
    function loadMyTickets() {
      var tokens = threads.map(function (t) { return t.token; });
      if (state.token && tokens.indexOf(state.token) < 0) tokens.unshift(state.token);
      if (!tokens.length) {
        myTickets.textContent = '';
        setTicketsTabVisible(false);
        return;
      }
      postJson('/api/widget/tickets', { tokens: tokens.slice(0, 25) })
        .then(function (data) {
          myTickets.textContent = '';
          if (!data.tickets || !data.tickets.length) {
            setTicketsTabVisible(false);
            if (activeView === 'tickets') setView('messages');
            return;
          }
          setTicketsTabVisible(true);
          data.tickets.forEach(function (t) {
            var row = el('button', 'my-ticket');
            row.type = 'button';
            var main = el('div', 'my-ticket-main');
            main.appendChild(el('div', 'my-ticket-num', '#' + t.number));
            main.appendChild(el('div', 'my-ticket-sub', t.subject || ''));
            row.appendChild(main);
            row.appendChild(el('span', 'tpill ' + t.status, STATUS_TEXT[t.status] || t.status));
            row.addEventListener('click', function () {
              if (state.token !== t.token) {
                state.token = t.token;
                saveToken(t.token);
                disconnect();
                state.started = false;
                log.textContent = '';
              }
              setView('chat');
            });
            myTickets.appendChild(row);
          });
        })
        .catch(function () { myTickets.textContent = ''; });
    }

    function setTicket(t) {
      state.ticket = t && (t.status === 'open' || t.status === 'pending') ? t : null;
      if (state.ticket) hideEmailAsk();
      if (t) {
        setTicketsTabVisible(true);
        loadMyTickets();
      }
      ticketBanner.textContent = '';
      ticketBanner.classList.toggle('show', Boolean(state.ticket));
      if (!state.ticket) return;
      ticketBanner.appendChild(el('span', 'tbadge', 'Ticket #' + state.ticket.number));
      var pending = state.ticket.status === 'pending';
      ticketBanner.appendChild(el('span', 'tpill' + (pending ? ' pending' : ''), pending ? 'Waiting for you' : 'Open'));
      if (state.ticket.due_at_ms) ticketBanner.appendChild(el('span', null, 'Reply by ' + formatDue(state.ticket.due_at_ms)));
    }
    function openTicketForm() {
      if (state.ticket) { note('You already have ticket #' + state.ticket.number + '. Our team will reply soon.'); return; }
      hideEmailAsk();  // the form asks for the email itself
      var f = el('form', 'tform');
      f.appendChild(el('div', 'tform-title', 'Raise a ticket'));
      var back = backText();
      f.appendChild(el('p', 'tform-hint', back
        ? back + ' and will reply then.'
        : customAwayText || 'Our team will reply within 24 hours.'));
      var emailIn = null;
      var phoneIn = null;
      var alwaysAsk = Boolean(config.always_ask_ticket_contact);
      if (!state.knownEmail || alwaysAsk) {
        emailIn = el('input', 'field');
        emailIn.type = 'email';
        emailIn.placeholder = 'Your email';
        emailIn.required = true;
        emailIn.maxLength = 256;
        emailIn.autocomplete = 'email';
        emailIn.setAttribute('aria-label', 'Your email');
        f.appendChild(emailIn);
      }
      if (!state.knownPhone || alwaysAsk) {
        phoneIn = el('input', 'field');
        phoneIn.type = 'tel';
        phoneIn.placeholder = 'Phone number (with country code)';
        phoneIn.required = true;
        phoneIn.maxLength = 32;
        phoneIn.autocomplete = 'tel';
        phoneIn.inputMode = 'tel';
        phoneIn.setAttribute('aria-label', 'Your phone number');
        f.appendChild(phoneIn);
      }
      var videoIn = el('input', 'field');
      videoIn.type = 'url';
      videoIn.placeholder = 'Screen recording link (optional)';
      videoIn.maxLength = 1000;
      videoIn.setAttribute('aria-label', 'Screen recording link (optional)');
      f.appendChild(videoIn);
      f.appendChild(el('p', 'tform-hint', 'Recorded your screen? Paste a Loom, Google Drive or YouTube link.'));
      var err = el('div', 'tform-err');
      f.appendChild(err);
      var row = el('div', 'tform-row');
      var cancel = el('button', 'tform-cancel', 'Cancel');
      cancel.type = 'button';
      var submit = el('button', 'send', 'Raise ticket');
      submit.type = 'submit';
      row.appendChild(cancel);
      row.appendChild(submit);
      f.appendChild(row);
      cancel.addEventListener('click', function () { f.remove(); renderChoices('raise_ticket'); scroll(); askEmailSoon(); });
      f.addEventListener('submit', function (e) {
        e.preventDefault();
        err.textContent = '';
        submit.disabled = true;
        postJson('/api/widget/ticket', {
          token: state.token,
          email: emailIn ? emailIn.value : null,
          phone: phoneIn ? phoneIn.value : null,
          video_url: videoIn.value.trim() || null,
        })
          .then(function (data) {
            f.remove();
            if (emailIn) state.knownEmail = true;
            if (phoneIn) state.knownPhone = true;
            setTicket(data.ticket);
            if (data.existing) note('You already have ticket #' + data.ticket.number + '.');
          })
          .catch(function (error) { err.textContent = error.message; })
          .finally(function () { submit.disabled = false; });
      });
      addLast(f);
      scroll();
      setTimeout(function () { (emailIn || phoneIn || videoIn).focus(); }, 30);
    }
    // "We're back tomorrow at 10 am", in the visitor's own time. Empty while the team's hours are on.
    function backText() {
      var at = config.back_time && state.backAt;
      if (!at || at <= Date.now()) return '';
      var d = new Date(at), today = new Date();
      today.setHours(0, 0, 0, 0);
      var day = new Date(at);
      day.setHours(0, 0, 0, 0);
      var ahead = Math.round((day - today) / 86400000);
      var name = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getDay()];
      var min = d.getMinutes();
      var when = ((d.getHours() % 12) || 12) + (min ? ':' + (min < 10 ? '0' : '') + min : '') + (d.getHours() < 12 ? '\u00a0am' : '\u00a0pm');
      return "We're back " + (ahead <= 0 ? 'today' : ahead === 1 ? 'tomorrow' : (ahead >= 7 ? 'next ' : '') + name) + ' at\u00a0' + when;
    }
    // One line at a time, so two promises never clash: online: how fast the team replies. Closed:
    // when it is back. Otherwise (open, but nobody online): the away text.
    // reply: "replies in under an hour" etc., worked out from real reply times (or null).
    function setTeamLive(live, reply, backAt) {
      if (backAt !== undefined) state.backAt = backAt;
      state.teamLive = Boolean(live);
      if (typeof reply === 'string' && reply) state.replyTime = reply;
      titleDot.classList.toggle('on', state.teamLive);
      statusFold.classList.toggle('folded', state.teamLive);
      var awayText = backText() || customAwayText || customResponseTime || 'We reply within 24 hours';
      if (!statusRow.firstChild) {
        statusRow.appendChild(el('span', 'dot away'));
        statusRow.appendChild(el('span', null, awayText));
      } else if (statusRow.lastChild) {
        statusRow.lastChild.textContent = awayText;
      }
      homeStatus.textContent = '';
      homeStatus.appendChild(el('span', 'dot' + (live ? '' : ' away')));
      homeStatus.appendChild(
        el(
          'span',
          null,
          live
            ? (customResponseTime || ('Online · ' + (state.replyTime || 'replies in a few minutes')))
            : awayText,
        ),
      );
    }
    function refreshPresence() {
      fetch(base + '/api/widget/' + encodeURIComponent(key) + '/presence')
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) { if (d) setTeamLive(d.team_live, d.reply_time, d.back_at_ms); })
        .catch(function () { /* keep the last known status */ });
    }
    setInterval(function () { if (panel.classList.contains('open')) refreshPresence(); }, 30000);
    function note(text) { addLast(el('div', 'note', text)); scroll(); }
    function typingInitials(name) {
      var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
      if (!parts.length) return 'T';
      if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
      return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }
    function showTyping(info) {
      var who = info && info.name ? String(info.name) : '';
      if (typing && typing === lastItem() && typing.getAttribute('data-who') === who) {
        // Still typing: keep the same dots, or they would jump at every key press.
        clearTimeout(state.typingTimer);
        state.typingTimer = setTimeout(hideTyping, who ? 4000 : 25000);
        return;
      }
      glide(function () { showTypingNow(info); });
      if (typing) typing.setAttribute('data-who', who);
    }
    function showTypingNow(info) {
      hideTyping();
      var bubble = el('div', 'typing');
      bubble.setAttribute('aria-label', 'Typing');
      bubble.appendChild(el('span', 'typing-dot'));
      bubble.appendChild(el('span', 'typing-dot'));
      bubble.appendChild(el('span', 'typing-dot'));
      if (info && info.name) {
        var row = el('div', 'typing-row');
        var av = el('div', 'typing-av');
        if (info.avatar_url && /^(https?:|\/)/.test(String(info.avatar_url))) {
          var img = document.createElement('img');
          img.src = String(info.avatar_url);
          img.alt = String(info.name);
          av.appendChild(img);
        } else {
          av.textContent = typingInitials(info.name);
        }
        var col = el('div', 'typing-col');
        row.appendChild(av);
        row.appendChild(bubble);
        col.appendChild(row);
        col.appendChild(el('div', 'typing-label', String(info.name) + ' is typing…'));
        typing = col;
        addLast(typing);
        scroll();
        state.typingTimer = setTimeout(hideTyping, 4000);
        return;
      }
      typing = bubble;
      addLast(typing);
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
    function showClosed(closed) {
      state.closed = closed;
      if (!closed) state.ended = false;
      endAsk.classList.remove('show');
      setLastTicket(state.lastTicket);
      closedBar.classList.toggle('show', closed);
      if (closed) {
        form.classList.add('hide');
        renderRating('chat');
      } else {
        state.chatRated = false;
        if (!state.lastTicket || state.lastTicket.status !== 'resolved') {
          var old = log.querySelectorAll('.rate');
          for (var i = 0; i < old.length; i++) old[i].remove();
        }
        if (!contact.classList.contains('show')) form.classList.remove('hide');
      }
      scroll();
    }

    function _msgKey(m) {
      if (!m) return '';
      return String(m.created_at_ms || '') + ':' + String(m.role || '') + ':' + String(m.text || '').slice(0, 24);
    }

    function stopPoll() {
      if (state.pollTimer) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
      }
    }

    function syncMissedMessages() {
      if (!state.token || state.syncInFlight) return;
      state.syncInFlight = true;
      var reqToken = state.token;
      postSession({})
        .then(function (data) {
          if (!data || data.token !== reqToken || !Array.isArray(data.messages)) return;
          var last = data.messages.length ? data.messages[data.messages.length - 1] : null;
          var serverKey = _msgKey(last);
          if (serverKey === state.lastMsgKey) return;
          applySession(data);
        })
        .catch(function () { /* keep retrying while disconnected */ })
        .then(function () { state.syncInFlight = false; });
    }

    function disconnect() {
      stopPoll();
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
      socket.onopen = function () {
        state.retry = 0;
        stopPoll();
        if (state.hadDisconnect) {
          state.hadDisconnect = false;
          syncMissedMessages();
        }
      };
      socket.onmessage = function (e) {
        try {
          var m = JSON.parse(e.data);
          if (m && m.type === 'deleted') {
            // The team deleted this conversation: drop it and start fresh.
            hideTyping();
            deleteThread(state.token);
            if (panel.classList.contains('open')) start();
            return;
          }
          if (m && m.type === 'status') {
            // Closed by the team: show it right away. Snoozing is internal, so ignore it.
            if (m.status === 'closed') { if (!state.closed) { hideTyping(); showClosed(true); } }
            else if (m.status === 'open' && state.closed) showClosed(false);
            return;
          }
          if (m && m.type === 'typing') {
            var typingName = m.name || 'Someone from the team';
            showTyping({ name: typingName, avatar_url: m.avatar_url || null });
            state.humanHandoff = true;
            if (!state.assignedAgent && (m.avatar_url || typingName !== 'Someone from the team')) {
              state.assignedAgent = {
                name: typingName,
                initials: typingInitials(typingName),
                avatar_url: m.avatar_url || null,
              };
            }
            renderHeadAvatar();
            syncCurrentThreadHandoff();
            return;
          }
          if (m && m.type === 'ticket') {
            setTicket(m.ticket);
            setLastTicket(m.ticket);
            if (m.ticket) {
              state.humanHandoff = true;
              renderHeadAvatar();
              syncCurrentThreadHandoff();
            }
            return;
          }
          if (m && m.type === 'seen') {
            state.agentSeenAt = Math.max(state.agentSeenAt || 0, Number(m.at_ms) || 0);
            renderAgentSeen();
            return;
          }
          if (m && m.type === 'waiting') { setWaiting(m.waiting); return; }
          if (m && m.type === 'handoff') {
            if (m.bot_paused === false) setWaiting(false);
            state.humanHandoff = Boolean(m.human_handoff);
            if (typeof m.bot_paused === 'boolean') state.botPaused = m.bot_paused;
            // Given to someone else, or back to the bot: whoever was here before has left.
            if (!m.agent || !state.assignedAgent || m.agent.name !== state.assignedAgent.name) state.joined = [];
            state.assignedAgent = m.agent || null;
            renderHeadAvatar();
            syncCurrentThreadHandoff();
            return;
          }
          var hasImage = m && Array.isArray(m.sources) && m.sources.some(function (x) { return x && (x.type === 'image' || x.type === 'file' || x.type === 'video' || x.type === 'article'); });
          if (m && m.role === 'bot' && state.ended) return;  // it was still writing when they left
          if (m && (m.text || hasImage)) {
            if (m.role === 'agent') {
              state.humanHandoff = true;
              state.botPaused = true;
              if (m.agent && !state.assignedAgent) state.assignedAgent = m.agent;
              personJoined(m.agent);
              renderHeadAvatar();
              syncCurrentThreadHandoff();
            }
            var msgAt = m.created_at_ms || Date.now();
            add(m.role, m.text || '', m.sources, msgAt, m.agent);
            state.lastMsgKey = _msgKey({ created_at_ms: msgAt, role: m.role, text: m.text || '' });
            if (m.role !== 'lead') onLiveReply(m);
          }
        } catch (err) { /* ignore malformed frames */ }
      };
      socket.onclose = function (e) {
        if (e.code === 4401 || e.code === 4403) return;
        state.hadDisconnect = true;
        if (!state.pollTimer) {
          state.pollTimer = setInterval(function () {
            if (!document.hidden && panel.classList.contains('open')) syncMissedMessages();
          }, 5000);
        }
        state.retry = Math.min(state.retry + 1, 4);
        var delay = Math.min(1000 * Math.pow(2, state.retry), 15000);
        setTimeout(function () { if (state.socket === socket) connect(); }, delay);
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
      var prevToken = state.token;
      var changed = data.token !== state.token;
      state.token = data.token;
      state.visitorId = data.visitor_id || state.visitorId || null;
      saveToken(data.token);
      state.hasMessages = Boolean(data.messages && data.messages.length);
      state.humanHandoff = Boolean(data.human_handoff);
      state.botPaused = Boolean(data.bot_paused);
      state.assignedAgent = data.assigned_agent || null;
      state.joined = [];
      state.headFaces = 0;
      (data.messages || []).forEach(function (m) {
        if (m.role === 'agent') personJoined(m.agent);
        else if (m.role === 'bot') state.joined = [];
      });
      if (!state.humanHandoff) state.joined = [];  // given back to the bot
      state.agentSeenAt = Number(data.agent_seen_at_ms) || 0;
      state.chatRated = Boolean(data.chat_rated);
      state.sentSeenAt = 0;
      renderHeadAvatar();
      renderHomeHeadline();
      syncCurrentThreadHandoff();
      log.textContent = '';
      setLastTicket(data.last_ticket);
      state.replaying = true;
      var greetingLines = String(config.greeting || '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
      if (greetingLines.length === 0 && config.greeting) greetingLines = [config.greeting];
      greetingLines.forEach(function (line) { add('bot', line, null, null); });
      data.messages.forEach(function (m) { add(m.role, m.text, m.sources, m.created_at_ms, m.agent); });
      state.lastMsgKey = _msgKey(data.messages.length ? data.messages[data.messages.length - 1] : null);
      state.replaying = false;
      state.ready = true;
      renderAgentSeen();
      noteMissed(data.messages);
      if (state.hasMessages) {
        var lastMsg = data.messages[data.messages.length - 1];
        upsertThread(
          data.token,
          lastMsg.text,
          state.visitorId,
          prevToken,
          lastMsg.created_at_ms || Date.now()
        );
      }
      state.knownEmail = Boolean(data.known_email);
      state.knownPhone = Boolean(data.known_phone);
      setTicket(data.ticket);
      setTeamLive(data.team_live, data.reply_time, data.back_at_ms);
      state.ended = false;
      syncPrivacy();
      showContactForm(Boolean(data.needs_contact));
      showClosed(data.conversation_status === 'closed' && !data.needs_contact);
      setWaiting(data.waiting);
      scroll();  // the closed bar or contact form may have shrunk the message area
      if (changed || !state.socket) { disconnect(); connect(); }
      if (pendingStarterPrompt && state.token && !contact.classList.contains('show')) {
        var promptToSend = pendingStarterPrompt;
        pendingStarterPrompt = '';
        input.value = promptToSend;
        send.disabled = false;
        form.dispatchEvent(new Event('submit', { cancelable: true }));
      }
    }

    function start(tries) {
      tries = tries || 0;
      if (state.started && !tries) return;
      state.started = true;
      postSession({})
        .then(applySession)
        .catch(function () {
          // Busy or briefly unreachable: try again quietly before giving up (QA I-05).
          if (tries < 3) {
            setTimeout(function () { start(tries + 1); }, 2000 * Math.pow(2, tries));
            return;
          }
          state.started = false;
          note('Chat is unavailable right now. Please try again later.');
        });
    }

    function setExpanded(expanded) {
      panel.classList.toggle('expanded', expanded);
      expandItem.innerHTML = (expanded ? COLLAPSE_ICON : EXPAND_ICON) + '<span>' + (expanded ? 'Collapse window' : 'Expand window') + '</span>';
    }

    var proactiveBubble = el('div', 'np');
    proactiveBubble.setAttribute('role', 'status');
    root.appendChild(proactiveBubble);
    proactiveBubble.addEventListener('click', function () {
      proactiveBubble.classList.remove('show');
      toggle(true);
      setView('chat');
    });
    function resolveProactiveRule() {
      var pathAndQuery = (window.location.pathname || '/') + (window.location.search || '');
      var fullHref = window.location.href || pathAndQuery;
      for (var i = 0; i < proactiveRules.length; i++) {
        var r = proactiveRules[i];
        var m = r.match.toLowerCase();
        var hay = (m.indexOf('://') !== -1 ? fullHref : pathAndQuery).toLowerCase();
        var matched = false;
        if (m.indexOf('*') !== -1) {
          var escaped = m.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
          try { matched = new RegExp('^' + escaped + '$').test(hay) || new RegExp(escaped).test(hay); } catch (e) { matched = false; }
        } else {
          matched = hay.indexOf(m) !== -1;
        }
        if (matched) return { message: r.message, delayMs: r.delayMs != null ? r.delayMs : proactiveDelayMs };
      }
      return { message: proactiveMessage, delayMs: proactiveDelayMs };
    }
    var activeProactive = resolveProactiveRule();
    if (proactiveEnabled && activeProactive.message) {
      var proactiveDismissedKey = 'instaflow_proactive_dismissed_' + key;
      var alreadyDismissed = false;
      try { alreadyDismissed = window.sessionStorage.getItem(proactiveDismissedKey) === '1'; } catch (e) {}
      if (!alreadyDismissed) {
        setTimeout(function () {
          if (panel.classList.contains('open') || preview.classList.contains('show')) return;
          proactiveBubble.textContent = '';
          proactiveBubble.appendChild(makeAvatar());
          var pBody = el('div', 'np-body');
          pBody.appendChild(el('div', 'np-name', botName || config.title));
          pBody.appendChild(el('div', 'np-text', activeProactive.message));
          proactiveBubble.appendChild(pBody);
          var pClose = el('button', 'np-close', '×');
          pClose.type = 'button';
          pClose.setAttribute('aria-label', 'Dismiss');
          pClose.addEventListener('click', function (e) {
            e.stopPropagation();
            proactiveBubble.classList.remove('show');
            try { window.sessionStorage.setItem(proactiveDismissedKey, '1'); } catch (err) {}
          });
          proactiveBubble.appendChild(pClose);
          proactiveBubble.classList.add('show');
        }, activeProactive.delayMs);
      }
    }

    var phoneQuery = window.matchMedia ? window.matchMedia('(max-width: 480px)') : null;
    var savedOverflow = null;
    function lockPage(lock) {
      var docEl = document.documentElement;
      if (lock && savedOverflow === null) {
        savedOverflow = docEl.style.overflow;
        docEl.style.overflow = 'hidden';
      } else if (!lock && savedOverflow !== null) {
        docEl.style.overflow = savedOverflow;
        savedOverflow = null;
      }
    }
    function launcherLook() {
      return { background: getComputedStyle(bubble).background, html: bubble.innerHTML };
    }
    function toggle(open) {
      if (!open) stopVoice(true);
      var was = panel.classList.contains('open');
      var from = open && !was ? bubble.getBoundingClientRect() : null;
      var look = open && !was ? launcherLook() : null;
      panel.classList.toggle('open', open);
      if (open) host.setAttribute('data-open', '');
      else host.removeAttribute('data-open');
      lockPage(open && !!(phoneQuery && phoneQuery.matches));
      if (!open) openedByApi = false;
      if (open) proactiveBubble.classList.remove('show');
      renderBubbleContent(open);
      bubble.setAttribute('aria-label', open ? 'Close chat' : 'Open chat');
      if (open !== was) {
        if (morph) morph.parts.forEach(function (a) { a.reverse(); });
        else morphPanel(open, from || bubble.getBoundingClientRect(), look || launcherLook());
      }
      renderUnread();
      if (open && activeView === 'chat') markSeen();
      if (open) {
        loadCover();
        refreshPresence();
        if (activeView === 'chat') {
          start();
          setTimeout(function () {
            (contact.classList.contains('show') ? nameField : input).focus();
          }, 50);
        }
      } else bubble.focus();
    }

    bubble.addEventListener('click', function () { toggle(!panel.classList.contains('open')); });
    // Phones: the chat covers the launcher, so it gets its own close button.
    var mobileClose = el('button', 'm-close');
    mobileClose.type = 'button';
    mobileClose.setAttribute('aria-label', 'Close chat');
    mobileClose.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    mobileClose.addEventListener('click', function () { toggle(false); });
    panel.appendChild(mobileClose);

    // --- Where the launcher shows --------------------------------------------------------------
    var isPreview = script.getAttribute('data-preview') === '1';
    var cleanRules = function (list) {
      return Array.isArray(list) ? list.map(function (r) { return String(r || '').trim().toLowerCase(); }).filter(Boolean) : [];
    };
    var hideRules = cleanRules(config.hide_on_paths);
    var onlyRules = cleanRules(config.show_only_on_paths);
    var showOnMobile = config.show_on_mobile !== false;
    function pageMatches(rule) {
      var path = (window.location.pathname || '/').toLowerCase();
      var hay = rule.indexOf('://') !== -1 ? String(window.location.href).toLowerCase() : path;
      if (rule.indexOf('*') !== -1) {
        var pattern = rule.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
        try { return new RegExp('^' + pattern + '$').test(hay); } catch (e) { return false; }
      }
      // "/checkout" covers /checkout and everything under it, like /checkout/payment.
      if (hay !== path) return hay.indexOf(rule) === 0;  // a full address: that page and below
      var base = rule.length > 1 ? rule.replace(/\/+$/, '') : rule;
      if (base === '/') return path === '/';  // "/" means the home page only
      return path === base || path.indexOf(base + '/') === 0;
    }
    function launcherAllowed() {
      if (isPreview) return true;
      if (!showOnMobile && phoneQuery && phoneQuery.matches) return false;
      if (onlyRules.length && !onlyRules.some(pageMatches)) return false;
      return !hideRules.some(pageMatches);
    }
    var openedByApi = false;
    function applyVisibility() {
      var allowed = launcherAllowed();
      if (allowed) host.removeAttribute('data-hidden');
      else host.setAttribute('data-hidden', '');
      // Leaving for a hidden page closes the chat, unless the website opened it on purpose.
      if (!allowed && panel.classList.contains('open') && !openedByApi) toggle(false);
    }
    if (!isPreview && (hideRules.length || onlyRules.length || !showOnMobile)) {
      ['pushState', 'replaceState'].forEach(function (name) {
        var original = window.history[name];
        if (typeof original !== 'function') return;
        window.history[name] = function () {
          var result = original.apply(this, arguments);
          setTimeout(applyVisibility, 0);
          return result;
        };
      });
      window.addEventListener('popstate', applyVisibility);
      window.addEventListener('hashchange', applyVisibility);
      if (phoneQuery) {
        if (phoneQuery.addEventListener) phoneQuery.addEventListener('change', applyVisibility);
        else if (phoneQuery.addListener) phoneQuery.addListener(applyVisibility);
      }
    }
    applyVisibility();

    // --- Unread replies ------------------------------------------------------------------------
    // A reply that arrives while the visitor isn't looking at the chat (closed, on Home, or on
    // another tab) shows a red count on the button, a preview card above it, and plays a soft
    // sound. Replies missed while they were off the site are counted when they come back.
    var seenKey = storageKey + ':seen';
    var unread = 0;
    var unreadBadge = el('span', 'unread-badge');
    unreadBadge.setAttribute('aria-hidden', 'true');
    var preview = el('div', 'np');
    preview.setAttribute('role', 'status');
    root.appendChild(preview);
    root.appendChild(unreadBadge);
    preview.addEventListener('click', function () {
      toggle(true);
      setView('chat');
    });

    function isViewing() {
      return panel.classList.contains('open') && activeView === 'chat' && document.visibilityState !== 'hidden';
    }
    function readSeen() {
      try {
        var saved = JSON.parse(window.localStorage.getItem(seenKey) || 'null');
        return saved && saved.t === state.token ? Number(saved.at) || 0 : null;
      } catch (e) { return null; }
    }
    function writeSeen(at) {
      try { window.localStorage.setItem(seenKey, JSON.stringify({ t: state.token, at: at })); } catch (e) { /* private mode */ }
    }
    function renderUnread() {
      var open = panel.classList.contains('open');
      unreadBadge.textContent = unread > 9 ? '9+' : String(unread);
      unreadBadge.classList.toggle('show', unread > 0 && !open);
      if (!open) bubble.setAttribute('aria-label', unread ? 'Open chat, ' + unread + ' unread' : 'Open chat');
      if (open || !unread) preview.classList.remove('show');
    }
    function showPreview(m) {
      if (panel.classList.contains('open')) return;
      proactiveBubble.classList.remove('show');
      preview.textContent = '';
      var who = m.role === 'agent' && m.agent && m.agent.name ? m.agent : null;
      preview.appendChild(who ? agentAvatar(who) : makeAvatar());
      var body = el('div', 'np-body');
      body.appendChild(el('div', 'np-name', who ? who.name : m.role === 'bot' && botName ? botName : config.title));
      var files = Array.isArray(m.sources) ? m.sources : [];
      var sentArticle = files.filter(function (f) { return f && f.type === 'article'; })[0];
      var text = (m.text || '').trim() || (sentArticle ? '📖 ' + (sentArticle.title || 'Help article') : files.some(function (f) { return f && f.type === 'image'; }) ? '📷 Photo' : files.length ? '📄 File' : '');
      body.appendChild(el('div', 'np-text', text.length > 160 ? text.slice(0, 160) + '…' : text));
      preview.appendChild(body);
      var close = el('button', 'np-close', '×');
      close.type = 'button';
      close.setAttribute('aria-label', 'Dismiss');
      close.addEventListener('click', function (e) {
        e.stopPropagation();
        preview.classList.remove('show');  // the red count stays until they read it
      });
      preview.appendChild(close);
      preview.classList.add('show');
    }
    function renderAgentSeen() {
      var prevTags = log.querySelectorAll('.seen-tag');
      for (var i = 0; i < prevTags.length; i++) prevTags[i].remove();
      if (!state.agentSeenAt) return;
      var mine = log.querySelectorAll('.msg-group.me');
      if (!mine.length) return;
      var last = mine[mine.length - 1];
      var at = Number(last.getAttribute('data-at') || 0);
      if (!at || state.agentSeenAt < at) return;
      var timeEl = last.querySelector('.msg-time');
      if (!timeEl) return;
      timeEl.appendChild(el('span', 'seen-tag', ' · Seen'));
    }
    function markSeen() {
      if (!state.token) return;
      var seenAt = Math.max(state.latestAt || 0, readSeen() || 0);
      writeSeen(seenAt);
      unread = 0;
      setThreadUnread(state.token, 0);
      renderUnread();
      if (state.latestAt && state.latestAt > (state.sentSeenAt || 0)) {
        state.sentSeenAt = state.latestAt;
        postJson('/api/widget/seen', { token: state.token, at_ms: state.latestAt }).catch(function () {});
      }
    }
    // Tell the team the replies reached this page (their Inbox shows a grey double tick).
    function markDelivered() {
      if (!state.token || !state.latestAt) return;
      if (state.latestAt <= (state.sentDeliveredAt || 0) || state.latestAt <= (state.sentSeenAt || 0)) return;
      state.sentDeliveredAt = state.latestAt;
      postJson('/api/widget/delivered', { token: state.token, at_ms: state.latestAt }).catch(function () {});
    }
    var audioCtx = null;
    function chime() {
      if (!soundEnabled) return;
      // A short, soft two-note sound made in the browser (no sound file to load).
      try {
        var Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        audioCtx = audioCtx || new Ctx();
        if (audioCtx.state === 'suspended') audioCtx.resume();
        var t = audioCtx.currentTime;
        [[880, 0], [1320, 0.11]].forEach(function (note) {
          var osc = audioCtx.createOscillator();
          var gain = audioCtx.createGain();
          osc.type = 'sine';
          osc.frequency.value = note[0];
          gain.gain.setValueAtTime(0.0001, t + note[1]);
          gain.gain.exponentialRampToValueAtTime(0.08, t + note[1] + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, t + note[1] + 0.32);
          osc.connect(gain);
          gain.connect(audioCtx.destination);
          osc.start(t + note[1]);
          osc.stop(t + note[1] + 0.35);
        });
      } catch (e) { /* sound is a nice-to-have */ }
    }
    // A live reply from the team or the bot.
    function onLiveReply(m) {
      if (m.created_at_ms) state.latestAt = Math.max(state.latestAt || 0, m.created_at_ms);
      // Keep "Online / We reply within 24 hours" in step with what the bot just said: a
      // ticket offer means the team is away now; anything else, re-check right away.
      var offersTicket = (m.sources || []).some(function (s) { return s && s.kind === 'raise_ticket'; });
      if (m.role === 'bot' && offersTicket) setTeamLive(false);
      else if (m.role === 'bot') refreshPresence();
      if (isViewing()) { markSeen(); return; }
      markDelivered();
      unread += 1;
      setThreadUnread(state.token, unread);
      renderUnread();
      showPreview(m);
      chime();
    }
    // The chat history loaded: count replies that arrived since the visitor last looked.
    function noteMissed(messages) {
      var replies = (messages || []).filter(function (m) { return m.role !== 'lead'; });
      state.latestAt = (messages || []).reduce(function (a, m) { return Math.max(a, m.created_at_ms || 0); }, 0);
      var seen = readSeen();
      if (seen === null || isViewing()) { markSeen(); return; }  // first visit: nothing is "new"
      markDelivered();
      var missed = replies.filter(function (m) { return (m.created_at_ms || 0) > seen; });
      unread = missed.length;
      setThreadUnread(state.token, unread);
      renderUnread();
      if (missed.length) showPreview(missed[missed.length - 1]);
    }
    document.addEventListener('visibilitychange', function () { if (isViewing()) markSeen(); });
    function setHeadMenu(open) {
      headMenu.classList.toggle('open', open);
      moreBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    function askToEnd(show) {
      if (show) {
        var t = state.ticket;
        endAskText.textContent = 'End this chat?' + (t && t.number ? ' Your ticket #' + t.number + ' stays open.' : '');
      }
      endAsk.classList.toggle('show', show);
      form.classList.toggle('hide', show || state.closed || contact.classList.contains('show'));
      scroll();
      if (show) keepBtn.focus();
      else if (!state.closed) input.focus();
    }
    endMenuItem.addEventListener('click', function () {
      setHeadMenu(false);
      stopVoice(true);
      askToEnd(true);
    });
    keepBtn.addEventListener('click', function () { askToEnd(false); });
    endBtn.addEventListener('click', function () {
      endBtn.disabled = true;
      var ending = state.token;
      state.ended = true;  // before the answer: the live "closed" may arrive first
      postJson('/api/widget/end', { token: ending })
        .then(function () {
          if (state.token !== ending) return;
          hideTyping();
          clearChoices();
          setWaiting(false);
          if (!state.closed) showClosed(true);
        })
        .catch(function (err) {
          state.ended = false;
          askToEnd(false);
          note(err.message || 'Could not end the chat. Please try again.');
        })
        .finally(function () { endBtn.disabled = false; });
    });
    moreBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      endMenuItem.style.display = config.end_chat && state.hasMessages && !state.closed && !contact.classList.contains('show') ? '' : 'none';
      setHeadMenu(!headMenu.classList.contains('open'));
    });
    closeHeadBtn.addEventListener('click', function () {
      setHeadMenu(false);
      toggle(false);
    });
    root.addEventListener('click', function (e) {
      if (!headMenu.contains(e.target) && !moreBtn.contains(e.target)) setHeadMenu(false);
    });
    expandItem.addEventListener('click', function () {
      setHeadMenu(false);
      setExpanded(!panel.classList.contains('expanded'));
    });

    var searchHits = [];
    var searchIdx = -1;
    function clearChatSearch() {
      Array.prototype.forEach.call(log.querySelectorAll('.msg.search-hit,.msg.search-cur'), function (n) {
        n.classList.remove('search-hit', 'search-cur');
      });
      searchHits = [];
      searchIdx = -1;
      chatSearchCnt.textContent = '';
    }
    function focusHit(nextIdx) {
      if (!searchHits.length) return;
      if (searchHits[searchIdx]) searchHits[searchIdx].classList.remove('search-cur');
      searchIdx = (nextIdx + searchHits.length) % searchHits.length;
      var cur = searchHits[searchIdx];
      cur.classList.add('search-cur');
      chatSearchCnt.textContent = (searchIdx + 1) + ' / ' + searchHits.length;
      cur.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    function runChatSearch() {
      clearChatSearch();
      var q = chatSearchIn.value.trim().toLowerCase();
      if (!q) return;
      Array.prototype.forEach.call(log.querySelectorAll('.msg'), function (n) {
        if ((n.textContent || '').toLowerCase().indexOf(q) !== -1) {
          n.classList.add('search-hit');
          searchHits.push(n);
        }
      });
      if (searchHits.length) {
        focusHit(searchHits.length - 1);
      } else {
        chatSearchCnt.textContent = '0 / 0';
      }
    }
    chatSearchIn.addEventListener('input', runChatSearch);
    chatSearchPrev.addEventListener('click', function () { focusHit(searchIdx - 1); });
    chatSearchNext.addEventListener('click', function () { focusHit(searchIdx + 1); });
    chatSearchClose.addEventListener('click', function () {
      chatSearchBar.classList.remove('open');
      chatSearchIn.value = '';
      clearChatSearch();
    });
    searchMenuItem.addEventListener('click', function () {
      setHeadMenu(false);
      chatSearchBar.classList.add('open');
      setTimeout(function () { chatSearchIn.focus(); }, 20);
    });
    transcriptMenuItem.addEventListener('click', function () {
      setHeadMenu(false);
      var lines = [];
      Array.prototype.forEach.call(log.querySelectorAll('.msg-group'), function (g) {
        var who = g.classList.contains('me') ? 'You' : (g.getAttribute('data-agent') || botName || config.title);
        var msg = g.querySelector('.msg');
        var time = g.querySelector('.msg-time');
        var body = msg ? (msg.innerText || msg.textContent || '').trim() : '';
        if (!body) return;
        lines.push('[' + (time ? time.textContent.trim() : '') + '] ' + who + ': ' + body);
      });
      var text = lines.length ? lines.join('\n\n') : 'No messages yet.';
      var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = (config.title || 'chat').toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-transcript.txt';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    });
    panel.addEventListener('keydown', function (e) { if (e.key === 'Escape') toggle(false); });
    // A website with one-letter shortcuts ("s" to search) can't see that the visitor is typing in
    // here: it would swallow those letters. What is typed in the chat stays in the chat.
    ['keydown', 'keypress', 'keyup'].forEach(function (type) {
      panel.addEventListener(type, function (e) {
        if (!e.ctrlKey && !e.metaKey && /^(INPUT|TEXTAREA)$/.test(e.target.tagName)) e.stopPropagation();
      });
    });
    var lastTypingSent = 0;
    function sendTyping() {
      if (!state.token || !state.hasMessages || !input.value.trim()) return;
      var now = Date.now();
      if (now - lastTypingSent < 3000) return;
      lastTypingSent = now;
      postJson('/api/widget/typing', { token: state.token }).catch(function () { /* not important */ });
    }
    input.addEventListener('input', function () {
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 110) + 'px';
      sendTyping();
    });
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

    newConvBtn.addEventListener('click', function () {
      newConvBtn.disabled = true;
      postSession({ new_conversation: true })
        .then(function (data) {
          applySession(data);
          input.focus();
        })
        .catch(function (err) {
          note(err.message || 'Could not start a new conversation.');
        })
        .finally(function () {
          newConvBtn.disabled = false;
        });
    });

    var MAX_UPLOAD = 10 * 1024 * 1024;

    function progressRing() {
      var wrap = el('span', 'up-ring');
      wrap.innerHTML =
        '<svg width="46" height="46" viewBox="0 0 46 46" aria-hidden="true">' +
        '<circle cx="23" cy="23" r="21" fill="rgba(0,0,0,.45)"/>' +
        '<circle cx="23" cy="23" r="16" fill="none" stroke="rgba(255,255,255,.3)" stroke-width="3"/>' +
        '<circle class="up-arc" cx="23" cy="23" r="16" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" ' +
        'stroke-dasharray="100.5" stroke-dashoffset="100.5" transform="rotate(-90 23 23)"/></svg>';
      return wrap;
    }

    function sendFile(file) {
      if (!state.token) { note('Please wait a moment and try again.'); return; }
      var isImage = /^image\//.test(file.type || '');
      var group = el('div', 'msg-group me pending');
      var bubble = el('div', 'msg me img-only');
      var preview = null;
      var bar = null;
      var ring = null;
      if (isImage) {
        var box = el('span', 'up-photo');
        preview = el('img', 'msg-img');
        try { preview.src = URL.createObjectURL(file); } catch (e) { /* no preview */ }
        preview.alt = file.name;
        ring = progressRing();
        box.appendChild(preview);
        box.appendChild(ring);
        bubble.appendChild(box);
      } else {
        var card = el('span', 'msg-file');
        var icon = el('span', 'msg-file-icon');
        icon.innerHTML = FILE_ICON;
        var info = el('span', 'msg-file-info');
        info.appendChild(el('span', 'msg-file-name', file.name));
        var track = el('span', 'up-track');
        bar = el('span', 'up-bar');
        track.appendChild(bar);
        info.appendChild(track);
        card.appendChild(icon);
        card.appendChild(info);
        bubble.appendChild(card);
      }
      var status = el('span', 'msg-time', 'Uploading… 0%');
      group.appendChild(bubble);
      group.appendChild(status);
      addLast(group);
      scroll();

      function setProgress(pct) {
        status.textContent = pct >= 100 ? 'Sending…' : 'Uploading… ' + pct + '%';
        if (bar) bar.style.width = pct + '%';
        if (ring) {
          var arc = ring.querySelector('.up-arc');
          if (arc) arc.setAttribute('stroke-dashoffset', String(100.5 * (1 - pct / 100)));
        }
      }

      function fail(message) {
        group.classList.add('failed');
        if (ring) ring.remove();
        status.textContent = '';
        status.appendChild(el('span', 'up-err', message + ' '));
        var retry = el('button', 'up-link', 'Retry');
        retry.type = 'button';
        retry.addEventListener('click', function () { group.remove(); sendFile(file); });
        var remove = el('button', 'up-link', 'Remove');
        remove.type = 'button';
        remove.addEventListener('click', function () { group.remove(); });
        if (file.size <= MAX_UPLOAD) status.appendChild(retry);
        status.appendChild(remove);
      }

      if (file.size > MAX_UPLOAD) { fail('This file is bigger than 10 MB.'); return; }

      var xhr = new XMLHttpRequest();
      xhr.open('POST', base + '/api/widget/upload');
      xhr.upload.onprogress = function (e) {
        if (e.lengthComputable) setProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)));
      };
      xhr.onerror = function () { fail('Couldn’t upload. Check your connection.'); };
      xhr.onload = function () {
        var data = null;
        try { data = JSON.parse(xhr.responseText); } catch (e) { data = null; }
        if (xhr.status === 429) { fail('Too many uploads. Wait a moment.'); return; }
        if (xhr.status < 200 || xhr.status >= 300 || !data || !data.url) {
          fail((data && typeof data.detail === 'string') ? data.detail : 'Upload failed.');
          return;
        }
        setProgress(100);
        var att = { type: data.type, url: data.url, name: data.name, size: data.size };
        postJson('/api/widget/messages', {
          token: state.token,
          text: '',
          attachment: att,
          page: String(window.location.href || '').slice(0, 1000),
          referrer: document.referrer || undefined,
        })
          .then(function () {
            if (preview && preview.src) { try { URL.revokeObjectURL(preview.src); } catch (e) { /* ignore */ } }
            group.remove();
            add('lead', '', [att], Date.now());
          })
          .catch(function (err) { fail(err.message); });
      };
      var form2 = new FormData();
      form2.append('token', state.token);
      form2.append('file', file);
      xhr.send(form2);
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var text = input.value.trim();
      if (!text || !state.token) return;
      input.value = '';
      input.style.height = 'auto';
      sendChatText(text, true);
    });

    // A question typed on Home: open the chat and send it, once the chat has loaded and (if this
    // website asks for one) the visitor has given a name.
    function askFromHome(text) {
      var ready = state.started && state.ready && state.token && !contact.classList.contains('show');
      if (!ready) pendingStarterPrompt = pendingStarterPrompt ? pendingStarterPrompt + '\n' + text : text;
      setView('chat');
      if (!ready) return;
      sendChatText(text, true);
    }

    // refocus: put the cursor back in the box (not after tapping a button: phones open the keyboard).
    function sendChatText(text, refocus) {
      if (!text || !state.token) return;
      send.disabled = true;
      add('lead', text, null, Date.now());
      var repliesBefore = state.replyCount || 0;
      var sentAt = Date.now();
      var payload = JSON.stringify({
        token: state.token,
        text: text,
        page: String(window.location.href || '').slice(0, 1000),
        referrer: document.referrer || undefined,
        client_id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10),
      });
      // A busy server or dropped connection gets up to 3 quiet retries (the same client_id
      // means the server stores it once even if an earlier try did arrive). QA I-05.
      var attempt = function (n) {
        return fetch(base + '/api/widget/messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        }).then(function (r) {
          if ((r.status === 429 || r.status >= 500) && n < 3) return wait(n).then(function () { return attempt(n + 1); });
          return r;
        }, function (err) {
          if (n < 3) return wait(n).then(function () { return attempt(n + 1); });
          throw err;
        });
      };
      var wait = function (n) {
        return new Promise(function (resolve) { setTimeout(resolve, 1500 * Math.pow(2, n)); });
      };
      attempt(0)
        .then(function (r) {
          if (r.status === 429) note('You’re sending messages too fast. Please wait a moment.');
          else if (!r.ok) {
            r.json().then(function (d) {
              note(d && typeof d.detail === 'string' && r.status < 500 ? d.detail : 'Message not sent. Please try again.');
            }, function () { note('Message not sent. Please try again.'); });
          } else {
            // The dots come once the message has landed, unless it is answered by then.
            setTimeout(function () {
              // Not once a person has taken over: the bot is quiet, and their own dots show when they type.
              if ((state.replyCount || 0) === repliesBefore && !state.closed && !state.botPaused) showTyping();
            }, Math.max(0, sentAt + 420 - Date.now()));
          }
        })
        .catch(function () { note('Message not sent. Check your connection.'); })
        .finally(function () { send.disabled = false; if (refocus) input.focus(); });
    }

    var queued = api._queue;
    api = {
      identify: function (user) {
        state.user = user && user.email ? { name: user.name || null, email: user.email, hash: user.hash || null, pic: user.pic || null } : null;
        renderHomeHeadline();
        if (state.started) postSession({}).then(applySession).catch(function () {});
      },
      reset: function () {
        // Call on logout so the next person on this browser starts a fresh chat.
        state.user = null;
        renderHomeHeadline();
        state.token = null;
        saveToken(null);
        disconnect();
        state.started = false;
        state.humanHandoff = false;
        state.assignedAgent = null;
        renderHeadAvatar();
        log.textContent = '';
        if (panel.classList.contains('open')) start();
      },
      open: function () { openedByApi = true; toggle(true); },
      close: function () { toggle(false); },
    };
    window.HelpAssistChat = window.HelpAssistChat = api;
    queued.forEach(function (call) { api[call[0]].apply(null, call[1]); });
    if (state.token && !state.started) start();
    if (script.getAttribute('data-open') === '1') {
      loadCover();
      // Open without moving keyboard focus (the preview reloads while someone types settings).
      panel.classList.add('open');
      host.setAttribute('data-open', '');
      renderBubbleContent(true);
      bubble.setAttribute('aria-label', 'Close chat');
      var previewView = script.getAttribute('data-view');
      setView(previewView === 'home' ? 'home' : previewView === 'messages' ? 'messages' : 'chat');
    }
  }
})();
