/* Website free-search limit. Does nothing unless GET /api/credits/config
 * returns a positive webFreeSearchLimit (WEB_FREE_SEARCH_LIMIT on the server).
 * With the flag off, this file is a no-op and the site behaves as before. */
(function () {
  'use strict';

  var STORE_KEY = 'asktoby-web-credit';
  var APP_STORE = 'https://apps.apple.com/app/ask-toby';
  var PLAY_STORE = 'https://play.google.com/store/apps/details?id=uk.co.asktoby.app';

  function api(path) {
    if (typeof askApi === 'function') return askApi(path);
    return path;
  }

  function loadState() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { return null; }
  }
  function saveState(state) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) {}
  }

  function deviceId() {
    var state = loadState() || {};
    if (!state.deviceId) {
      state.deviceId = 'web-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      saveState(state);
    }
    return state.deviceId;
  }

  function showPrompt(limit) {
    var existing = document.getElementById('web-limit-prompt');
    if (existing) { existing.hidden = false; existing.classList.remove('hidden'); return; }
    var box = document.createElement('div');
    box.id = 'web-limit-prompt';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.style.cssText = 'position:fixed;inset:0;z-index:40;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(8,10,13,.72)';
    box.innerHTML = '<div style="max-width:420px;background:#141820;border:1px solid rgba(255,255,255,.1);border-radius:16px;padding:20px;color:#f4f6f8">'
      + '<p style="margin:0 0 8px;font-weight:700">You’ve used your ' + String(limit) + ' free website searches</p>'
      + '<p style="margin:0 0 14px;color:#c5ced8">The Ask Toby app includes 5 searches with the £3.99 download, and you can top up 10 more for £1.99. Guidance only, not a professional diagnosis.</p>'
      + '<p style="margin:0 0 8px"><a href="' + APP_STORE + '" style="color:#FFB340">App Store</a> · <a href="' + PLAY_STORE + '" style="color:#FFB340">Google Play</a></p>'
      + '<button type="button" id="web-limit-close" style="margin-top:8px;padding:8px 12px;border-radius:10px;border:0;background:#FF9F0A;color:#160e02;font-weight:700">Close</button>'
      + '</div>';
    document.body.appendChild(box);
    var close = document.getElementById('web-limit-close');
    if (close) close.addEventListener('click', function () { box.hidden = true; });
  }

  function showBalance(left) {
    var el = document.getElementById('web-limit-balance');
    if (!el) {
      el = document.createElement('p');
      el.id = 'web-limit-balance';
      el.className = 'hint';
      var main = document.getElementById('main');
      if (main) main.insertBefore(el, main.firstChild);
    }
    el.textContent = left + (left === 1 ? ' free website search left' : ' free website searches left');
  }

  async function ensureSession() {
    var state = loadState() || {};
    var res = await fetch(api('/api/credits/session'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: deviceId(),
        restoreToken: state.restoreToken || '',
        platform: 'web'
      })
    });
    if (!res.ok) throw new Error('session');
    var body = await res.json();
    state.token = body.token;
    state.restoreToken = body.restoreToken;
    state.searchesLeft = body.searchesLeft;
    saveState(state);
    return state;
  }

  async function consume(kind) {
    var state = await ensureSession();
    var searchId = kind + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    var res = await fetch(api('/api/credits/consume'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + state.token },
      body: JSON.stringify({ searchId: searchId, kind: kind })
    });
    var body = {};
    try { body = await res.json(); } catch (e) {}
    if (res.status === 402) {
      state.searchesLeft = 0;
      saveState(state);
      showBalance(0);
      showPrompt(window.__askTobyWebLimit || 3);
      return false;
    }
    if (!res.ok) return true; // fail open if the credit store is down, so the site stays usable
    state.searchesLeft = body.searchesLeft;
    saveState(state);
    showBalance(body.searchesLeft);
    return true;
  }

  fetch(api('/api/credits/config'), { cache: 'no-store' }).then(function (r) {
    return r.ok ? r.json() : null;
  }).then(function (cfg) {
    var limit = cfg && cfg.webFreeSearchLimit;
    if (!limit) return;
    window.__askTobyWebLimit = limit;
    window.daCreditGate = function (kind) { return consume(kind === 'obd' ? 'obd' : 'diagnosis'); };
    ensureSession().then(function (state) { showBalance(state.searchesLeft); }).catch(function () {});
  }).catch(function () {});
})();
