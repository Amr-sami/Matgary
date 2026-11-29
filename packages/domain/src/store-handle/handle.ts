/**
 * Store handle from a store name — the @-suffix every staff login uses
 * (ahmed@<handle>). The server accepts [a-z0-9-], 2–40 chars, no leading or
 * trailing hyphen, so an Arabic name has to be turned into Latin letters:
 *
 *   "الحناوي ستور"  → "elhenawystore"
 *   "كورنر ستور"    → "cornerstore"
 *   "Corner Store"  → "cornerstore"
 *
 * How, per word:
 *  1. A word we know (shop words, English loanwords written in Arabic, common
 *     Egyptian names) uses its usual Latin spelling — no letter-by-letter
 *     rule gets "كورنر" to "corner".
 *  2. Otherwise the definite article "ال" becomes "el" (Egyptian, as in
 *     El-Henawy), and letters map one by one with Egyptian values (ج → g,
 *     ق → k). Arabic writes no short vowels, so an "e" is put between two
 *     consonants that would otherwise sit together: حناوي → h·e·nawy.
 *  3. Latin words and digits pass through, lowercased; Arabic-Indic digits
 *     become 0–9. Everything else is dropped.
 *
 * Words are joined with nothing between them, as in the examples. It is only
 * a suggestion: the field stays editable and the server checks availability.
 *
 * Shared by the web and mobile sign-up forms so both suggest the same handle.
 */

const KNOWN: Record<string, string> = {
  // Shop words
  "ستور": "store", "استور": "store", "متجر": "store", "محل": "shop", "محلات": "shops", "شوب": "shop",
  "ماركت": "market", "سوبرماركت": "supermarket", "سوبر": "super", "هايبر": "hyper", "ميني": "mini",
  "مول": "mall", "سنتر": "center", "سنترو": "centro", "كورنر": "corner", "هاوس": "house", "جاليري": "gallery",
  "معرض": "showroom", "سوق": "souq", "بازار": "bazaar", "بوتيك": "boutique", "فاشون": "fashion",
  "ستايل": "style", "بيوتي": "beauty", "كافيه": "cafe", "كافي": "cafe", "ستوديو": "studio", "جروب": "group",
  "تك": "tech", "تكنولوجي": "technology", "موبايل": "mobile", "فون": "phone", "كمبيوتر": "computer",
  "برفيوم": "perfume", "برفيومز": "perfumes", "بارفان": "parfums", "بارفيوم": "parfum", "عطور": "perfumes",
  "ووتش": "watch", "ساعات": "watches", "نظارات": "optics", "اوبتيكال": "optical", "صيدلية": "pharmacy",
  "فارما": "pharma", "ماركة": "brand", "براند": "brand", "اونلاين": "online", "اكسبريس": "express",
  "بلس": "plus", "برو": "pro", "جولد": "gold", "ستار": "star", "كينج": "king", "كنج": "king",
  "سيتي": "city", "لاند": "land", "وورلد": "world", "زون": "zone", "بوينت": "point", "فاميلي": "family",
  "كيدز": "kids", "بيبي": "baby", "هوم": "home", "اكسسوارات": "accessories", "اكسسوار": "accessories",
  "تريد": "trade", "تجارة": "trade", "للتجارة": "trading", "شركة": "co", "اند": "and", "و": "and",
  // Common names and words in Egyptian shop names
  "محمد": "mohamed", "احمد": "ahmed", "أحمد": "ahmed", "محمود": "mahmoud", "مصطفى": "mostafa",
  "علي": "ali", "عمر": "omar", "عمرو": "amr", "حسن": "hassan", "حسين": "hussein", "ابراهيم": "ibrahim",
  "إبراهيم": "ibrahim", "يوسف": "youssef", "خالد": "khaled", "سامي": "samy", "كريم": "karim",
  "طارق": "tarek", "عادل": "adel", "سارة": "sara", "مريم": "mariam", "فاطمة": "fatma", "منى": "mona",
  "الحاج": "elhag", "حاج": "hag", "ابو": "abou", "أبو": "abou", "ام": "om", "أم": "om", "اولاد": "awlad",
  "أولاد": "awlad", "بيت": "beit", "دار": "dar", "النور": "elnour", "نور": "nour", "الامل": "elamal",
  "الأمل": "elamal", "السلام": "elsalam", "الهدى": "elhoda", "الرحمة": "elrahma", "البركة": "elbaraka",
  "مصر": "masr", "المصري": "elmasry", "القاهرة": "cairo", "الاسكندرية": "alex", "الإسكندرية": "alex",
  "الحناوي": "elhenawy", "حناوي": "henawy",
};

