"use strict";

const axios = require("axios");
const FormData = require("form-data");
const { sanitizeForYemot } = require("./text");

const CALL2ALL_API = "https://www.call2all.co.il/ym/api";

// תגובת טקסט (TTS של ימות המשיח)
function sendText(res, text, returnFolder = "1") {
  res.set("Content-Type", "text/plain; charset=utf-8");
  return res.send(`id_list_message=t-${sanitizeForYemot(text)}&go_to_folder=/${returnFolder}`);
}

// תגובת קובץ שהועלה קודם לתיקיית השמע
function sendFile(res, folder, fileBaseName, returnFolder = "1") {
  res.set("Content-Type", "text/plain; charset=utf-8");
  return res.send(`id_list_message=l-/${folder}.f-${fileBaseName}&go_to_folder=/${returnFolder}`);
}

// חזרה לתפריט הראשי בלי להשמיע דבר (למשל בקריאה כפולה)
function sendGoToRoot(res, returnFolder = "1") {
  res.set("Content-Type", "text/plain; charset=utf-8");
  return res.send(`go_to_folder=/${returnFolder}`);
}

// מנסה להוריד את ההקלטה האחרונה מכל תיקייה ברשימה
async function downloadRecording(token, folders) {
  for (const folder of folders) {
    const filePath = `ivr2:/${folder}/last.wav`;
    try {
      const response = await axios.get(`${CALL2ALL_API}/DownloadFile`, {
        params: { token, path: filePath },
        responseType: "arraybuffer",
        timeout: 6000
      });
      if (response.data && response.data.byteLength > 0) {
        return Buffer.from(response.data);
      }
    } catch (err) {
      console.log(`▫️ [DownloadFile] ${filePath}: ${err.response?.status || err.message}`);
    }
  }
  return null;
}

// העלאת WAV לתיקיית השמע של ימות המשיח
async function uploadWav(token, folder, fileName, wavBuffer) {
  const form = new FormData();
  form.append("file", wavBuffer, { filename: fileName, contentType: "audio/wav" });

  const response = await axios.post(`${CALL2ALL_API}/UploadFile`, form, {
    params: { token, path: `ivr2:/${folder}/${fileName}` },
    headers: form.getHeaders(),
    timeout: 20000,
    maxBodyLength: Infinity,
    maxContentLength: Infinity
  });

  const data = response.data || {};
  if (data.messageCode && String(data.messageCode) !== "0") {
    throw new Error(`Yemot upload error ${data.messageCode}: ${data.message || "unknown"}`);
  }
  if (!data.path && !data.size) {
    throw new Error("Yemot did not confirm the upload");
  }
  return true;
}

module.exports = { sendText, sendFile, sendGoToRoot, downloadRecording, uploadWav };
