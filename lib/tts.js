"use strict";

const os = require("os");
const fs = require("fs/promises");
const path = require("path");
const axios = require("axios");
const { toYemotWav, concatWavs } = require("./audio");

// Google translate_tts מקבל טקסט קצר בלבד לכל בקשה, לכן הטקסט מחולק לחלקים
const MAX_CHUNK_CHARS = 180;

function chunkText(text, maxChars = MAX_CHUNK_CHARS) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const chunks = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length > maxChars && current) {
      chunks.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

async function fetchGoogleMp3(chunk) {
  const response = await axios.get("https://translate.google.com/translate_tts", {
    params: { ie: "UTF-8", q: chunk, tl: "he", client: "tw-ob" },
    responseType: "arraybuffer",
    headers: { "User-Agent": "Mozilla/5.0" },
    timeout: 8000
  });
  const buffer = Buffer.from(response.data);
  if (buffer.length === 0) throw new Error("Google TTS returned empty audio");
  return buffer;
}

// מחזיר Buffer של WAV טלפוני מוכן להעלאה לימות המשיח
async function synthesizeWav(text) {
  const chunks = chunkText(text);
  if (chunks.length === 0) throw new Error("Empty text for TTS");

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tts-"));
  try {
    const wavFiles = await Promise.all(
      chunks.map(async (chunk, i) => {
        const mp3 = path.join(dir, `${i}.mp3`);
        const wav = path.join(dir, `${i}.wav`);
        await fs.writeFile(mp3, await fetchGoogleMp3(chunk));
        await toYemotWav(mp3, wav);
        return wav;
      })
    );

    const out = path.join(dir, "out.wav");
    await concatWavs(wavFiles, out, dir);
    const wav = await fs.readFile(out);
    if (wav.length < 44) throw new Error(`WAV output too small (${wav.length} bytes)`);
    return wav;
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { synthesizeWav, chunkText };