const LETTERS: Record<string, string> = {
  "ا": "a", "أ": "a", "إ": "e", "آ": "a", "ٱ": "a", "ء": "", "ؤ": "o", "ئ": "e",
  "ب": "b", "ت": "t", "ث": "th", "ج": "g", "ح": "h", "خ": "kh", "د": "d", "ذ": "z", "ر": "r", "ز": "z",
  "س": "s", "ش": "sh", "ص": "s", "ض": "d", "ط": "t", "ظ": "z", "ع": "a", "غ": "gh", "ف": "f", "ق": "k",
  "ك": "k", "ل": "l", "م": "m", "ن": "n", "ه": "h", "ة": "a", "و": "w", "ي": "y", "ى": "a",
  "پ": "p", "چ": "ch", "ڤ": "v", "گ": "g",
};

/** Letters that already carry a vowel sound when they sit between consonants. */
const VOWEL_LETTERS = new Set(["ا", "أ", "إ", "آ", "ٱ", "و", "ي", "ى", "ة", "ع"]);

const DIACRITICS = /[ً-ٰٟـ]/g; // harakat, dagger alef, tatweel
const ARABIC_DIGITS = /[٠-٩۰-۹]/g;

function normalise(word: string): string {
  return word
    .replace(DIACRITICS, "")
    .replace(ARABIC_DIGITS, (d) => String((d.charCodeAt(0) & 0xf) % 10));
}

/** One Arabic word, letter by letter, with Egyptian values and helper vowels. */
function spell(word: string): string {
  let prefix = "";
  let rest = word;
  if (rest.length > 3 && (rest.startsWith("ال") || rest.startsWith("أل"))) {
    prefix = "el";
    rest = rest.slice(2);
  }
  const chars = [...rest];
  const isCons = (c: string | undefined) => c !== undefined && LETTERS[c] !== undefined && LETTERS[c] !== "" && !VOWEL_LETTERS.has(c);
  const isVowel = (c: string | undefined) => c !== undefined && VOWEL_LETTERS.has(c);
  let out = "";
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const prev = chars[i - 1];
    const next = chars[i + 1];
    const last = i === chars.length - 1;
    let latin: string;
    if (ch === "و") {
      // Consonant w at the start or after a vowel (ناوي → nawy); vowel o otherwise.
      latin = i === 0 || isVowel(prev) ? "w" : "o";
    } else if (ch === "ي") {
      // y at the start, after a vowel, or as the final -y of Egyptian names; i inside.
      latin = i === 0 || isVowel(prev) || last ? "y" : "i";
    } else {
      latin = LETTERS[ch] ?? (/[a-z0-9]/i.test(ch) ? ch.toLowerCase() : "");
    }
    // Arabic writes no short vowels. Sound one after the first consonant when
    // a consonant follows (حن → hen), and before a final consonant that
    // follows another (خزن → khzen).
    if (last && i > 0 && isCons(ch) && isCons(prev) && !(i === 1)) out += "e";
    out += latin;
    if (i === 0 && isCons(ch) && isCons(next)) out += "e";
  }
  // "aw" / "ay" endings read naturally; doubled helper vowels collapse.
  // عا at the start reads as one "a" (عالم → alem); doubled helper vowels collapse.
  return (prefix + out.replace(/^aa/, "a")).replace(/e{2,}/g, "e");
}

function wordToLatin(raw: string): string {
  const w = normalise(raw);
  if (!w) return "";
  if (/^[a-z0-9-]+$/i.test(w)) return w.toLowerCase();
  const known = KNOWN[w];
  if (known) return known;
  // "ال" + a known word: الماركت → elmarket.
  if (w.startsWith("ال") && KNOWN[w.slice(2)]) return "el" + KNOWN[w.slice(2)];
  return spell(w);
}

/**
 * The handle we suggest for a store name, or "" when nothing usable is left
 * (then the caller falls back to the e-mail-based suggestion).
 */
export function handleFromStoreName(name: string): string {
  const joined = name
    .trim()
    .split(/[\s_.,،·/\\|&+-]+/)
    .map(wordToLatin)
    .join("")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return joined.length >= 2 ? joined : "";
}

/**
 * What a handle input keeps from a keystroke: Arabic runs are spelled in
 * Latin letters (instead of being dropped), then anything outside [a-z0-9-]
 * is removed. Used as the input's onChange filter.
 */
export function sanitizeHandleInput(value: string): string {
  const latin = /[\u0600-\u06FF]/.test(value)
    ? value.replace(/[\u0600-\u06FF\s]+/g, (run) => handleFromStoreName(run))
    : value;
  return latin.toLowerCase().replace(/[^a-z0-9-]/g, "");
}
