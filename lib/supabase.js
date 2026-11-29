"use strict";

const axios = require("axios");
const { normalizeText } = require("./text");

// SUPABASE_URL יכול להינתן עם או בלי /rest/v1
const RAW_URL = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const BASE_URL = RAW_URL && !RAW_URL.endsWith("/rest/v1") ? `${RAW_URL}/rest/v1` : RAW_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || "";
const enabled = Boolean(BASE_URL && KEY);

if (!enabled) {
  console.warn("⚠️ [Supabase] חסרים SUPABASE_URL או SUPABASE_SERVICE_ROLE_KEY. זיכרון וחסימות מושבתים");
}

const http = axios.create({
  baseURL: BASE_URL,
  headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
  timeout: 5000
});

function daysAgoIso(days) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

// תחילת "היום" לפי שעון ישראל, לא לפי שעון השרת (UTC)
function israelMidnightIso(now = new Date()) {
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(now);

  const offset = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", timeZoneName: "longOffset" })
    .formatToParts(now)
    .find((p) => p.type === "timeZoneName")?.value?.replace("GMT", "") || "+02:00";

  return new Date(`${day}T00:00:00${offset}`).toISOString();
}

async function logConversation({ phone, question, answer, model, userName, userCity }) {
  if (!enabled) return;
  try {
    await http.post(
      "/conversation_logs",
      {
        phone: phone || "unknown",
        question: question || "",
        answer: answer || "",
        model: model || "unknown",
        user_name: userName ?? null,
        user_city: userCity ?? null
      },
      { headers: { Prefer: "return=minimal" } }
    );
  } catch (err) {
    console.error("❌ [Supabase log]", err.response?.data || err.message);
  }
}

async function isUserBanned(phone) {
  if (!enabled || !phone) return false;
  try {
    const response = await http.get("/banned_users", {
      params: { phone: `eq.${phone}`, select: "phone", limit: 1 }
    });
    return Array.isArray(response.data) && response.data.length > 0;
  } catch (err) {
    console.error("❌ [Supabase ban check]", err.response?.data || err.message);
    return false;
  }
}

async function banUser(phone, reason = "חריגה מכללי השימוש") {
  if (!enabled || !phone) return false;
  try {
    await http.post(
      "/banned_users",
      { phone, reason },
      { headers: { Prefer: "resolution=merge-duplicates" }, params: { on_conflict: "phone" } }
    );
    return true;
  } catch (err) {
    console.error("❌ [Supabase ban]", err.response?.data || err.message);
    return false;
  }
}

async function getLatestConversationToday(phone) {
  if (!enabled || !phone) return null;
  try {
    const response = await http.get("/conversation_logs", {
      params: {
        phone: `eq.${phone}`,
        created_at: `gte.${israelMidnightIso()}`,
        order: "id.desc",
        limit: 1,
        select: "question,answer,created_at"
      }
    });
    return response.data?.[0] || null;
  } catch (err) {
    console.error("❌ [Supabase today]", err.response?.data || err.message);
    return null;
  }
}

// שיחות אחרונות בסדר כרונולוגי (הישן לחדש)
async function getRecentConversations(phone, days = 14, limit = 40) {
  if (!enabled || !phone) return [];
  try {
    const response = await http.get("/conversation_logs", {
      params: {
        phone: `eq.${phone}`,
        created_at: `gte.${daysAgoIso(days)}`,
        order: "id.desc",
        limit,
        select: "id,question,answer,created_at"
      },
      timeout: 6000
    });
    return Array.isArray(response.data) ? response.data.reverse() : [];
  } catch (err) {
    console.error("❌ [Supabase recent]", err.response?.data || err.message);
    return [];
  }
}

async function searchConversationsByTopic(phone, keywords = [], days = 14, limit = 5) {
  const rows = await getRecentConversations(phone, days, 60);
  if (!rows.length) return [];

  const cleaned = (keywords || []).map((k) => normalizeText(k)).filter((k) => k.length >= 2);
  if (!cleaned.length) return rows.slice(-limit);

  return rows
    .map((row) => {
      const pool = normalizeText(`${row.question || ""} ${row.answer || ""}`);
      const score = cleaned.filter((kw) => pool.includes(kw)).length;
      return { row, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => (b.score - a.score) || ((b.row.id || 0) - (a.row.id || 0)))
    .slice(0, limit)
    .map((item) => item.row);
}

// שם ועיר אחרונים שנשמרו בשלושים הימים האחרונים
async function latestValue(phone, column) {
  const response = await http.get("/conversation_logs", {
    params: {
      phone: `eq.${phone}`,
      [column]: "not.is.null",
      created_at: `gte.${daysAgoIso(30)}`,
      order: "id.desc",
      limit: 1,
      select: column
    }
  });
  return response.data?.[0]?.[column] ?? null;
}

async function getProfile(phone) {
  if (!enabled || !phone) return { userName: null, userCity: null };
  try {
    const [userName, userCity] = await Promise.all([
      latestValue(phone, "user_name"),
      latestValue(phone, "user_city")
    ]);
    return { userName, userCity };
  } catch (err) {
    console.error("❌ [Supabase profile]", err.response?.data || err.message);
    return { userName: null, userCity: null };
  }
}

module.exports = {
  logConversation,
  isUserBanned,
  banUser,
  getLatestConversationToday,
  getRecentConversations,
  searchConversationsByTopic,
  getProfile
};
