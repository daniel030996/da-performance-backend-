/* Pocket Mechanic website extras: symptom chips, Handy Guides, My Garage.
 * Lookup, cascade reset, New search and ranking stay in app.js. */
(function () {
  'use strict';

  var GARAGE_KEY = 'asktoby-garage';
  var garageExpanded = false;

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

  function fieldValue(id) {
    var el = $(id);
    return el && el.value ? String(el.value) : '';
  }

  function rememberCar() {
    var name = ($('vehicle-name') && $('vehicle-name').textContent) || '';
    var extra = ($('vehicle-extra') && $('vehicle-extra').textContent) || '';
    var reg = ($('reg') && $('reg').value) || '';
    if (!name && !reg) return;
    var stored = (typeof window !== 'undefined' && window.daVehicle) || {};
    var list = loadGarage().filter(function (row) {
      return (row.reg || row.name) !== (reg || name);
    });
    list.unshift({
      name: name || 'Saved car',
      extra: extra,
      reg: reg,
      make: stored.make || fieldValue('make'),
      model: stored.model || fieldValue('model'),
      year: fieldValue('year'),
      fuel: stored.fuel || fieldValue('fuel'),
      engine: fieldValue('engine'),
      trim: fieldValue('trim')
    });
    saveGarage(list);
    drawGarage();
  }

  function garageButton(car, index) {
    var label = car.name || car.reg || 'saved car';
    return '<div class="gcar-wrap"><button type="button" class="gcar" data-garage="' + index + '" data-reg="' + esc(car.reg || '') + '"><span class="a">' + esc(car.name || 'Saved car') + '</span><span class="b">' + esc(car.reg || car.extra || '') + '</span></button>'
      + '<button type="button" class="gcar-remove" data-garage-remove="' + index + '" aria-label="Remove ' + esc(label) + ' from My Garage">Remove</button></div>';
  }

  function currentFuel() {
    if (typeof daCurrentVehicle === 'function') {
      var veh = daCurrentVehicle();
      if (veh && veh.fuel) return veh.fuel;
    }
    return fieldValue('fuel') || ((window.daVehicle && window.daVehicle.fuel) || '');
  }

  function drawSymptomChips() {
    var box = document.querySelector('.chips');
    if (!box || typeof window.askSymptomChips !== 'function') return;
    var chips = window.askSymptomChips(currentFuel());
    box.innerHTML = chips.map(function (chip, i) {
      return '<button type="button" class="chipS' + (i === 1 ? ' hot' : '') + '" data-symptom="' + esc(chip.symptom) + '">' + esc(chip.label) + '</button>';
    }).join('');
  }

  function addChipSymptom(text) {
    if (typeof window.askAddSymptomChip === 'function') window.askAddSymptomChip(text);
    else {
      var problem = $('problem');
      if (problem) problem.value = text || '';
    }
    var section = $('vehicle-section');
    if (section && section.classList.contains('hidden')) {
      if (typeof askStatus === 'function') askStatus('error', 'Look up the car or choose make and model first, then tap a symptom.', 'lookup-status');
      return;
    }
    if (typeof diagnose === 'function') diagnose();
  }

  function drawGarage() {
    var list = loadGarage();
    var strip = $('garage-strip');
    var count = $('garage-count');
    var shown = garageExpanded ? list.slice(0, 12) : list.slice(0, 4);
    if (count) {
      if (list.length > 4) {
        count.hidden = false;
        count.removeAttribute('hidden');
        count.textContent = garageExpanded ? 'Show less' : ('See all · ' + list.length + ' saved');
        count.setAttribute('aria-expanded', garageExpanded ? 'true' : 'false');
        count.setAttribute('aria-controls', 'garage-strip');
      } else {
        garageExpanded = false;
        count.hidden = true;
        count.setAttribute('hidden', '');
        count.textContent = list.length ? (list.length + ' saved') : 'See all · 0 saved';
        count.setAttribute('aria-expanded', 'false');
      }
    }
    if (!strip) return;
    if (!list.length) {
      strip.innerHTML = '<p class="fine">Saved cars stay on this device after a lookup.</p>';
      return;
    }
    strip.innerHTML = shown.map(function (car, index) {
      return garageButton(car, index);
    }).join('');
    if (typeof askBindFolds === 'function') askBindFolds(document);
  }

  function openSavedCar(car) {
    if (!car) return;
    if (typeof restoreSavedCar === 'function') {
      restoreSavedCar(car);
      return;
    }
    var reg = car.reg || '';
    if (reg && $('reg')) {
      $('reg').value = reg;
      if (typeof plateLookup === 'function') plateLookup();
    }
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

  function registerWorker() {
    if (typeof window === 'undefined' || window.Capacitor) return;
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js').catch(function () {});
  }

  function wire() {
    document.body.addEventListener('click', function (e) {
      var chip = e.target.closest && e.target.closest('[data-symptom]');
      if (!chip) return;
      addChipSymptom(chip.getAttribute('data-symptom') || '');
    });
    document.querySelectorAll('[data-guide]').forEach(function (btn) {
      btn.addEventListener('click', function () { openGuide(btn.getAttribute('data-guide')); });
    });
    if ($('manual-toggle')) {
      $('manual-toggle').addEventListener('click', function () {
        if (typeof setMode === 'function') setMode('manual');
      });
    }
    if ($('garage-count')) {
      $('garage-count').addEventListener('click', function () {
        if (loadGarage().length <= 4) return;
        garageExpanded = !garageExpanded;
        drawGarage();
      });
    }
    document.body.addEventListener('click', function (e) {
      var removeBtn = e.target.closest && e.target.closest('[data-garage-remove]');
      if (removeBtn) {
        e.preventDefault();
        var removeIndex = Number(removeBtn.getAttribute('data-garage-remove'));
        var current = loadGarage();
        var visible = garageExpanded ? current.slice(0, 12) : current.slice(0, 4);
        var doomed = visible[removeIndex] || current[removeIndex];
        if (!doomed) return;
        saveGarage(current.filter(function (row) {
          return (row.reg || row.name) !== (doomed.reg || doomed.name);
        }));
        drawGarage();
        return;
      }
      var carBtn = e.target.closest && e.target.closest('[data-garage]');
      if (!carBtn) return;
      var index = Number(carBtn.getAttribute('data-garage'));
      var list = loadGarage();
      var shown = garageExpanded ? list.slice(0, 12) : list.slice(0, 4);
      openSavedCar(shown[index] || list[index]);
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
    drawSymptomChips();
    window.askRefreshSymptomChips = drawSymptomChips;
    registerWorker();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
