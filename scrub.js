// Privacy: strip anything that looks like a UK registration plate, VIN, NI number, postcode or contact detail
// before it is stored in the search log or fault log. Kept in its own file so it can be unit tested.

// Words that look like plate parts but are ordinary text (engine/trim codes, units, short words)
const COMMON_WORDS = "six|five|four|seven|eight|nine|ten|the|and|for|low|jet|bus|van|new|old|can|may|not|has|was|are|one|two|all|its|car|any|off|out|set|key|max|top|hot|wet|dry|gas|oil|air|fan|box".split("|");
const NOT_PLATE_TAIL = new Set(COMMON_WORDS.concat(["mph", "kph", "kmh", "rpm", "mpg", "psi", "bar", "min", "sec", "hrs", "deg", "mil", "per", "ish", "tdi", "cdi", "tsi", "tfsi", "gti", "gtd", "amg", "suv", "mpv", "vti", "hdi", "dci", "gdi", "crd", "vvt", "ecu", "dpf", "egr", "abs", "esp", "srs", "led", "bhp", "kwh"]));
const NOT_PLATE_HEAD = new Set(COMMON_WORDS.concat(["bmw", "kia", "byd", "gwm", "daf", "vag", "crv", "hrv", "at", "in", "on", "up", "to", "by", "of", "or", "if", "is", "it", "be", "as", "so", "no", "my", "me", "we", "he", "do", "go", "an", "am", "us", "tdi", "cdi", "tsi", "gti", "amg", "dci", "hdi", "ecu", "dpf", "egr", "abs", "esp", "srs", "led", "bhp", "mph", "rpm", "psi", "kph", "min", "sec"]));

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/g;
const NI_NUMBER = /\b[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z][\s-]?\d{2}[\s-]?\d{2}[\s-]?\d{2}[\s-]?[A-D]\b/gi;
const VIN = /\b(?=[A-HJ-NPR-Z0-9]*\d)(?=[A-HJ-NPR-Z0-9]*[A-HJ-NPR-Z])[A-HJ-NPR-Z0-9]{17}\b/gi;
const POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/gi;
// UK numbers: +44 / 0044 / international with +, or a leading 0 and 10 to 11 digits in total. Bare year + mileage ("2012 115000") is not a phone number.
const PHONE = /(?:\+|\b00)\d{1,3}[\s-]?\(?\d\)?(?:[\s-]?\d){7,11}\b|\b0\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}\b|\b\d{10,}\b/g;
// Current format AB12 CDE in any spacing: "AB12CDE", "AB12 CDE", "AB 12 CDE", "AB-12-CDE"
const PLATE_CURRENT = /\b([A-Z]{2})([\s-]?)(\d{2})[\s-]?([A-Z]{3})\b/gi;
// Older formats: prefix A123 BCD (1983-2001) and suffix ABC 123D (1963-1983)
const PLATE_PREFIX = /\b[A-Z]\d{1,3}[\s-]?([A-Z]{3})\b/gi;
const PLATE_SUFFIX = /\b([A-Z]{3})[\s-]?\d{1,3}[A-Z]\b/gi;

function stripPlates(text) {
  let s = String(text);
  s = s.replace(PLATE_CURRENT, (m, head, gap, _d, tail) => {
    // "at 70 mph", "up 60 psi": only plates written without a gap after the letters are certain
    if (gap && (NOT_PLATE_HEAD.has(head.toLowerCase()) || NOT_PLATE_TAIL.has(tail.toLowerCase()))) return m;
    return "[reg]";
  });
  s = s.replace(PLATE_PREFIX, (m, tail) => (NOT_PLATE_TAIL.has(tail.toLowerCase()) ? m : "[reg]"));
  s = s.replace(PLATE_SUFFIX, (m, head) => (NOT_PLATE_HEAD.has(head.toLowerCase()) ? m : "[reg]"));
  return s;
}

function scrub(value, max) {
  if (value === undefined || value === null) return null;
  let s = String(value).replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  s = s.replace(EMAIL, "[email]");
  s = s.replace(VIN, "[vin]");
  s = s.replace(NI_NUMBER, "[ni]");
  s = s.replace(PHONE, "[number]");
  s = stripPlates(s);
  s = s.replace(POSTCODE, "[postcode]");
  s = s.replace(/\s+/g, " ").slice(0, max);
  return s || null;
}

module.exports = { scrub, stripPlates };
