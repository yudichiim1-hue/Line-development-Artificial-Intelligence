"use strict";

const axios = require("axios");

async function transcribe(audioBuffer, language, apiKey) {
  if (!apiKey) {
    console.warn("⚠️ [Deepgram] חסר DEEPGRAM_API_KEY");
    return "";
  }

  const lang = language === "en" ? "en" : "he";
  const response = await axios.post("https://api.deepgram.com/v1/listen", audioBuffer, {
    params: { language: lang, model: "nova-3", smart_format: true },
    headers: { Authorization: `Token ${apiKey}`, "Content-Type": "audio/wav" },
    timeout: 10000
  });

  return (response.data?.results?.channels?.[0]?.alternatives?.[0]?.transcript || "").trim();
}

module.exports = { transcribe };
