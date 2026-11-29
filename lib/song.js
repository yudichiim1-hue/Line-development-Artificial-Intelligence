"use strict";

const os = require("os");
const fs = require("fs/promises");
const path = require("path");
const axios = require("axios");
const { toYemotWav } = require("./audio");

const YOUTUBE_URL_RE = /^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i;

// מקבלים רק קישורי יוטיוב. כל השאר נחשב לחיפוש, כדי שהשרת לא יוריד כתובות שרירותיות
function resolveVideoUrl(target) {
  if (YOUTUBE_URL_RE.test(target)) {
    const match = target.match(/(?:v=|\/)([0-9A-Za-z_-]{11})/);
    return match ? `https://www.youtube.com/watch?v=${match[1]}` : null;
  }
  return null;
}

async function fetchSongWav(target) {
  const videoUrl = resolveVideoUrl(target);
  if (!videoUrl) throw new Error("Song target is not a valid YouTube video URL");

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "song-"));
  try {
    const meta = await axios.post(
      "https://api.cobalt.tools/",
      { url: videoUrl, audioFormat: "mp3", isAudioOnly: true },
      {
        headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "Mozilla/5.0" },
        timeout: 30000
      }
    );

    const directUrl = meta.data?.url || meta.data?.stream;
    if (!directUrl) throw new Error("Song service returned no download URL");

    const audio = await axios.get(directUrl, {
      responseType: "arraybuffer",
      timeout: 45000,
      maxContentLength: 30 * 1024 * 1024
    });

    const mp3 = path.join(dir, "song.mp3");
    const wav = path.join(dir, "song.wav");
    await fs.writeFile(mp3, Buffer.from(audio.data));
    await toYemotWav(mp3, wav);

    const out = await fs.readFile(wav);
    if (out.length < 44) throw new Error("Converted song is empty");
    return out;
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { fetchSongWav };
