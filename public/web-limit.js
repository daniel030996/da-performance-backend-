/* Website free-search limit. Does nothing unless GET /api/credits/config
 * returns a positive webFreeSearchLimit (WEB_FREE_SEARCH_LIMIT on the server).
 * With the flag off, this file is a no-op: no paywall, no top-up cue. */
(function () {
  'use strict';

  var STORE_KEY = 'asktoby-web-credit';
  var APP_STORE = '';
  var PLAY_STORE = '';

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

  function showPaywallUi(left) {
    var pill = document.getElementById('web-credits');
    var count = document.getElementById('web-credit-count');
    var topup = document.getElementById('web-topup');
    if (pill) {
      pill.hidden = false;
      pill.classList.add('is-on');
    }
    if (count) count.textContent = String(left);
    if (topup) {
      topup.hidden = false;
      topup.classList.add('is-on');
    }
    var balance = document.getElementById('web-limit-balance');
    if (!balance) {
      balance = document.createElement('p');
      balance.id = 'web-limit-balance';
      balance.className = 'hint';
      var main = document.getElementById('main');
      if (main) main.insertBefore(balance, main.firstChild);
    }
    balance.textContent = left + (left === 1 ? ' free website search left' : ' free website searches left');
  }

  function storeLinksHtml() {
    var links = [];
    if (APP_STORE) links.push('<a href="' + APP_STORE + '">App Store</a>');
    if (PLAY_STORE) links.push('<a href="' + PLAY_STORE + '">Google Play</a>');
    if (!links.length) return '<p class="fine">Coming soon to App Store &amp; Google Play</p>';
    return '<p>' + links.join(' · ') + '</p>';
  }

  function showPrompt(limit) {
    var existing = document.getElementById('web-limit-prompt');
    if (existing) { existing.hidden = false; existing.classList.remove('hidden'); return; }
    var box = document.createElement('div');
    box.id = 'web-limit-prompt';
    box.className = 'web-limit-prompt';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.innerHTML = '<div class="web-limit-card">'
      + '<p><strong>You’ve used your ' + String(limit) + ' free website searches</strong></p>'
      + '<p>The Ask Toby app includes 5 searches with the £3.99 download, and you can top up 10 more for £1.99. Guidance only, not a professional diagnosis.</p>'
      + storeLinksHtml()
      + '<button type="button" class="btn" id="web-limit-close">Close</button>'
      + '</div>';
    document.body.appendChild(box);
    var close = document.getElementById('web-limit-close');
    if (close) close.addEventListener('click', function () { box.hidden = true; });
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
    if (window.daIsOwner) return true;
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
      showPaywallUi(0);
      showPrompt(window.__askTobyWebLimit || 3);
      return false;
    }
    if (!res.ok) return true;
    state.searchesLeft = body.searchesLeft;
    saveState(state);
    showPaywallUi(body.searchesLeft);
    return true;
  }

  Promise.all([
    fetch(api('/api/credits/config'), { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }),
    fetch(api('/api/owner/me'), { cache: 'no-store', credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; })
  ]).then(function (pair) {
    var cfg = pair[0];
    var owner = pair[1];
    if (owner && owner.owner) {
      window.daIsOwner = true;
      window.daCreditGate = function () { return Promise.resolve(true); };
      return;
    }
    var limit = cfg && cfg.webFreeSearchLimit;
    if (!limit) return;
    window.__askTobyWebLimit = limit;
    window.daCreditGate = function (kind) { return consume(kind === 'obd' ? 'obd' : 'diagnosis'); };
    ensureSession().then(function (state) { showPaywallUi(state.searchesLeft); }).catch(function () {});
    var topup = document.getElementById('web-topup');
    if (topup) topup.addEventListener('click', function () { showPrompt(limit); });
  }).catch(function () {});
})();
