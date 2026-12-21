/* Discreet owner sign-in. Regular visitors can ignore this.
 * Session is an HttpOnly cookie from POST /api/owner/login. */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }

  function api(path) {
    if (typeof askApi === 'function') return askApi(path);
    return path;
  }

  function hidePaywall() {
    var pill = $('web-credits');
    var topup = $('web-topup');
    var prompt = $('web-limit-prompt');
    var balance = $('web-limit-balance');
    if (pill) { pill.hidden = true; pill.classList.remove('is-on'); }
    if (topup) { topup.hidden = true; topup.classList.remove('is-on'); }
    if (prompt) prompt.hidden = true;
    if (balance) balance.hidden = true;
  }

  function applyOwner(on) {
    window.daIsOwner = !!on;
    if (on) {
      window.daCreditGate = function () { return Promise.resolve(true); };
      hidePaywall();
    }
    var badge = $('owner-badge');
    var signIn = $('owner-signin');
    var signOut = $('owner-signout');
    if (badge) badge.hidden = !on;
    if (signIn) signIn.hidden = !!on;
    if (signOut) signOut.hidden = !on;
  }

  function ensureUi() {
    var nav = document.querySelector('.site-footer nav');
    if (nav && !$('owner-signin')) {
      var signIn = document.createElement('button');
      signIn.type = 'button';
      signIn.id = 'owner-signin';
      signIn.className = 'owner-link';
      signIn.textContent = 'Owner sign in';
      signIn.hidden = true;
      nav.appendChild(signIn);

      var signOut = document.createElement('button');
      signOut.type = 'button';
      signOut.id = 'owner-signout';
      signOut.className = 'owner-link';
      signOut.textContent = 'Sign out';
      signOut.hidden = true;
      nav.appendChild(signOut);
    }
    var header = document.querySelector('.header-inner');
    if (header && !$('owner-badge')) {
      var badge = document.createElement('div');
      badge.id = 'owner-badge';
      badge.className = 'owner-badge';
      badge.hidden = true;
      badge.textContent = 'Owner · Unlimited';
      header.appendChild(badge);
    }
    if (!$('owner-modal')) {
      var modal = document.createElement('div');
      modal.id = 'owner-modal';
      modal.className = 'owner-modal';
      modal.hidden = true;
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      modal.setAttribute('aria-labelledby', 'owner-modal-title');
      modal.innerHTML = '<form class="owner-card" id="owner-form">'
        + '<p id="owner-modal-title" class="kicker">Owner sign in</p>'
        + '<label class="stack" for="owner-email">Email</label>'
        + '<input id="owner-email" name="email" type="email" autocomplete="username" required />'
        + '<label class="stack" for="owner-password">Password</label>'
        + '<input id="owner-password" name="password" type="password" autocomplete="current-password" required />'
        + '<p id="owner-status" class="hint" hidden></p>'
        + '<div class="owner-actions">'
        + '<button type="submit" class="btn" id="owner-submit">Sign in</button>'
        + '<button type="button" class="owner-link" id="owner-cancel">Cancel</button>'
        + '</div></form>';
      document.body.appendChild(modal);
    }
  }

  function setStatus(msg) {
    var el = $('owner-status');
    if (!el) return;
    el.hidden = !msg;
    el.textContent = msg || '';
  }

  function openModal() {
    var modal = $('owner-modal');
    if (!modal) return;
    modal.hidden = false;
    setStatus('');
    var email = $('owner-email');
    if (email) email.focus();
  }

  function closeModal() {
    var modal = $('owner-modal');
    if (modal) modal.hidden = true;
    var password = $('owner-password');
    if (password) password.value = '';
  }

  async function refresh() {
    try {
      var res = await fetch(api('/api/owner/me'), { cache: 'no-store', credentials: 'same-origin' });
      var body = await res.json();
      applyOwner(!!(body && body.owner));
      var signIn = $('owner-signin');
      if (signIn) signIn.hidden = !(body && body.loginEnabled) || !!(body && body.owner);
    } catch (e) {
      applyOwner(false);
    }
  }

  async function login(email, password) {
    var res = await fetch(api('/api/owner/login'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email, password: password })
    });
    var body = {};
    try { body = await res.json(); } catch (e) {}
    if (!res.ok) throw new Error(body.error || 'Could not sign in');
    applyOwner(true);
    closeModal();
  }

  async function logout() {
    try {
      await fetch(api('/api/owner/logout'), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
    } catch (e) {}
    applyOwner(false);
    window.location.reload();
  }

  function wire() {
    ensureUi();
    var signIn = $('owner-signin');
    var signOut = $('owner-signout');
    var cancel = $('owner-cancel');
    var form = $('owner-form');
    var modal = $('owner-modal');
    if (signIn) signIn.addEventListener('click', openModal);
    if (signOut) signOut.addEventListener('click', logout);
    if (cancel) cancel.addEventListener('click', closeModal);
    if (modal) modal.addEventListener('click', function (e) {
      if (e.target === modal) closeModal();
    });
    if (form) form.addEventListener('submit', function (e) {
      e.preventDefault();
      var email = ($('owner-email') && $('owner-email').value) || '';
      var password = ($('owner-password') && $('owner-password').value) || '';
      setStatus('Signing in…');
      login(email, password).catch(function (err) {
        setStatus(err.message || 'Could not sign in');
      });
    });
    refresh();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
