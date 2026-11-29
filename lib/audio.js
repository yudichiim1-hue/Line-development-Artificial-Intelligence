"use strict";

const fs = require("fs/promises");
const path = require("path");
const ffmpeg = require("fluent-ffmpeg");

// סדר עדיפויות: FFMPEG_PATH מפורש -> חבילת @ffmpeg-installer -> ffmpeg מה-PATH של המערכת
function resolveFfmpegPath() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  try {
    return require("@ffmpeg-installer/ffmpeg").path;
  } catch (_) {
    return null;
  }
}

const ffmpegPath = resolveFfmpegPath();
if (ffmpegPath) ffmpeg.setFfmpegPath(ffmpegPath);
console.log(`🎚️ [FFmpeg] נתיב: ${ffmpegPath || "ffmpeg מה-PATH של המערכת"}`);

// המרה לפורמט טלפוני: WAV, מונו, 8kHz, PCM 16-bit
function toYemotWav(input, output) {
  return new Promise((resolve, reject) => {
    ffmpeg(input)
      .noVideo()
      .audioCodec("pcm_s16le")
      .audioChannels(1)
      .audioFrequency(8000)
      .format("wav")
      .on("end", () => resolve())
      .on("error", (err) => reject(err))
      .save(output);
  });
}

// איחוד קבצי WAV באותו פורמט לקובץ אחד
async function concatWavs(files, output, workDir) {
  if (files.length === 1) {
    await fs.copyFile(files[0], output);
    return;
  }
  const listPath = path.join(workDir, "concat.txt");
  const body = files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n");
  await fs.writeFile(listPath, body);

  return new Promise((resolve, reject) => {
    ffmpeg()
      .input(listPath)
      .inputOptions(["-f", "concat", "-safe", "0"])
      .outputOptions(["-c", "copy"])
      .format("wav")
      .on("end", () => resolve())
      .on("error", (err) => reject(err))
      .save(output);
  });
}

module.exports = { toYemotWav, concatWavs };
