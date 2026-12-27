/* Pocket Mechanic website extras: symptom chips, Handy Guides, My Garage.
 * Lookup, cascade reset, New search and ranking stay in app.js. */
(function () {
  'use strict';

  var GARAGE_KEY = 'asktoby-garage';

  function $(id) { return document.getElementById(id); }

  function loadGarage() {
    try {
      var parsed = JSON.parse(localStorage.getItem(GARAGE_KEY) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) { return []; }
  }

  function saveGarage(list) {
    try { localStorage.setItem(GARAGE_KEY, JSON.stringify(list.slice(0, 12))); } catch (e) {}
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function rememberCar() {
    var name = ($('vehicle-name') && $('vehicle-name').textContent) || '';
    var extra = ($('vehicle-extra') && $('vehicle-extra').textContent) || '';
    var reg = ($('reg') && $('reg').value) || '';
    if (!name && !reg) return;
    var list = loadGarage().filter(function (row) {
      return (row.reg || row.name) !== (reg || name);
    });
    list.unshift({ name: name || 'Saved car', extra: extra, reg: reg });
    saveGarage(list);
    drawGarage();
  }

  function drawGarage() {
    var list = loadGarage();
    var strip = $('garage-strip');
    var count = $('garage-count');
    if (count) count.textContent = 'See all · ' + list.length + ' saved';
    if (!strip) return;
    if (!list.length) {
      strip.innerHTML = '<p class="fine">Saved cars stay on this device after a lookup.</p>';
      return;
    }
    strip.innerHTML = list.slice(0, 4).map(function (car) {
      return '<button type="button" class="gcar" data-reg="' + esc(car.reg || '') + '"><span class="a">' + esc(car.name || 'Saved car') + '</span><span class="b">' + esc(car.reg || car.extra || '') + '</span></button>';
    }).join('');
    if (typeof askBindFolds === 'function') askBindFolds(document);
  }

  var GUIDES = {
    lights: '<h2>Warning Lights</h2><p>A red light usually means stop when it is safe. An amber light usually means get it checked soon.</p><ul><li><strong>Engine management:</strong> the car may still drive, but a misfire or limp mode is possible. Note other symptoms and scan the code.</li><li><strong>Oil pressure (red):</strong> stop as soon as it is safe and switch off.</li><li><strong>Battery / charging:</strong> the alternator or belt may have failed.</li><li><strong>Brake (red):</strong> check the handbrake is off. If the pedal feels wrong, do not drive.</li><li><strong>Coolant temperature (red):</strong> pull over, switch off, and do not open a hot coolant cap.</li><li><strong>Airbag / SRS:</strong> the airbags may not work in a crash. Never probe the wiring.</li></ul>',
    safe: '<h2>Safe to Drive?</h2><p>If any of these are true, do not drive. Call a garage or breakdown service.</p><ul><li>Brake pedal sinks, feels spongy, or the car will not stop as it should.</li><li>Steering is heavy, loose, or the steering warning light is on.</li><li>Temperature gauge is in the red, or you can see steam.</li><li>You can smell fuel, or see a fuel leak.</li><li>A tyre is flat, bulging, or showing cords.</li><li>High-voltage / hybrid warning, smoke, or a burning smell.</li></ul>',
    garage: '<h2>Before the Garage</h2><ul><li>Write down the registration, mileage, and when the symptom happens.</li><li>Note any warning lights, smells, smoke, or recent work.</li><li>If you have a scanner, write the OBD code, for example P0420.</li><li>Ask what they will check first, and for the parts and labour split.</li><li>Do not agree to extra work until they have explained why it is needed.</li></ul>'
  };

  function openGuide(id) {
    var panel = $('guide-panel');
    if (!panel || !GUIDES[id]) return;
    panel.innerHTML = GUIDES[id];
    panel.hidden = false;
    panel.classList.remove('hidden');
    panel.removeAttribute('data-fold-ready');
    if (typeof askExpandFold === 'function') askExpandFold('guide');
    if (typeof askBindFolds === 'function') askBindFolds(panel);
  }

  function wire() {
    document.querySelectorAll('[data-symptom]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var problem = $('problem');
        var section = $('vehicle-section');
        if (problem) problem.value = btn.getAttribute('data-symptom') || '';
        if (section && section.classList.contains('hidden')) {
          if (typeof askStatus === 'function') askStatus('error', 'Look up the car or choose make and model first, then tap a symptom.', 'lookup-status');
          return;
        }
        if (typeof diagnose === 'function') diagnose();
      });
    });
    document.querySelectorAll('[data-guide]').forEach(function (btn) {
      btn.addEventListener('click', function () { openGuide(btn.getAttribute('data-guide')); });
    });
    if ($('manual-toggle')) {
      $('manual-toggle').addEventListener('click', function () {
        if (typeof setMode === 'function') setMode('manual');
      });
    }
    document.body.addEventListener('click', function (e) {
      var car = e.target.closest && e.target.closest('[data-reg]');
      if (!car) return;
      var reg = car.getAttribute('data-reg');
      if (reg && $('reg')) {
        $('reg').value = reg;
        if (typeof plateLookup === 'function') plateLookup();
      }
    });
    if (typeof plateLookup === 'function') {
      var origPlate = plateLookup;
      window.plateLookup = function () {
        var result = origPlate.apply(this, arguments);
        Promise.resolve(result).then(rememberCar, function () {});
        return result;
      };
    }
    if (typeof confirmManual === 'function') {
      var origManual = confirmManual;
      window.confirmManual = function () {
        var result = origManual.apply(this, arguments);
        rememberCar();
        return result;
      };
    }
    drawGarage();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
