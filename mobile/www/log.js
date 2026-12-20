/* Ask Toby search logging.
 * Wraps the page's existing diagnose(), lookupOBD() and plateLookup() functions
 * and sends an anonymous, fire-and-forget log entry to the backend.
 * Browser history is stored by the page (ask-toby-history, falling back to da-history).
 * Registration plates are never sent: the typed text has any UK plate stripped before it leaves the page.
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

  // Older and current UK plate formats, with or without spaces or dashes: AB12CDE, AB12 CDE, AB 12 CDE, AB-12-CDE, A123 BCD, ABC 123D.
  // Ordinary words that fit the shape ("at 70 mph", "E350 CDI") are left alone. Keep in step with scrub.js on the server.
  var NOT_TAIL = /^(six|five|four|seven|eight|nine|ten|the|and|for|low|jet|bus|van|new|old|can|may|not|has|was|are|one|two|all|its|car|any|off|out|set|key|max|top|hot|wet|dry|gas|oil|air|fan|box|mph|kph|kmh|rpm|mpg|psi|bar|min|sec|hrs|deg|mil|per|ish|tdi|cdi|tsi|tfsi|gti|gtd|amg|suv|mpv|vti|hdi|dci|gdi|crd|vvt|ecu|dpf|egr|abs|esp|srs|led|bhp|kwh)$/i;
  var NOT_HEAD = /^(six|five|four|seven|eight|nine|ten|the|and|for|low|jet|bus|van|new|old|can|may|not|has|was|are|one|two|all|its|car|any|off|out|set|key|max|top|hot|wet|dry|gas|oil|air|fan|box|bmw|kia|byd|gwm|daf|vag|crv|hrv|at|in|on|up|to|by|of|or|if|is|it|be|as|so|no|my|me|we|he|do|go|an|am|us|tdi|cdi|tsi|gti|amg|dci|hdi|ecu|dpf|egr|abs|esp|srs|led|bhp|mph|rpm|psi|kph|min|sec)$/i;
  function stripPlates(s) {
    return String(s || '')
      .replace(/\b([A-Z]{2})([\s-]?)(\d{2})[\s-]?([A-Z]{3})\b/gi, function (m, head, gap, d, tail) {
        return gap && (NOT_HEAD.test(head) || NOT_TAIL.test(tail)) ? m : '[reg]';
      })
      .replace(/\b[A-Z]\d{1,3}[\s-]?([A-Z]{3})\b/gi, function (m, tail) { return NOT_TAIL.test(tail) ? m : '[reg]'; })
      .replace(/\b([A-Z]{3})[\s-]?\d{1,3}[A-Z]\b/gi, function (m, head) { return NOT_HEAD.test(head) ? m : '[reg]'; })
      .replace(/\s+/g, ' ').trim();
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
    // Result cards are <article class="fault"> with the title in <h3> inside .fault-title (older markup: p.font-semibold)
    var p = out.querySelector('.fault-title h3') || out.querySelector('p.font-semibold');
    if (!p) return null;
    var t = (p.firstChild && p.firstChild.nodeType === 3 ? p.firstChild.nodeValue : p.textContent) || '';
    t = t.trim();
    if (!t || /^more information needed$/i.test(t)) return null;
    return t;
  }

  // How many result cards are showing (null when none)
  function resultCount() {
    var out = document.getElementById('output');
    if (!out || out.classList.contains('hidden') || !out.querySelectorAll) return null;
    var n = out.querySelectorAll('article.fault').length;
    return n > 0 ? n : null;
  }

  function wrap(name, after) {
    var orig = window[name];
    if (typeof orig !== 'function') return;
    window[name] = function () {
      var before = { problem: '', obd: '', vehicle: text('vehicle-name') };
      try { if (document.getElementById('problem')) before.problem = document.getElementById('problem').value; } catch (e) {}
      try { if (document.getElementById('obd-code')) before.obd = document.getElementById('obd-code').value; } catch (e) {}
      var args = arguments;
      var result = orig.apply(this, arguments);
      var done = function () { try { after(before, args); } catch (e) {} };
      if (result && typeof result.then === 'function') result.then(done, function () {});
      else done();
      return result;
    };
  }

  wrap('diagnose', function (before, args) {
    if (args && args[0] && args[0].refresh === true) return; // automatic re-run after the car details changed: not a new search
    var q = stripPlates(before.problem);
    if (!q) return;
    var v = parseVehicle(text('vehicle-name'));
    var entry = { type: 'diagnosis', make: v.make, model: v.model, query: q, matchedFault: firstCauseTitle() };
    var count = resultCount();
    if (count !== null) entry.count = count;
    send(entry);
  });

  wrap('lookupOBD', function (before) {
    var code = (before.obd || '').trim().toUpperCase();
    if (!code) return;
    var res = document.getElementById('obd-result');
    var title = null;
    if (res && !res.classList.contains('hidden')) {
      // OBD card: <p class="kicker">P0420</p><h3>Title</h3>. An unknown code has no <h3> (just the empty-title paragraph).
      var h = res.querySelector('.obd-card h3') || res.querySelector('h3');
      title = h ? (h.textContent || '').trim() || null : null;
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
