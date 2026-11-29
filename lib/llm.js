"use strict";

const axios = require("axios");

const GEMINI_MODELS = ["gemini-2.5-flash-lite", "gemini-2.5-flash"];
const OPENAI_MODEL = "gpt-4o-mini";
const OPENROUTER_MODEL = "openrouter/auto";

const MIN_ATTEMPT_MS = 2000;
const MAX_ATTEMPT_MS = 10000;

// זמן קצוב לכל ניסיון לפי התקציב שנותר, כדי שהשיחה לא תחרוג מזמן ההמתנה של ימות המשיח
function attemptTimeout(deadline) {
  const left = deadline - Date.now();
  if (left < MIN_ATTEMPT_MS) return 0;
  return Math.min(MAX_ATTEMPT_MS, left);
}

// המודל שביקש הלקוח נכנס לרשימה רק אם הוא מותר
function geminiModelOrder(requested) {
  if (requested && GEMINI_MODELS.includes(requested)) {
    return [requested, ...GEMINI_MODELS.filter((m) => m !== requested)];
  }
  return GEMINI_MODELS;
}

async function tryGemini({ keys, requestedModel, systemInstruction, history, userText, useSearch, deadline }) {
  const contents = [
    ...history.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }]
    })),
    { role: "user", parts: [{ text: userText }] }
  ];

  const payload = { systemInstruction: { parts: [{ text: systemInstruction }] }, contents };
  if (useSearch) payload.tools = [{ googleSearch: {} }];

  for (const key of keys) {
    for (const model of geminiModelOrder(requestedModel)) {
      const timeout = attemptTimeout(deadline);
      if (!timeout) return null;

      try {
        const response = await axios.post(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          payload,
          { headers: { "Content-Type": "application/json", "x-goog-api-key": key }, timeout }
        );
        const parts = response.data?.candidates?.[0]?.content?.parts || [];
        const text = parts.map((p) => p.text || "").join("").trim();
        if (text) return { text, model: `gemini (${model})` };
      } catch (err) {
        console.warn(`⚠️ [Gemini] ${model} נכשל:`, err.response?.data?.error?.message || err.message);
      }
    }
  }
  return null;
}

async function tryChatCompletions({ url, key, model, label, systemInstruction, history, userText, deadline }) {
  const timeout = attemptTimeout(deadline);
  if (!timeout) return null;

  try {
    const response = await axios.post(
      url,
      {
        model,
        messages: [
          { role: "system", content: systemInstruction },
          ...history,
          { role: "user", content: userText }
        ]
      },
      { headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, timeout }
    );
    const text = (response.data?.choices?.[0]?.message?.content || "").trim();
    if (text) return { text, model: label };
  } catch (err) {
    console.warn(`⚠️ [${label}] נכשל:`, err.response?.data?.error?.message || err.message);
  }
  return null;
}

// מנסה את הספקים לפי הסדר, עד שאחד מחזיר תשובה או שהתקציב נגמר
async function answerWithFallback({
  keys,
  requestedModel,
  systemInstruction,
  history,
  userText,
  useSearch,
  budgetMs = 25000
}) {
  const deadline = Date.now() + budgetMs;
  const common = { systemInstruction, history, userText, deadline };

  if (keys.gemini?.length) {
    const result = await tryGemini({ ...common, keys: keys.gemini, requestedModel, useSearch });
    if (result) return result;
  }

  for (const key of keys.openai || []) {
    const result = await tryChatCompletions({
      ...common,
      url: "https://api.openai.com/v1/chat/completions",
      key,
      model: OPENAI_MODEL,
      label: "openai (gpt-4o-mini)"
    });
    if (result) return result;
  }

  for (const key of keys.openrouter || []) {
    const result = await tryChatCompletions({
      ...common,
      url: "https://openrouter.ai/api/v1/chat/completions",
      key,
      model: OPENROUTER_MODEL,
      label: "openrouter (auto)"
    });
    if (result) return result;
  }

  return null;
}

module.exports = { answerWithFallback };
