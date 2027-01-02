(function () {
  'use strict';

  var API = window.ASK_TOBY_API_HOST || 'https://asktoby.co.uk';
  var STORE = 'asktoby-pocket';
  var GARAGE = 'asktoby-garage';

  function $(id) { return document.getElementById(id); }
  window.askNativeShare = async function (payload) {
    var cap = window.Capacitor;
    var share = cap && cap.Plugins && cap.Plugins.Share;
    if (!share || typeof share.share !== 'function') return false;
    await share.share(payload || {});
    return true;
  };
  function load(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key) || 'null') || fallback; } catch (e) { return fallback; }
  }
  function save(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }

  function state() { return load(STORE, {}); }
  function setState(next) { save(STORE, next); }

  function setCredits(n) {
    var s = state();
    if (s.owner) {
      ['credit-count', 'credit-count-2'].forEach(function (id) {
        var el = $(id);
        if (el) el.textContent = '∞';
      });
      ['credit-label'].forEach(function (id) {
        var el = $(id);
        if (el) el.textContent = 'Owner · Unlimited';
      });
      return;
    }
    var left = Math.max(0, Number(n) || 0);
    ['credit-count', 'credit-count-2'].forEach(function (id) {
      var el = $(id);
      if (el) el.textContent = String(left);
    });
    var label = $('credit-label');
    if (label) label.textContent = 'searches left';
    s.searchesLeft = left;
    setState(s);
  }

  function deviceId() {
    var s = state();
    if (!s.deviceId) {
      s.deviceId = 'app-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      setState(s);
    }
    return s.deviceId;
  }

  function platform() {
    var ua = navigator.userAgent || '';
    if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
    if (/Android/i.test(ua)) return 'android';
    return 'ios';
  }

  async function api(path, opts) {
    var res = await fetch(API + path, opts);
    var body = {};
    try { body = await res.json(); } catch (e) {}
    return { res: res, body: body };
  }

  function ownerHeaders() {
    var s = state();
    var headers = { 'Content-Type': 'application/json' };
    if (s.ownerToken) headers.Authorization = 'Bearer ' + s.ownerToken;
    return headers;
  }

  async function refreshOwner() {
    var s = state();
    if (!s.ownerToken) {
      s.owner = false;
      setState(s);
      return false;
    }
    var out = await api('/api/owner/me', { headers: ownerHeaders() });
    s.owner = !!(out.body && out.body.owner);
    if (!s.owner) s.ownerToken = '';
    setState(s);
    if (s.owner) setCredits(null);
    drawOwnerUi();
    return s.owner;
  }

  function drawOwnerUi() {
    var s = state();
    var signIn = $('owner-signin');
    var signOut = $('owner-signout');
    var form = $('owner-form');
    if (signIn) signIn.hidden = !!s.owner;
    if (signOut) signOut.hidden = !s.owner;
    if (form) form.hidden = true;
    if (s.owner) setCredits(null);
  }

  async function ensureSession() {
    var s = state();
    var out = await api('/api/credits/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: deviceId(),
        restoreToken: s.restoreToken || '',
        platform: platform()
      })
    });
    if (!out.res.ok) throw new Error(out.body.error || 'Could not start a search account');
    s.token = out.body.token;
    s.restoreToken = out.body.restoreToken;
    s.accountId = out.body.accountId;
    s.searchesLeft = out.body.searchesLeft;
    setState(s);
    setCredits(s.searchesLeft);
    return s;
  }

  window.daCreditGate = async function (kind) {
    try {
      var s = state();
      if (s.owner && s.ownerToken) return true;
      if (!s.token) s = await ensureSession();
      var searchId = (kind || 'diagnosis') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
      var out = await api('/api/credits/consume', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.token },
        body: JSON.stringify({ searchId: searchId, kind: kind === 'obd' ? 'obd' : 'diagnosis' })
      });
      if (out.res.status === 402) {
        setCredits(0);
        showTab('topup');
        return false;
      }
      if (!out.res.ok) return true;
      setCredits(out.body.searchesLeft);
      return true;
    } catch (e) {
      return true;
    }
  };

  function showTab(name) {
    document.querySelectorAll('.panel').forEach(function (p) { p.classList.remove('on'); });
    var screen = name === 'home' ? 'screen-home' : 'screen-' + name;
    var el = $(screen);
    if (el) el.classList.add('on');
    document.querySelectorAll('.tabs .tb').forEach(function (tb) {
      tb.classList.toggle('on', tb.getAttribute('data-tab') === (name === 'results' || name === 'guide' ? 'home' : name));
    });
  }

  function ring(pct, amber) {
    var p = Math.max(0, Math.min(100, Number(pct) || 0));
    var c = 2 * Math.PI * 20;
    var dash = (p / 100) * c;
    var stroke = amber ? '#FF9F0A' : '#FF3B30';
    return '<div class="ring"><svg viewBox="0 0 48 48"><circle cx="24" cy="24" r="20" fill="none" stroke="#1f252e" stroke-width="4.2"/>'
      + '<circle cx="24" cy="24" r="20" fill="none" stroke="' + stroke + '" stroke-width="4.2" stroke-linecap="round" stroke-dasharray="' + dash.toFixed(2) + ' ' + c.toFixed(2) + '"/></svg>'
      + '<div class="v">' + p + '<small>%</small></div></div>';
  }

  function segs(pct, amber) {
    var on = Math.max(0, Math.min(10, Math.round((Number(pct) || 0) / 10)));
    var html = '<div class="segs">';
    for (var i = 0; i < 10; i++) html += '<i' + (i < on ? ' class="on"' : '') + '></i>';
    return html + '</div>';
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function checksFrom(c) {
    var fix = String(c.fix || c.advice || '').trim();
    if (!fix) return [];
    var parts = fix.split(/(?<=\.)\s+/).filter(Boolean).slice(0, 3);
    return parts.length ? parts : [fix];
  }

  function motBadge(c) {
    if (!c || !c.motFlag) return '';
    return ' <span class="mot-flag" title="' + esc(c.motNote || '') + '">Flagged on recent MOT</span>';
  }

  function partsRow(cause) {
    return typeof askPartsRowHtml === 'function' ? askPartsRowHtml(cause) : '';
  }
  function safetyNote(cause) {
    if (!cause) return '';
    if (cause.warning) return '<p class="safety" style="margin-top:8px;font-size:12px">' + esc(cause.warning) + '</p>';
    return '';
  }

  window.daRender = function (causes, info) {
    var out = $('output');
    if (!out) return;
    info = info || {};
    causes = typeof daOrderByCommon === 'function' ? daOrderByCommon((causes || []).map(typeof daSafetyOf === 'function' ? daSafetyOf : function (x) { return x; })) : (causes || []);
    if (typeof askApplyMotFlags === 'function' && window.daMotHistory) causes = askApplyMotFlags(causes, window.daMotHistory);
    if (!causes.length) {
      window.daLastReport = null;
      out.innerHTML = '<div class="gl" style="padding:14px;border-radius:16px"><p>Nothing lined up for that yet. Add when it happens — cold, accelerating, braking — and try again.</p></div>';
      out.classList.remove('hidden');
      showTab('results');
      return;
    }
    if (typeof askRememberReport === 'function') askRememberReport(causes, info);
    var html = '';
    if (info.urgent) {
      html += '<div class="urgent"><div class="uh"><span class="wi">!</span><span class="t">Urgent Safety</span><span class="vd">Check before driving</span></div>'
        + '<div class="ub">' + esc(info.urgent) + '</div>'
        + '<div class="tip"><b>Toby’s tip:</b> If it doesn’t feel safe, stop and get the car recovered.</div></div>';
    }
    var top = causes[0];
    var like = typeof daShownLike === 'function' ? daShownLike(top) : (top.like || 0);
    var steps = checksFrom(top);
    html += '<div class="gl top1"><div class="lbl2">Toby’s Top Check <span class="rk">#1 · Most likely</span></div>'
      + '<div class="main">' + ring(like, true) + '<div><div class="nm">' + esc(top.title) + (top.safety ? ' <span class="sf">SAFETY</span>' : '') + motBadge(top) + '</div>'
      + segs(like, true)
      + '<div class="cost"><span>Common: <b>' + like + '%</b></span><span>Garage <b>' + esc(top.cost || '—') + '</b></span><span>DIY <b>' + esc(top.diy || '—') + '</b></span></div></div></div>'
      + safetyNote(top)
      + '<div class="chk"><div class="h"><span>Proven Check</span><span>' + esc((typeof DA_DIFF !== 'undefined' && DA_DIFF[top.difficulty]) || 'DIY · Basic') + '</span></div><div class="st">'
      + steps.map(function (step, i) { return '<div><i>' + (i + 1) + '</i>' + esc(step) + '</div>'; }).join('')
      + '</div>' + (top.fix ? '<div class="tip"><b>Mechanic’s tip:</b> ' + esc(top.fix) + '</div>' : '') + '</div>'
      + partsRow(top) + '</div>';

    if (causes.length > 1) {
      html += '<div class="sect">Other likely causes <small>From the fault data</small></div><div class="clist">';
      causes.slice(1).forEach(function (c, i) {
        var p = typeof daShownLike === 'function' ? daShownLike(c) : (c.like || 0);
        html += '<div class="gl tc">' + ring(p, false) + '<div style="flex:1;min-width:0"><div class="row"><span class="rk">' + (i + 2) + '</span><span class="nm">' + esc(c.title) + motBadge(c) + '</span>'
          + (c.safety ? '<span class="sf">SAFETY</span>' : '') + '</div>' + segs(p, false)
          + '<div class="cost"><span>Garage <b>' + esc(c.cost || '—') + '</b></span><span>DIY <b>' + esc(c.diy || '—') + '</b></span></div>'
          + safetyNote(c) + partsRow(c) + '</div></div>';
      });
      html += '</div>';
    }
    if (typeof askPartsDisclosureHtml === 'function') html += askPartsDisclosureHtml(causes);
    html += '<div class="result-actions" id="result-actions">'
      + '<button type="button" class="btn btn-share" id="share-results">Share</button>'
      + '<button type="button" class="btn btn-print" id="print-results">Print / Save PDF</button>'
      + (typeof askWorkshopFormHtml === 'function' ? askWorkshopFormHtml() : '')
      + '<span class="share-toast" id="share-toast" hidden>Copied</span>'
      + '</div>';
    out.innerHTML = html;
    out.classList.remove('hidden');
    var name = ($('vehicle-name') && $('vehicle-name').textContent) || '';
    var reg = ($('reg') && $('reg').value) || '';
    if ($('results-reg')) $('results-reg').textContent = (reg || 'NO REG').toUpperCase();
    if ($('results-symptom')) $('results-symptom').textContent = ($('problem') && $('problem').value) || '';
    rememberGarage({
      name: name,
      reg: reg,
      extra: ($('vehicle-extra') && $('vehicle-extra').textContent) || '',
      make: (window.daVehicle && window.daVehicle.make) || (($('make') && $('make').value) || ''),
      model: (window.daVehicle && window.daVehicle.model) || (($('model') && $('model').value) || ''),
      year: ($('year') && $('year').value) || '',
      fuel: (window.daVehicle && window.daVehicle.fuel) || (($('fuel') && $('fuel').value) || ''),
      engine: ($('engine') && $('engine').value) || '',
      trim: ($('trim') && $('trim').value) || ''
    });
    showTab('results');
  };

  function garage() { return load(GARAGE, []); }
  function rememberGarage(car) {
    if (!car || !(car.name || car.reg)) return;
    var list = garage().filter(function (row) { return (row.reg || row.name) !== (car.reg || car.name); });
    list.unshift(car);
    save(GARAGE, list.slice(0, 12));
    drawGarage();
  }
  function plateHtml(reg) {
    return '<div class="plate"><div class="pstrip"><span>UK</span></div><div class="preg">' + esc((reg || 'SAVED').toUpperCase()) + '</div></div>';
  }
  function drawGarage() {
    var list = garage();
    var strip = $('garage-strip');
    var full = $('garage-full');
    var count = $('garage-count');
    if (count) count.textContent = 'See all · ' + list.length + ' saved';
    function carHtml(car, index, extraStyle) {
      var label = car.name || car.reg || 'saved car';
      return '<div class="gcar-wrap"><button type="button" class="gl gcar"' + (extraStyle || '') + ' data-garage="' + index + '" data-reg="' + esc(car.reg || '') + '">' + plateHtml(car.reg) + '<div><div class="a">' + esc(car.name || 'Saved car') + '</div><div class="b">' + esc(car.extra || '') + '</div></div></button>'
        + '<button type="button" class="gcar-remove" data-garage-remove="' + index + '" aria-label="Remove ' + esc(label) + ' from My Garage">Remove</button></div>';
    }
    if (strip) {
      strip.innerHTML = list.slice(0, 2).map(function (car, index) {
        return carHtml(car, index, '');
      }).join('') || '<p class="disclaimer">Save a car by looking up a registration or using Manual Search.</p>';
    }
    if (full) {
      full.innerHTML = list.map(function (car, index) {
        return carHtml(car, index, ' style="width:100%;margin-top:8px"');
      }).join('') || '<p class="disclaimer">No cars saved yet.</p>';
    }
  }

  function currentFuel() {
    if (typeof daCurrentVehicle === 'function') {
      var veh = daCurrentVehicle();
      if (veh && veh.fuel) return veh.fuel;
    }
    return (($('fuel') && $('fuel').value) || (window.daVehicle && window.daVehicle.fuel) || '');
  }

  function drawSymptomChips() {
    var box = document.querySelector('.chips');
    if (!box || typeof window.askSymptomChips !== 'function') return;
    var chips = window.askSymptomChips(currentFuel());
    box.innerHTML = chips.map(function (chip, i) {
      return '<button type="button" class="gl chipS' + (i === 1 ? ' hot' : '') + '" data-symptom="' + esc(chip.symptom) + '">' + esc(chip.label) + '</button>';
    }).join('');
  }

  var GUIDES = {
    lights: {
      title: 'Warning Lights decoder',
      html: '<h2>Warning Lights</h2><p>A red light usually means stop when it is safe. An amber light usually means get it checked soon. A green or blue light is often information only.</p><ul><li><b>Engine management (amber):</b> the car may still drive, but a misfire, limp mode or failed MOT is possible. Note any other symptoms and scan the code.</li><li><b>Oil pressure (red):</b> stop as soon as it is safe and switch off. Driving on can wreck the engine.</li><li><b>Battery / charging (red):</b> the alternator or belt may have failed. Lights and the engine can cut out.</li><li><b>Brake (red):</b> check the handbrake is off. If the pedal feels wrong, do not drive.</li><li><b>ABS / ESP (amber):</b> normal brakes may still work, but stability aids may not. Drive gently and get it checked.</li><li><b>Coolant temperature (red):</b> pull over, switch off, and do not open a hot coolant cap.</li><li><b>Airbag / SRS:</b> the airbags may not work in a crash. Have it checked; never probe the wiring.</li><li><b>Tyre pressure:</b> check pressures when cold, including the spare if you use one.</li></ul><p>This is a decoder, not a diagnosis. Use Codes or Diagnose if you have a scanner reading or a symptom.</p>'
    },
    safe: {
      title: 'Safe to Drive?',
      html: '<h2>Safe to Drive?</h2><p>If any of these are true, do not drive. Call a garage or breakdown service.</p><ul><li>Brake pedal sinks, feels spongy, or the car will not stop as it should.</li><li>Steering is heavy, loose, or the steering warning light is on.</li><li>Temperature gauge is in the red, or you can see steam.</li><li>You can smell fuel, or see a fuel leak.</li><li>Airbag / SRS light is on and you are about to drive a long way — get it checked first if you can.</li><li>A tyre is flat, bulging, or showing cords.</li><li>High-voltage / hybrid warning, smoke, or a burning smell.</li></ul><p>If none of those apply, the car may be driveable for a short trip to a garage. Listen for new noises and stop if anything gets worse.</p>'
    },
    garage: {
      title: 'Before the Garage',
      html: '<h2>Before the Garage</h2><ul><li>Write down the registration, mileage, and when the symptom happens (cold, hot, braking, turning).</li><li>Note any warning lights, smells, smoke, or recent work.</li><li>If you have a scanner, write the OBD code — for example P0420.</li><li>Ask the garage: what is the most likely cause, what else could it be, and what will they check first?</li><li>Ask for the parts and labour split, and whether the job is safety-critical.</li><li>Do not agree to extra work until they have explained why it is needed.</li><li>Keep invoices. They help the next diagnosis and any warranty claim.</li></ul><p>Ask Toby can give you a short list of likely causes to take with you. It is guidance only.</p>'
    }
  };

  function openGuide(id) {
    var g = GUIDES[id];
    if (!g || !$('guide-body')) return;
    $('guide-body').innerHTML = g.html;
    $('guide-body').removeAttribute('data-fold-ready');
    if (typeof askExpandFold === 'function') askExpandFold('guide');
    if (typeof askBindFolds === 'function') askBindFolds($('guide-body'));
    showTab('guide');
  }

  function wirePocket() {
    document.querySelectorAll('.tabs .tb').forEach(function (tb) {
      tb.addEventListener('click', function () { showTab(tb.getAttribute('data-tab')); });
    });
    document.body.addEventListener('click', function (e) {
      var chip = e.target.closest && e.target.closest('[data-symptom]');
      if (!chip) return;
      var text = chip.getAttribute('data-symptom') || '';
      if (typeof window.askAddSymptomChip === 'function') window.askAddSymptomChip(text);
      else if ($('problem')) $('problem').value = text;
      if (typeof diagnose === 'function') diagnose();
    });
    document.querySelectorAll('[data-guide]').forEach(function (btn) {
      btn.addEventListener('click', function () { openGuide(btn.getAttribute('data-guide')); });
    });
    if ($('manual-toggle')) $('manual-toggle').addEventListener('click', function (e) {
      if (e.target && e.target.id === 'new-search') return;
      var panel = $('mode-manual');
      if (!panel) return;
      panel.classList.toggle('hidden');
      if (!panel.classList.contains('hidden') && typeof ensureCatalog === 'function') {
        ensureCatalog().then(function () {
          if (typeof populateMakes === 'function') populateMakes();
        }).catch(function () {});
      }
    });
    if ($('results-back')) $('results-back').addEventListener('click', function () { showTab('home'); });
    if ($('guide-back')) $('guide-back').addEventListener('click', function () { showTab('home'); });
    if ($('home-topup')) $('home-topup').addEventListener('click', function () { showTab('topup'); });
    if ($('history-btn')) $('history-btn').addEventListener('click', function () {
      if (typeof showHistory === 'function') showHistory();
    });
    if ($('codes-form')) $('codes-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var src = $('codes-input');
      var dest = $('obd-code');
      if (src && dest) dest.value = src.value;
      if (typeof lookupOBD === 'function') lookupOBD().then(function () {
        var box = $('obd-result');
        if ($('codes-out') && box) $('codes-out').innerHTML = box.innerHTML;
      });
    });
    document.body.addEventListener('click', function (e) {
      var removeBtn = e.target.closest && e.target.closest('[data-garage-remove]');
      if (removeBtn) {
        e.preventDefault();
        var removeIndex = Number(removeBtn.getAttribute('data-garage-remove'));
        var current = garage();
        var doomed = current[removeIndex];
        if (!doomed) return;
        save(GARAGE, current.filter(function (row) {
          return (row.reg || row.name) !== (doomed.reg || doomed.name);
        }));
        drawGarage();
        return;
      }
      var carBtn = e.target.closest && e.target.closest('[data-garage]');
      if (!carBtn) return;
      var index = Number(carBtn.getAttribute('data-garage'));
      var car = garage()[index];
      if (typeof restoreSavedCar === 'function') restoreSavedCar(car);
      else {
        var reg = car && car.reg;
        if (reg && $('reg')) {
          $('reg').value = reg;
          if (typeof plateLookup === 'function') plateLookup();
        }
      }
      showTab('home');
    });
    if ($('buy-topup')) $('buy-topup').addEventListener('click', buyTopUp);
    if ($('restore-purchases')) $('restore-purchases').addEventListener('click', restorePurchases);
    if ($('owner-signin')) $('owner-signin').addEventListener('click', function () {
      var form = $('owner-form');
      if (form) form.hidden = false;
    });
    if ($('owner-signout')) $('owner-signout').addEventListener('click', ownerLogout);
    if ($('owner-form')) $('owner-form').addEventListener('submit', function (e) {
      e.preventDefault();
      ownerLogin();
    });
    if ($('ask-home')) $('ask-home').addEventListener('click', function () {
      var home = $('problem-home');
      var problem = $('problem');
      if (home && !String(home.value || '').trim() && typeof askWarnEmptySymptom === 'function') {
        askWarnEmptySymptom(home);
        return;
      }
      if (home && problem) problem.value = home.value;
      if (typeof diagnose === 'function') diagnose();
    });
    if ($('problem-home')) $('problem-home').addEventListener('input', function () {
      if ($('problem')) $('problem').value = $('problem-home').value;
    });
  }

  async function buyTopUp() {
    var status = $('iap-status');
    if (status) status.textContent = 'Opening the store…';
    try {
      var cap = window.Capacitor;
      var purchases = cap && cap.Plugins && (cap.Plugins.NativePurchases || cap.Plugins.Purchases);
      if (!purchases) {
        if (status) status.textContent = 'In-app purchases run on a real iPhone or Android phone after the store products are set up. Restore Purchases still reconnects your account.';
        return;
      }
      var result = await purchases.purchaseProduct({ productIdentifier: 'searches_10', productType: 'inapp' });
      var s = state();
      if (!s.token) s = await ensureSession();
      var path = platform() === 'android' ? '/api/iap/google' : '/api/iap/apple';
      var payload = platform() === 'android'
        ? { productId: 'searches_10', purchaseToken: result.purchaseToken || result.transactionId }
        : { productId: 'searches_10', transactionId: result.transactionId, signedTransaction: result.jwsRepresentation || result.signedTransaction };
      var out = await api(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.token },
        body: JSON.stringify(payload)
      });
      if (!out.res.ok) throw new Error(out.body.error || 'Purchase could not be confirmed');
      setCredits(out.body.searchesLeft);
      if (status) status.textContent = 'Added 10 searches. You now have ' + out.body.searchesLeft + '.';
    } catch (e) {
      if (status) status.textContent = e.message || 'Purchase cancelled or unavailable.';
    }
  }

  async function restorePurchases() {
    var status = $('iap-status');
    if (status) status.textContent = 'Restoring…';
    try {
      var s = state();
      var purchases = [];
      var cap = window.Capacitor;
      var plugin = cap && cap.Plugins && (cap.Plugins.NativePurchases || cap.Plugins.Purchases);
      if (plugin && plugin.restorePurchases) {
        var restored = await plugin.restorePurchases();
        purchases = (restored && restored.purchases) || [];
      }
      var out = await api('/api/iap/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: deviceId(),
          restoreToken: s.restoreToken || '',
          platform: platform(),
          purchases: purchases
        })
      });
      if (!out.res.ok) throw new Error(out.body.error || 'Restore failed');
      s.token = out.body.token;
      s.restoreToken = out.body.restoreToken;
      s.searchesLeft = out.body.searchesLeft;
      setState(s);
      setCredits(s.searchesLeft);
      if (status) status.textContent = 'Restored. You have ' + out.body.searchesLeft + ' searches.';
    } catch (e) {
      if (status) status.textContent = e.message || 'Could not restore right now.';
    }
  }

  async function ownerLogin() {
    var status = $('owner-status');
    if (status) status.textContent = 'Signing in…';
    try {
      var out = await api('/api/owner/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: ($('owner-email') && $('owner-email').value) || '',
          password: ($('owner-password') && $('owner-password').value) || ''
        })
      });
      if (!out.res.ok) throw new Error(out.body.error || 'Could not sign in');
      var s = state();
      s.owner = true;
      s.ownerToken = out.body.token;
      setState(s);
      if ($('owner-password')) $('owner-password').value = '';
      drawOwnerUi();
      if (status) status.textContent = '';
    } catch (e) {
      if (status) status.textContent = e.message || 'Could not sign in';
    }
  }

  async function ownerLogout() {
    var s = state();
    try {
      await api('/api/owner/logout', { method: 'POST', headers: ownerHeaders(), body: '{}' });
    } catch (e) {}
    s.owner = false;
    s.ownerToken = '';
    setState(s);
    drawOwnerUi();
    setCredits(s.searchesLeft || 0);
  }

  // app.js wires itself on load. Pocket UI adds the native shell on top.
  wirePocket();
  drawGarage();
  drawSymptomChips();
  window.askRefreshSymptomChips = drawSymptomChips;
  refreshOwner().then(function (owner) {
    if (!owner) ensureSession().catch(function () { setCredits(state().searchesLeft || 5); });
  }).catch(function () {
    ensureSession().catch(function () { setCredits(state().searchesLeft || 5); });
  });
  if (typeof showHistory === 'function') {
    try { showHistory(); } catch (e) {}
  }
})();
