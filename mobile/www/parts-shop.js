/* UK parts shopping links. Conservative keyword map, config-driven retailers.
 * Affiliate IDs are public tracking tags, never secrets. Missing IDs fall back
 * to the plain retailer search URL. */
(function (root) {
  'use strict';

  var DISCLOSURE = 'Ad: these are paid links. Ask Toby may earn a small commission if you buy, at no extra cost to you.';

  var DEFAULT_AWIN_MIDS = {
    eurocarparts: '3997',
    gsf: '12707'
  };

  var DEFAULT_RETAILERS = [
    {
      id: 'eurocarparts',
      name: 'Euro Car Parts',
      kind: 'awin',
      searchUrl: 'https://www.eurocarparts.com/search/{query}',
      awinMidKey: 'eurocarparts'
    },
    {
      id: 'gsf',
      name: 'GSF Car Parts',
      kind: 'awin',
      searchUrl: 'https://www.gsfcarparts.com/search?query={query}',
      awinMidKey: 'gsf'
    },
    {
      id: 'ebay',
      name: 'eBay UK',
      kind: 'ebay',
      searchUrl: 'https://www.ebay.co.uk/sch/i.html?_nkw={query}'
    },
    {
      id: 'amazon',
      name: 'Amazon UK',
      kind: 'amazon',
      searchUrl: 'https://www.amazon.co.uk/s?k={query}'
    }
  ];

  // Longer / more specific phrases first. Title is checked before fix text.
  var PART_RULES = [
    { part: 'dual mass flywheel', keys: ['dual mass flywheel', 'dual-mass flywheel', 'dmf'] },
    { part: 'brake pads', keys: ['brake pads', 'brake pad', 'worn pads', 'glazed pads', 'contaminated pads'] },
    { part: 'brake discs', keys: ['brake discs', 'brake disc', 'brake disks', 'brake disk', 'brake rotors', 'brake rotor'] },
    { part: 'timing belt', keys: ['timing belt', 'wet belt', 'cambelt', 'cam belt'] },
    { part: 'timing chain', keys: ['timing chain'] },
    { part: 'water pump', keys: ['water pump'] },
    { part: 'thermostat', keys: ['thermostat'] },
    { part: 'coil pack', keys: ['coil pack', 'ignition coil', 'ignition coils', 'coil packs'] },
    { part: 'spark plugs', keys: ['spark plugs', 'spark plug'] },
    { part: 'glow plugs', keys: ['glow plugs', 'glow plug'] },
    { part: 'DPF', keys: ['diesel particulate filter', 'dpf'] },
    { part: 'EGR valve', keys: ['egr valve', 'egr'] },
    { part: 'lambda sensor', keys: ['lambda sensor', 'oxygen sensor', 'o2 sensor', 'oxygen (lambda) sensor', '(lambda) sensor'] },
    { part: 'MAF sensor', keys: ['maf sensor', 'mass air flow sensor', 'mass airflow sensor'] },
    { part: 'battery', keys: ['12v battery', '12 v battery', 'car battery', 'weak or failed 12v battery', 'battery flat', 'failed battery', 'weak battery'] },
    { part: 'alternator', keys: ['alternator'] },
    { part: 'starter motor', keys: ['starter motor'] },
    { part: 'clutch kit', keys: ['clutch kit', 'worn clutch'] },
    { part: 'wheel bearing', keys: ['wheel bearing', 'hub bearing'] },
    { part: 'CV joint', keys: ['cv joint', 'cv joints', 'outer cv', 'inner cv'] },
    { part: 'drop link', keys: ['drop links', 'drop link', 'anti-roll bar drop links', 'anti roll bar drop links'] },
    { part: 'coil spring', keys: ['coil spring', 'coil springs'] },
    { part: 'shock absorber', keys: ['shock absorbers', 'shock absorber', 'shockers'] },
    { part: 'wiper blades', keys: ['wiper blades', 'wiper blade'] },
    { part: 'bulbs', keys: ['headlight bulb', 'headlamp bulb', 'blown bulb', 'bulbs', 'bulb'] },
    { part: 'drive belt', keys: ['auxiliary drive belt', 'aux belt', 'serpentine belt', 'drive belt'] },
    { part: 'fuel filter', keys: ['fuel filter'] },
    { part: 'air filter', keys: ['air filter'] },
    { part: 'cabin filter', keys: ['cabin filter', 'pollen filter', 'cabin (pollen) filter'] },
    { part: 'radiator', keys: ['radiator'] }
  ];

  var BATTERY_EXCLUDE = /key\s*fob|tpms|tyre pressure|hybrid battery|high[- ]?voltage|\bhv\b|traction battery|48\s*v|battery pack|drive battery/i;
  var CLUTCH_EXCLUDE = /dual[- ]clutch|powershift|clutch pedal|clutch switch|clutch fluid|slave cylinder|master cylinder/i;
  var REPLACE_RX = /\b(replace|renew|fit|fitted|change|changed|swap)\b/i;
  var STOP_DRIVE_RX = /\b(stop driving|don'?t drive|do not drive|do not start|don'?t start)\b/i;

  function textOf(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  }

  function lower(value) {
    return textOf(value).toLowerCase();
  }

  function hasKey(hay, key) {
    var escaped = String(key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return new RegExp('(?:^|[^a-z0-9])' + escaped + '(?:$|[^a-z0-9])', 'i').test(hay);
  }

  function isRecall(cause) {
    return !!(cause && (cause.recall || /^recall:/i.test(cause.title || '')));
  }

  function batteryAllowed(title, fix) {
    var blob = title + ' ' + fix;
    if (BATTERY_EXCLUDE.test(blob)) return false;
    if (/\b12\s*v\b/.test(blob) || /\bcar battery\b/.test(blob)) return true;
    if (/\bbattery\b/.test(title) && !/\bhybrid\b/.test(title)) return true;
    return false;
  }

  function clutchAllowed(title, fix) {
    var blob = title + ' ' + fix;
    if (CLUTCH_EXCLUDE.test(title) && !/\bclutch kit\b/.test(blob) && !/\bworn clutch\b/.test(title)) return false;
    return /\bclutch kit\b/.test(blob) || /\bworn clutch\b/.test(title) || (/\bclutch\b/.test(title) && REPLACE_RX.test(fix));
  }

  function matchRule(hay, rule) {
    for (var i = 0; i < rule.keys.length; i++) {
      if (hasKey(hay, rule.keys[i])) return true;
    }
    return false;
  }

  function matchPart(cause) {
    if (!cause || isRecall(cause)) return '';
    var title = lower(cause.title);
    var fix = lower(cause.fix || cause.advice);
    if (!title && !fix) return '';

    var pass;
    for (pass = 0; pass < 2; pass++) {
      for (var i = 0; i < PART_RULES.length; i++) {
        var rule = PART_RULES[i];
        var inTitle = matchRule(title, rule);
        var inFix = matchRule(fix, rule);
        if (pass === 0 && !inTitle) continue;
        if (pass === 1 && (inTitle || !inFix || !REPLACE_RX.test(fix))) continue;
        if (rule.part === 'battery' && !batteryAllowed(title, fix)) continue;
        if (rule.part === 'clutch kit' && !clutchAllowed(title, fix)) continue;
        if (rule.part === 'bulbs' && /led unit|whole lamp/.test(title) && !/\bbulb/.test(title)) continue;
        if (rule.part === 'radiator' && /cooling fan/.test(title)) continue;
        return rule.part;
      }
    }
    if ((title === 'battery' || /^battery\b/.test(title)) && batteryAllowed(title, fix)) return 'battery';
    return '';
  }

  function saysStopDriving(cause) {
    if (!cause) return false;
    return STOP_DRIVE_RX.test([cause.title, cause.fix, cause.warning, cause.advice].map(textOf).join(' '));
  }

  function engineBit(engine) {
    var s = textOf(engine);
    if (!s) return '';
    if (/^\d+(\.\d+)?L$/i.test(s)) return s.replace(/L$/i, '');
    return s;
  }

  function searchQuery(part, vehicle) {
    var v = vehicle || {};
    return [part, v.make, v.model, v.year, engineBit(v.engine)]
      .map(textOf)
      .filter(Boolean)
      .join(' ');
  }

  function cleanId(value, pattern) {
    var s = textOf(value);
    if (!s) return '';
    return pattern.test(s) ? s : '';
  }

  function publicConfig(env) {
    env = env || {};
    var amazonTag = cleanId(env.AFFILIATE_AMAZON_TAG, /^[A-Za-z0-9._-]{1,64}$/);
    var ebayCampid = cleanId(env.AFFILIATE_EBAY_CAMPID, /^[A-Za-z0-9_-]{4,32}$/);
    var awinId = cleanId(env.AFFILIATE_AWIN_ID, /^[0-9]{1,12}$/);
    var ecpMid = cleanId(env.AFFILIATE_AWIN_ECP_MID, /^[0-9]{1,12}$/) || DEFAULT_AWIN_MIDS.eurocarparts;
    var gsfMid = cleanId(env.AFFILIATE_AWIN_GSF_MID, /^[0-9]{1,12}$/) || DEFAULT_AWIN_MIDS.gsf;
    var awinMids = {
      eurocarparts: ecpMid,
      gsf: gsfMid
    };
    return {
      disclosure: DISCLOSURE,
      retailers: DEFAULT_RETAILERS.map(function (row) {
        return {
          id: row.id,
          name: row.name,
          kind: row.kind,
          searchUrl: row.searchUrl,
          awinMidKey: row.awinMidKey || ''
        };
      }),
      affiliates: {
        amazonTag: amazonTag,
        ebayCampid: ebayCampid,
        awinId: awinId,
        awinMids: awinMids
      }
    };
  }

  function defaultClientConfig() {
    return publicConfig({});
  }

  function fillSearchUrl(template, query) {
    var encoded = encodeURIComponent(query);
    return String(template || '').replace(/\{query\}/g, encoded);
  }

  function retailerUrl(retailer, query, config) {
    var r = retailer || {};
    var plain = fillSearchUrl(r.searchUrl, query);
    if (!plain) return '';
    var aff = (config && config.affiliates) || {};
    if (r.kind === 'amazon' && aff.amazonTag) {
      return plain + (plain.indexOf('?') >= 0 ? '&' : '?') + 'tag=' + encodeURIComponent(aff.amazonTag);
    }
    if (r.kind === 'ebay' && aff.ebayCampid) {
      return plain
        + (plain.indexOf('?') >= 0 ? '&' : '?')
        + 'mkcid=1&mkrid=710-53481-19255-0&siteid=3&campid=' + encodeURIComponent(aff.ebayCampid)
        + '&toolid=10001&mkevt=1';
    }
    if (r.kind === 'awin' && aff.awinId) {
      var mid = aff.awinMids && r.awinMidKey ? aff.awinMids[r.awinMidKey] : '';
      if (mid) {
        return 'https://www.awin1.com/cread.php?awinmid=' + encodeURIComponent(mid)
          + '&awinaffid=' + encodeURIComponent(aff.awinId)
          + '&ued=' + encodeURIComponent(plain);
      }
    }
    return plain;
  }

  function retailerLinks(part, vehicle, config) {
    var cfg = config && config.retailers ? config : defaultClientConfig();
    var query = searchQuery(part, vehicle);
    return (cfg.retailers || []).map(function (retailer) {
      return {
        id: retailer.id,
        name: retailer.name,
        query: query,
        url: retailerUrl(retailer, query, cfg)
      };
    }).filter(function (row) { return row.url; });
  }

  function partsOffer(cause, vehicle, config) {
    var part = matchPart(cause);
    if (!part) return null;
    return {
      part: part,
      query: searchQuery(part, vehicle),
      links: retailerLinks(part, vehicle, config),
      afterSafety: saysStopDriving(cause)
    };
  }

  var api = {
    DISCLOSURE: DISCLOSURE,
    DEFAULT_RETAILERS: DEFAULT_RETAILERS,
    DEFAULT_AWIN_MIDS: DEFAULT_AWIN_MIDS,
    PART_RULES: PART_RULES,
    matchPart: matchPart,
    saysStopDriving: saysStopDriving,
    searchQuery: searchQuery,
    publicConfig: publicConfig,
    defaultClientConfig: defaultClientConfig,
    retailerUrl: retailerUrl,
    retailerLinks: retailerLinks,
    partsOffer: partsOffer
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.AskTobyParts = api;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
