"use strict";

const STOP_WORDS = new Set([
  "אתה", "זוכר", "זוכרת", "שאתמול", "אתמול", "היום", "שלשום", "היה", "היתה", "הייתה",
  "לנו", "שיחה", "שיחות", "דיברנו", "על", "בנוגע", "לזה", "מה", "איך", "למה", "מתי",
  "איפה", "מי", "האם", "אפשר", "תגיד", "תזכיר", "לי", "שלי", "היי", "נושא", "קודם",
  "קודמת", "יום", "אני"
]);

const WORD_DIGITS_RAW = {
  אפס: "0", אחת: "1", אחד: "1", שתיים: "2", שניים: "2", שתי: "2", שלוש: "3",
  ארבע: "4", חמש: "5", שש: "6", שבע: "7", שמונה: "8", תשע: "9"
};
// המפתחות עוברים אותו נירמול כמו הקלט (למשל ם -> מ), אחרת המילים לא יזוהו
const WORD_DIGITS = Object.fromEntries(
  Object.entries(WORD_DIGITS_RAW).map(([word, digit]) => [normalizeText(word), digit])
);

const RECALL_RE = /זוכר|דיברנו|היה לנו שיחה|שיחה על|תזכיר לי|בנוגע ל|מה דיברנו/;
const PREFIX_RE = /^[הובלמכש](?=.{2,})/;

function normalizeText(text) {
  if (!text) return "";
  return String(text)
    .replace(/[\u0591-\u05C7]/g, "")
    .replace(/[,.?!:;'"״׳`_\-*~#–—&=<>/()\\[\]{}]/g, " ")
    .replace(/ם/g, "מ")
    .replace(/ן/g, "נ")
    .replace(/ץ/g, "צ")
    .replace(/ף/g, "פ")
    .replace(/ך/g, "כ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// טקסט שנשלח לימות המשיח (id_list_message) חייב להיות נקי מתווים שמשבשים את הפורמט
function sanitizeForYemot(text) {
  const clean = String(text || "")
    .replace(/[\r\n]+/g, " ")
    .replace(/[,.?!:;'"״׳`_\-*~#–—&=<>/()\\[\]{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean || "אנא נסה שוב";
}

// התאמה לפי מילה שלמה (למנוע התאמות בתוך מילים אחרות)
function containsWord(normalized, phrase) {
  return ` ${normalized} `.includes(` ${phrase} `);
}

function containsAnyWord(normalized, phrases) {
  return phrases.some((p) => containsWord(normalized, p));
}

function containsAnyTrigger(normalized, triggers) {
  return triggers.some((t) => normalized.includes(t));
}

function isTopicRecallQuestion(text) {
  return RECALL_RE.test(normalizeText(text));
}

function extractTopicKeywords(text) {
  const words = normalizeText(text)
    .replace(/[^\u0590-\u05FFa-z0-9 ]/g, " ")
    .split(" ")
    .filter(Boolean);

  const keywords = [];
  for (const raw of words) {
    const stem = raw.length > 3 ? raw.replace(PREFIX_RE, "") : raw;
    if (STOP_WORDS.has(raw) || STOP_WORDS.has(stem) || stem.length < 2) continue;
    for (const candidate of [raw, stem]) {
      if (candidate.length >= 2 && !keywords.includes(candidate)) keywords.push(candidate);
    }
  }
  return keywords;
}

// מחזיר את המילים שאחרי הטריגר הראשון שנמצא (לשם / עיר)
function extractAfterTrigger(normalized, triggers, maxWords = 1) {
  for (const trigger of triggers) {
    const idx = normalized.indexOf(trigger);
    if (idx === -1) continue;
    const value = normalized
      .slice(idx + trigger.length)
      .trim()
      .split(" ")
      .filter(Boolean)
      .slice(0, maxWords)
      .join(" ");
    if (value.length >= 2) return value;
  }
  return null;
}

// "שתיים חמש שמונה" -> "258"
function digitsFromSpoken(text) {
  return normalizeText(text)
    .split(" ")
    .map((w) => WORD_DIGITS[w] ?? w)
    .join("")
    .replace(/\D/g, "");
}

module.exports = {
  normalizeText,
  sanitizeForYemot,
  containsWord,
  containsAnyWord,
  containsAnyTrigger,
  isTopicRecallQuestion,
  extractTopicKeywords,
  extractAfterTrigger,
  digitsFromSpoken
};
