"use strict";

try {
  require("dotenv").config();
} catch (_) {}

// אם השרת קורס בשקט, השגיאה תופיע בלוג במקום להיעלם
process.on("uncaughtException", (err) => console.error("💥 [Crash] uncaughtException:", err));
process.on("unhandledRejection", (err) => console.error("💥 [Crash] unhandledRejection:", err));

const crypto = require("crypto");
const express = require("express");

const config = require("./config");
const prompts = require("./prompts");
const db = require("./lib/supabase");
const yemot = require("./lib/yemot");
const { synthesizeWav } = require("./lib/tts");
const { fetchSongWav } = require("./lib/song");
const { transcribe } = require("./lib/stt");
const { answerWithFallback } = require("./lib/llm");
const {
  normalizeText,
  containsAnyWord,
  containsAnyTrigger,
  isTopicRecallQuestion,
  extractTopicKeywords,
  extractAfterTrigger,
  digitsFromSpoken
} = require("./lib/text");

// ---------- הגדרות מתוך משתני סביבה בלבד ----------
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || "";
const ADMIN_PHONE = (process.env.ADMIN_PHONE || "").replace(/\D/g, "");
const ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || "").replace(/\D/g, "");
const AUDIO_FOLDER = /^\d{1,3}$/.test(process.env.TARGET_AUDIO_FOLDER || "") ? process.env.TARGET_AUDIO_FOLDER : "1";
const AI_KEYS = {
  gemini: config.listFromEnv("GEMINI_API_KEYS", "GEMINI_API_KEY"),
  openai: config.listFromEnv("OPENAI_API_KEYS", "OPENAI_API_KEY"),
  openrouter: config.listFromEnv("OPENROUTER_API_KEYS", "OPENROUTER_API_KEY")
};

const RATE_LIMIT_PER_MINUTE = 10;
const SESSION_TTL_MS = 10 * 60 * 1000;
const HISTORY_MESSAGES = 6;
const AI_BUDGET_MS = 25000;

const app = express();
app.use(express.urlencoded({ extended: false, limit: "100kb" }));
app.use(express.json({ limit: "100kb" }));

// לוג של כל בקשה שמגיעה לשרת. מציג רק שמות פרמטרים, בלי ערכים ובלי הסוד
app.use((req, _res, next) => {
  const query = Object.keys(req.query || {}).join(",") || "-";
  const body = Object.keys(req.body || {}).join(",") || "-";
  console.log(`📨 [Request] ${req.method} ${req.path} | query=[${query}] | body=[${body}] | secret=${req.query?.secret ? "yes" : "no"}`);
  next();
});

// ---------- מצב בזיכרון ----------
const sessions = new Map();
const rateBuckets = new Map();
const recentCalls = new Map();

setInterval(() => {
  const now = Date.now();
  for (const [phone, session] of sessions) {
    if (now - session.lastActive > SESSION_TTL_MS) sessions.delete(phone);
  }
  for (const [phone, stamps] of rateBuckets) {
    if (!stamps.some((t) => now - t < 60000)) rateBuckets.delete(phone);
  }
  for (const [id, ts] of recentCalls) {
    if (now - ts > 30000) recentCalls.delete(id);
  }
}, 60000).unref();

function newSession() {
  return {
    history: [],
    language: "he",
    persona: "רוני",
    userName: null,
    userCity: null,
    profileLoaded: false,
    blockedAttempts: 0,
    isAdminAuthenticated: false,
    awaitingAdminPassword: false,
    lastActive: Date.now()
  };
}

function getSession(phone) {
  let session = sessions.get(phone);
  if (!session) {
    session = newSession();
    sessions.set(phone, session);
  }
  session.lastActive = Date.now();
  return session;
}

function allowRequest(phone) {
  const now = Date.now();
  const recent = (rateBuckets.get(phone) || []).filter((t) => now - t < 60000);
  if (recent.length >= RATE_LIMIT_PER_MINUTE) {
    rateBuckets.set(phone, recent);
    return false;
  }
  recent.push(now);
  rateBuckets.set(phone, recent);
  return true;
}

// true אם השיחה כבר טופלה לאחרונה (קריאה כפולה מימות המשיח)
function markCallSeen(callId) {
  if (recentCalls.has(callId)) return true;
  recentCalls.set(callId, Date.now());
  return false;
}

// ---------- עזרים ----------
function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

// אימות: כל קריאה חייבת לכלול ?secret=WEBHOOK_SECRET בכתובת ה-Webhook בימות המשיח
function isAuthorized(req) {
  if (!WEBHOOK_SECRET) return false;
  const given = req.query?.secret ?? req.body?.secret;
  return typeof given === "string" && safeEqual(given, WEBHOOK_SECRET);
}

function buildCallerAudioId(phone, callId) {
  const safeCall = callId.replace(/[^\dA-Za-z]/g, "").slice(-10);
  const rand = crypto.randomBytes(3).toString("hex");
  return `${phone}_${safeCall || Date.now()}_${rand}`;
}

