/* Ask Toby search logging.
 * Wraps the page's existing diagnose(), lookupOBD() and plateLookup() functions
 * and sends an anonymous, fire-and-forget log entry to the backend.
 * Browser history is stored by the page (ask-toby-history, falling back to da-history).
 * Registration plates are never sent.
 * The API host name below is the live Render service. Do not rename it here:
 * other copies of the page post their logs to that host. */
(function () {
  'use strict';
  var API_HOST = 'da-performance-dvla-api.onrender.com';
  var host = location.hostname;
  // Same-origin on the live host, asktoby.co.uk, and a local run. Other sites still post
  // to the deployed host; that hostname is the Render service and is left as-is.
  var sameOrigin = host === API_HOST || host === 'localhost' || host === '127.0.0.1' || host === 'asktoby.co.uk' || host === 'www.asktoby.co.uk';
  var ENDPOINT = window.DA_LOG_ENDPOINT ||
    (sameOrigin ? '/api/log' : 'https://' + API_HOST + '/api/log');

  function send(entry) {
    try {
      fetch(ENDPOINT, {
        method: 'POST',
        // text/plain keeps this a "simple" request (no CORS preflight)
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify(entry),
        keepalive: true,
        mode: sameOrigin ? 'same-origin' : 'cors'
      }).catch(function () {});
    } catch (e) { /* never break the page */ }
  }

  function text(id) {
    var el = document.getElementById(id);
    return el ? (el.textContent || '').trim() : '';
  }

  function knownMakes() {
    var makes = [];
    try { if (typeof vehicleData !== 'undefined') makes = makes.concat(Object.keys(vehicleData)); } catch (e) {}
    try { if (typeof vehicleFaults !== 'undefined') makes = makes.concat(Object.keys(vehicleFaults)); } catch (e) {}
    return makes.filter(function (m) { return m && m !== 'default'; })
      .sort(function (a, b) { return b.length - a.length; });
  }

  // "Ford Focus 2019" / "FORD 2019" / "Land Rover Evoque 2020" -> {make, model}
  function parseVehicle(name) {
    name = (name || '').replace(/\s+/g, ' ').trim();
    var regEl = document.getElementById('reg');
    var reg = regEl ? (regEl.value || '').replace(/\s+/g, '').toUpperCase() : '';
    // Never send a plate: if the page fell back to showing the reg as the name, drop it
    if (!name || (reg && name.replace(/\s+/g, '').toUpperCase() === reg)) return { make: null, model: null };
    var rest = name.replace(/\s*\b(19|20)\d{2}\b\s*$/, '').trim();
    var makes = knownMakes();
    for (var i = 0; i < makes.length; i++) {
      var m = makes[i];
      if (rest.toUpperCase() === m.toUpperCase() || rest.toUpperCase().indexOf(m.toUpperCase() + ' ') === 0) {
        return { make: m, model: rest.slice(m.length).trim() || null };
      }
    }
    var parts = rest.split(' ');
    return { make: parts[0] || null, model: parts.slice(1).join(' ') || null };
  }

  function firstCauseTitle() {
    var out = document.getElementById('output');
    if (!out || out.classList.contains('hidden')) return null;
    var p = out.querySelector('p.font-semibold');
    if (!p) return null;
    var t = (p.firstChild && p.firstChild.nodeType === 3 ? p.firstChild.nodeValue : p.textContent) || '';
    t = t.trim();
    if (!t || /^more information needed$/i.test(t)) return null;
    return t;
  }

  function wrap(name, after) {
    var orig = window[name];
    if (typeof orig !== 'function') return;
    window[name] = function () {
      var before = { problem: '', obd: '', vehicle: text('vehicle-name') };
      try { if (document.getElementById('problem')) before.problem = document.getElementById('problem').value; } catch (e) {}
      try { if (document.getElementById('obd-code')) before.obd = document.getElementById('obd-code').value; } catch (e) {}
      var result = orig.apply(this, arguments);
      var done = function () { try { after(before); } catch (e) {} };
      if (result && typeof result.then === 'function') result.then(done, function () {});
      else done();
      return result;
    };
  }

  wrap('diagnose', function (before) {
    var q = (before.problem || '').trim();
    if (!q) return;
    var v = parseVehicle(text('vehicle-name'));
    send({ type: 'diagnosis', make: v.make, model: v.model, query: q, matchedFault: firstCauseTitle() });
  });

  wrap('lookupOBD', function (before) {
    var code = (before.obd || '').trim().toUpperCase();
    if (!code) return;
    var res = document.getElementById('obd-result');
    var title = null;
    if (res && !res.classList.contains('hidden')) {
      var p = res.querySelector('p');
      var t = p ? p.textContent || '' : '';
      var idx = t.indexOf('–');
      title = idx >= 0 ? t.slice(idx + 1).trim() : null;
      if (title === 'Code') title = null; // unknown code fallback
    }
    var v = parseVehicle(text('vehicle-name'));
    send({ type: 'obd', make: v.make, model: v.model, query: code, matchedFault: title });
  });

  wrap('plateLookup', function (before) {
    var name = text('vehicle-name');
    var sec = document.getElementById('vehicle-section');
    if (!name || name === before.vehicle || (sec && sec.classList.contains('hidden'))) return;
    var v = parseVehicle(name);
    send({ type: 'plate', make: v.make, model: v.model, query: null, matchedFault: null });
  });
})();
