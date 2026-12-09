/**
 * Language and script handling for the sales chat.
 *
 * The customer decides the language: whatever they write in, the agent answers in. Two separate things matter:
 *   - script   (latin | gujarati | devanagari)  - read from the characters, so this is exact and done in code
 *   - language (english | hindi | hinglish | gujarati | gujlish) - the model decides; here we only give it a hint
 * Hinglish / Gujlish = Hindi / Gujarati typed in English letters (usually mixed with English words).
 */

export const SCRIPTS = ["latin", "gujarati", "devanagari"];
export const LANGUAGES = ["english", "hindi", "hinglish", "gujarati", "gujlish"];

// A letter or vowel sign of the given script (digits and punctuation do not count).
const LETTER = {
  latin: /(?=[\p{L}\p{M}])\p{Script=Latin}/gu,
  gujarati: /(?=[\p{L}\p{M}])\p{Script=Gujarati}/gu,
  devanagari: /(?=[\p{L}\p{M}])\p{Script=Devanagari}/gu,
};

export function scriptCounts(text) {
  const s = String(text ?? "");
  return Object.fromEntries(SCRIPTS.map((k) => [k, (s.match(LETTER[k]) || []).length]));
}

/** Dominant script of the letters in `text`, or `fallback` when it has no letters (e.g. just "9876543210" or "ok?"). */
export function detectScript(text, fallback = null) {
  const c = scriptCounts(text);
  const [best, n] = Object.entries(c).sort((a, b) => b[1] - a[1])[0];
  return n > 0 ? best : fallback;
}

/**
 * Does a reply use the script it was supposed to? Brand names, model names and units stay in English letters
 * inside Gujarati / Hindi sentences, so for those scripts the target script only has to be a good share of the letters.
 */
export function replyMatchesScript(reply, script) {
  const c = scriptCounts(reply);
  const total = c.latin + c.gujarati + c.devanagari;
  if (total === 0) return true;
  if (script === "latin") return (c.gujarati + c.devanagari) / total <= 0.1;
  return c[script] / total >= 0.4;
}

/** "૧૨૩" and "१२३" -> "123", so amounts and phone numbers can be read whatever digits the customer typed. */
export function normalizeDigits(text) {
  return String(text ?? "").replace(/[૦-૯०-९]/g, (ch) => {
    const code = ch.charCodeAt(0);
    return String(code >= 0x0ae6 ? code - 0x0ae6 : code - 0x0966);
  });
}

// Words that are clearly Gujarati / Hindi when typed in English letters. Ambiguous ones ("ma", "hu", "su", "che") are left out.
const GUJLISH_WORDS = new Set(
  ("kem cho chho chhe chhu shu shun joiye joie tame tamne tamaru tamari mane maru mari amne amaru ketla ketlu kyare kyan nathi nai saru sari " +
    "maate mate ane pan aavo avo karo kari gadi bhai ben kaho kaheso thase hase bahu ghanu thodu vadhare ochhu bhav paisa levi levu jovi jovu " +
    "aapo aapjo kevi kevu kharidvi kharidvu vaat batavo kahevu che chho chu hatu hati karu karish karso karse aapiye apiye batavu batavish jovo juo " +
    "mara maro vagye vage avu aavu avish aavish naam aaje kale parso sathe ghare avjo aavjo chalse chalshe malse hoy thay thaay shakay shakaay madad jarur ketli kone ahiya tya hamna pachhi").split(" "),
);
const HINGLISH_WORDS = new Set(
  ("kya hai hain kitna kitne kitni chahiye nahi nahin aap aapka aapki mujhe mera meri hum humko batao bataiye kripya accha achha theek kaise kab " +
    "kahan wala wali gaadi paisa kam jyada zyada thoda bahut dikhao dikhaiye lena leni dena karna karo hoga hogi haan aapne isme isko mein hoon " +
    "bas abhi phir yaar sakte sakta sakti dekh dekhiye milega milegi lijiye bataiyega zaroor bilkul").split(" "),
);

const ENGLISH_WORDS = new Set(
  ("the is are was am can you your what how which does did my we for with of and this that it have has will would please thanks thank yes hello " +
    "looking want need any there here from about").split(" "),
);
// The same language when typed in English letters.
const LATIN_FORM = { english: "english", hindi: "hinglish", hinglish: "hinglish", gujarati: "gujlish", gujlish: "gujlish" };

/**
 * A hint for the model about what the customer is writing. `language` is the best guess, `confident` says whether the
 * evidence is clear; the model has the final say (it sees the whole conversation).
 */