// נתיבי ההקלטה האפשריים. קודם הנתיב שימות המשיח שולחת בשיחה (path), ואחריו תיקיות ברירת מחדל
function recordingPaths(params) {
  const paths = [];

  const sent = String(params.path || params.Path || params.ApiPath || "");
  if (/^ivr2:\/\d{1,3}\/[\w.\-]+$/.test(sent)) paths.push(sent);

  const folders = ["1", "2", "3", params.SHL, params.SHM]
    .map((f) => String(f || ""))
    .filter((f) => /^\d{1,3}$/.test(f));
  for (const folder of new Set(folders)) paths.push(`ivr2:/${folder}/last.wav`);

  return [...new Set(paths)];
}

function isBlockedContent(norm) {
  return config.blockedKeywords.some((k) => containsAnyWord(norm, [k]));
}

// פקודות שמשנות מצב השיחה. מחזיר טקסט לתשובה, או null אם אין פקודה
function handleSessionCommand(norm, transcript, session, isAdmin) {
  if (session.awaitingAdminPassword) {
    session.awaitingAdminPassword = false;
    const entered = digitsFromSpoken(transcript);
    if (isAdmin && ADMIN_PASSWORD && safeEqual(entered, ADMIN_PASSWORD)) {
      session.isAdminAuthenticated = true;
      return "סיסמה נכונה ברוך הבא למצב מנהל";
    }
    return "סיסמה שגויה חזרת למצב רגיל";
  }

  if (session.isAdminAuthenticated && containsAnyTrigger(norm, config.adminLogoutTriggers)) {
    session.isAdminAuthenticated = false;
    return "יצאת ממצב מנהל בהצלחה במה עוד אוכל לעזור";
  }

  if (isAdmin && !session.isAdminAuthenticated && containsAnyTrigger(norm, config.adminLoginTriggers)) {
    session.awaitingAdminPassword = true;
    return "נא הקלד את סיסמת הניהול";
  }

  if (containsAnyTrigger(norm, config.switchToEnglishTriggers)) {
    session.language = "en";
    return "Switched to English. How can I help you?";
  }

  if (containsAnyTrigger(norm, config.switchToHebrewTriggers)) {
    session.language = "he";
    return "עברנו חזרה לעברית במה אוכל לעזור";
  }

  if (containsAnyTrigger(norm, config.resetTriggers)) {
    session.history = [];
    return session.language === "en"
      ? "Conversation reset. How can I help you?"
      : "השיחה אופסה בהצלחה שמי רוני במה אוכל לעזור";
  }

  return null;
}

// הקשר לפי סוג השאלה: היזכרות, סיכום, או השיחה האחרונה של היום
async function buildContext(transcript, norm, phone) {
  if (isTopicRecallQuestion(transcript)) {
    const keywords = extractTopicKeywords(transcript);
    console.log(`🔎 [Recall] מילות נושא: [${keywords.join(", ")}]`);
    const matchedRows = await db.searchConversationsByTopic(phone, keywords, 14, 5);
    return { isTopicRecall: true, matchedRows };
  }

  if (containsAnyTrigger(norm, config.summaryTriggers)) {
    const rows = await db.getRecentConversations(phone, 7, 25);
    return rows.length ? { isFullSummary: true, rows } : null;
  }

  const last = await db.getLatestConversationToday(phone);
  return last ? { isLast: true, question: last.question, answer: last.answer } : null;
}

async function playSong(res, token, target, fileBaseName) {
  try {
    const wav = await fetchSongWav(target);
    await yemot.uploadWav(token, AUDIO_FOLDER, `${fileBaseName}.wav`, wav);
    return yemot.sendFile(res, AUDIO_FOLDER, fileBaseName);
  } catch (err) {
    console.error("❌ [Song]", err.message);
    return yemot.sendText(res, "אני לא הצלחתי להוריד את השיר מצטער");
  }
}

// ---------- הנתיב הראשי ----------
async function handleCall(req, res) {
  const started = Date.now();
  console.log("▶️ [Handler] התחלה");

  if (!isAuthorized(req)) {
    console.warn(`🚫 [Auth] קריאה לא מאושרת מ-${req.ip}`);
    return res.status(403).type("text/plain").send("forbidden");
  }

  try {
    const params = { ...req.query, ...req.body };
    const token = process.env.YM_API_TOKEN || params.token;
    if (!token) {
      console.error("❌ [Config] חסר YM_API_TOKEN");
      return yemot.sendText(res, "שגיאת הגדרה במערכת");
    }

    const phone = String(params.ApiPhone || params.phone || "").replace(/\D/g, "");
    if (!phone) return yemot.sendText(res, "לא זוהה מספר טלפון");

    const callId = String(params.ApiCallId || params.ApiYFCallId || "");
    const isAdmin = Boolean(ADMIN_PHONE) && phone === ADMIN_PHONE;
    const fileBaseName = buildCallerAudioId(phone, callId);

    console.log(`📞 [Incoming] phone=${phone} callId=${callId || "none"}`);
    console.log("✅ [Step] אימות, טוקן וטלפון עברו");

    if (callId && markCallSeen(callId)) return yemot.sendGoToRoot(res);

    if (!isAdmin && !allowRequest(phone)) {
      return yemot.sendText(res, "חרגת ממספר הפניות המותר");
    }

    if (!isAdmin && (await db.isUserBanned(phone))) {
      return yemot.sendText(res, config.bannedUserResponse);
    }

    const session = getSession(phone);
    if (!session.profileLoaded) {
      const profile = await db.getProfile(phone);
      session.userName = profile.userName;
      session.userCity = profile.userCity;
      session.profileLoaded = true;
    }

    const audio = await yemot.downloadRecording(token, recordingPaths(params));
    if (!audio) return yemot.sendText(res, "לא נמצאה הקלטה תקינה אנא הקלט שוב");

    const transcript = (
      await transcribe(audio, session.language, process.env.DEEPGRAM_API_KEY).catch((err) => {
        console.error("❌ [STT]", err.response?.data || err.message);
        return "";
      })
    ).trim();
    console.log(`🎧 [STT] ${transcript.length} תווים`);

    if (!transcript) {
      return yemot.sendText(res, session.language === "en" ? "Please speak clearly" : "אנא דבר יותר לאט וברור");
    }

    const norm = normalizeText(transcript);

    const commandReply = handleSessionCommand(norm, transcript, session, isAdmin);
    if (commandReply) return yemot.sendText(res, commandReply);

    const newName = extractAfterTrigger(norm, config.nameTriggers, 1);
    if (newName) session.userName = newName;
    const newCity = extractAfterTrigger(norm, config.cityTriggers, 2);
    if (newCity) session.userCity = newCity;

    if (!isAdmin && isBlockedContent(norm)) {
      session.blockedAttempts += 1;
      if (session.blockedAttempts >= 3) {
        await db.banUser(phone);
        return yemot.sendText(res, config.bannedUserResponse);
      }
      return yemot.sendText(res, config.getWarningMessage(session.blockedAttempts));
    }

    let context = null;
    try {
      context = await buildContext(transcript, norm, phone);
    } catch (err) {
      console.warn("⚠️ [Context]", err.message);
    }

    const systemInstruction = prompts.getSystemInstruction({
      language: session.language,
      persona: session.persona,
      deep: containsAnyTrigger(norm, config.deepDetailsTriggers),
      context,
      userName: session.userName,
      userCity: session.userCity
    });

    const ai = await answerWithFallback({
      keys: AI_KEYS,
      requestedModel: params.MODEL || params.model,
      systemInstruction,
      history: session.history,
      userText: transcript,
      useSearch: containsAnyWord(norm, config.searchKeywords),
      budgetMs: AI_BUDGET_MS
    });

    const answerText = ai?.text ||
      (session.language === "en"
        ? "Sorry I cannot answer right now please try again later"
        : "אני לא יכול לענות כרגע, אנא נסה שוב מאוחר יותר");

    console.log(`💬 [Answer] model=${ai?.model || "none"} | ${answerText.length} תווים | ${Date.now() - started}ms`);

    db.logConversation({
      phone,
      question: transcript,
      answer: answerText,
      model: ai?.model || "none",
      userName: session.userName,
      userCity: session.userCity
    });

    const isSong = answerText.includes("PLAY_SONG:");
    session.history.push(
      { role: "user", content: transcript },
      { role: "assistant", content: isSong ? "[השמעת שיר]" : answerText }
    );
    session.history = session.history.slice(-HISTORY_MESSAGES);

    if (isSong) {
      const target = answerText.split("PLAY_SONG:")[1].trim();
      return playSong(res, token, target, fileBaseName);
    }

    try {
      const wav = await synthesizeWav(answerText);
      await yemot.uploadWav(token, AUDIO_FOLDER, `${fileBaseName}.wav`, wav);
      console.log(`🏁 [Done] ${Date.now() - started}ms`);
      return yemot.sendFile(res, AUDIO_FOLDER, fileBaseName);
    } catch (err) {
      console.warn("⚠️ [TTS Fallback]", err.message);
      return yemot.sendText(res, answerText);
    }
  } catch (err) {
    console.error(`❌ [Fatal] (${Date.now() - started}ms):`, err);
    if (!res.headersSent) return yemot.sendText(res, "אני מתנצל חלה שגיאה במערכת אנא נסה שנית");
  }
}

// ---------- נתיבים ----------
app.get("/health", (_req, res) => res.json({ ok: true, uptime: Math.round(process.uptime()) }));
app.all("/", handleCall);
app.all("/process-audio", handleCall);

const PORT = process.env.PORT || 10000;

const missing = ["WEBHOOK_SECRET", "YM_API_TOKEN", "DEEPGRAM_API_KEY"].filter((n) => !process.env[n]);
if (missing.length) console.error(`❌ [Config] חסרים משתני סביבה: ${missing.join(", ")}`);
if (!AI_KEYS.gemini.length && !AI_KEYS.openai.length && !AI_KEYS.openrouter.length) {
  console.error("❌ [Config] לא הוגדר אף מפתח AI");
}

app.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
});