export function languageHint(text, previous = null) {
  const script = detectScript(text, null);
  if (script === "gujarati") return { script, language: "gujarati", confident: true };
  if (script === "devanagari") return { script, language: "hindi", confident: true };
  if (script === null) return { script: null, language: previous, confident: false };

  const words = normalizeDigits(text).toLowerCase().match(/[a-z]+/g) ?? [];
  const g = words.filter((w) => GUJLISH_WORDS.has(w)).length;
  const h = words.filter((w) => HINGLISH_WORDS.has(w)).length;
  if (g || h) return { script, language: g >= h ? "gujlish" : "hinglish", confident: true };

  // No Gujarati / Hindi marker words. Only call it English when it reads like English; a short or ambiguous message
  // ("ok", "saturday 11 vagye avu") keeps the language the customer has been using, in English letters.
  const english = words.filter((w) => ENGLISH_WORDS.has(w)).length;
  if (english >= 2 || !previous) return { script, language: "english", confident: english >= 2 };
  return { script, language: LATIN_FORM[previous] ?? previous, confident: false };
}

const countMarkers = (text, set) => (normalizeDigits(text).toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => set.has(w)).length;
const wordCount = (text) => (String(text).match(/[\p{L}\p{M}]+/gu) ?? []).length;

/**
 * Hinglish and Gujlish are typed in English letters like English is, so the script check cannot tell them apart.
 * This checks the reply actually contains Gujarati / Hindi words (and, for Gujlish, not mostly Hindi ones).
 * Short replies are not judged. Returns null when fine, else what is wrong.
 */
export function replyLanguageProblem(reply, language, script) {
  if (script !== "latin" || !["gujlish", "hinglish"].includes(language)) return null;
  const words = wordCount(reply);
  if (words < 6) return null;
  const g = countMarkers(reply, GUJLISH_WORDS);
  const h = countMarkers(reply, HINGLISH_WORDS);
  const own = language === "gujlish" ? g : h;
  const other = language === "gujlish" ? h : g;
  const need = words >= 18 ? 2 : 1;
  if (other > own) return `it uses more ${language === "gujlish" ? "Hindi" : "Gujarati"} words than ${language === "gujlish" ? "Gujarati" : "Hindi"} ones`;
  if (own < need) return `it reads like English; write it in ${language === "gujlish" ? "Gujlish (Gujarati words in English letters)" : "Hinglish (Hindi words in English letters)"}`;
  return null;
}

/** Plain-language description of the language/script pair, used in the prompt. */
export function describeLanguage(language, script) {
  const names = {
    english: "English",
    hindi: "Hindi",
    hinglish: "Hinglish (Hindi written in English letters, mixed with English words the way people text)",
    gujarati: "Gujarati",
    gujlish: "Gujlish (Gujarati written in English letters, mixed with English words the way people text)",
  };
  const scripts = { latin: "English (Latin) letters", gujarati: "Gujarati script (ગુજરાતી)", devanagari: "Devanagari script (हिन्दी)" };
  return `${names[language] ?? "the customer's language"}, written in ${scripts[script] ?? "the customer's script"}`;
}

/**
 * Last-resort messages, used when the assistant cannot give a verified answer. Keyed by language, then script.
 * `{business}` is filled in by the caller.
 */
const SAFE = {
  confirm: {
    english: "Let me confirm that with our team so I give you the exact details. Could I take your number so they can call you back?",
    hinglish: "Main iske liye humari team se confirm kar leti hoon, taaki aapko bilkul sahi jaankari mile. Kya aap apna number de sakte hain, team aapko call kar legi?",
    hindi: "मैं इसके लिए हमारी टीम से पुष्टि कर लेती हूँ ताकि आपको बिल्कुल सही जानकारी मिले। क्या आप अपना नंबर दे सकते हैं, टीम आपको कॉल करेगी?",
    gujlish: "Hu aani maate amari team sathe confirm kari lau, jethi tamne ekdam sachi mahiti male. Tamaro number aapso? Team tamne call karse.",
    gujarati: "હું આ માટે અમારી ટીમ સાથે કન્ફર્મ કરી લઉં, જેથી તમને બિલકુલ સાચી માહિતી મળે. તમારો નંબર આપશો? ટીમ તમને કૉલ કરશે.",
  },
};

export function safeMessage(kind, language, script) {
  const set = SAFE[kind];
  const byScript = { gujarati: "gujarati", devanagari: "hindi" };
  const key = set[language] && (script === "latin" ? !["gujarati", "hindi"].includes(language) : true) ? language : script === "latin" ? "english" : byScript[script];
  return set[key] ?? set.english;
}
