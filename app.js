/* NKPI Browser Pentacam Extractor
 * Static client-side application.
 * The selected ZIP data are read in browser memory and are never submitted by this code.
 */

"use strict";

const APP_VERSION = "1.1";
const REFERENCE_WIDTH = 1200;
const REFERENCE_HEIGHT = 902;

const TOPOMETRIC_CROPS = {
  A: [455, 525, 525, 565],
  B: [455, 565, 525, 603],
  C: [455, 600, 530, 640],
  Kmax: [138, 755, 225, 795],
  eye: [680, 130, 775, 195],
};

const BAD_CROPS = {
  ARTmax: [772, 381, 824, 407],
  BAD_D: [1095, 864, 1146, 895],
};

const PLAUSIBLE_RANGES = {
  A: [3.0, 12.0],
  B: [2.0, 10.0],
  C: [250.0, 700.0],
  Kmax: [30.0, 100.0],
  BAD_D: [-5.0, 20.0],
  ARTmax: [50.0, 600.0],
};

const VARIABLE_META = {
  A: { label: "A / ARC (3-mm)", unit: "mm", step: "0.01", decimals: 2 },
  B: { label: "B / PRC (3-mm)", unit: "mm", step: "0.01", decimals: 2 },
  C: { label: "C / thinnest pachymetry", unit: "µm", step: "1", decimals: 0 },
  Kmax: { label: "Kmax", unit: "D", step: "0.1", decimals: 1 },
  BAD_D: { label: "BAD-D", unit: "", step: "0.01", decimals: 2 },
  ARTmax: { label: "ARTmax", unit: "µm", step: "1", decimals: 0 },
};

const state = {
  mode: "baseline",
  worker: null,
  workerReady: false,
  earlierStudies: [],
  laterStudies: [],
  baselineStudies: [],
  selected: {},
  values: {},
  payload: null,
  ocrJobsDone: 0,
  ocrJobsEstimated: 1,
};

const el = (id) => document.getElementById(id);

function randomCaseId() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return "NKPI-" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

function setMode(mode) {
  state.mode = mode;
  el("baselineUploads").classList.toggle("hidden", mode !== "baseline");
  el("longitudinalUploads").classList.toggle("hidden", mode !== "longitudinal");
  resetResultsOnly();
}

function setProgress(percent, label, detail = "") {
  el("progressArea").classList.remove("hidden");
  const safe = Math.max(0, Math.min(100, Number(percent) || 0));
  el("progressBar").style.width = `${safe}%`;
  el("progressPercent").textContent = `${Math.round(safe)}%`;
  el("progressLabel").textContent = label;
  el("progressDetail").textContent = detail;
}

function hideProgress() {
  el("progressArea").classList.add("hidden");
}

function showError(message) {
  el("errorBox").textContent = message;
  el("errorBox").classList.remove("hidden");
}

function clearError() {
  el("errorBox").classList.add("hidden");
  el("errorBox").textContent = "";
}

function resetResultsOnly() {
  state.payload = null;
  state.values = {};
  state.selected = {};
  el("detectedSection").classList.add("hidden");
  el("reviewSection").classList.add("hidden");
  el("exportSection").classList.add("hidden");
  el("confirmValues").checked = false;
  el("jsonOutput").value = "";
  clearError();
}

async function ensureWorker() {
  if (state.workerReady && state.worker) return state.worker;

  setProgress(3, "Initializing browser OCR…", "Downloading the OCR engine and English model. First use may take longer.");

  state.worker = await Tesseract.createWorker("eng", Tesseract.OEM.LSTM_ONLY, {
    workerPath: "https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/worker.min.js",
    corePath: "https://cdn.jsdelivr.net/npm/tesseract.js-core@7.0.0",
    langPath: "https://tessdata.projectnaptha.com/4.0.0_fast",
    logger: (message) => {
      if (typeof message.progress === "number") {
        const enginePercent = Math.round(message.progress * 18);
        setProgress(
          Math.max(3, enginePercent),
          "Initializing browser OCR…",
          String(message.status || "")
        );
      }
    },
    errorHandler: (error) => console.error("Tesseract worker error:", error),
  });

  state.workerReady = true;
  setProgress(20, "OCR ready", "Opening the selected ZIP file(s).");
  return state.worker;
}

function fileLabel(input) {
  const file = input.files?.[0];
  const zone = input.closest(".upload-zone");
  if (!zone) return;
  const finalSpan = zone.querySelector("span:last-child");
  if (file && finalSpan) finalSpan.textContent = file.name;
}

function basename(path) {
  return String(path).split(/[\\/]/).pop();
}

function reportFilenameParts(filename) {
  const name = basename(filename);
  const match = name.match(/^(.+?)\.PdfReport\.0000(-\d{4})?\.jpe?g$/i);
  if (!match) return null;
  return {
    prefix: match[1],
    suffix: match[2] || "-0001",
  };
}


function isSupportedReportImage(filename) {
  return /\.(jpe?g|png)$/i.test(basename(filename));
}

function sequenceNumber(filename) {
  const name = basename(filename);
  const match = name.match(/(\d+)(?=\.[^.]+$)/);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

function naturalImageSort(a, b) {
  const aNumber = sequenceNumber(a);
  const bNumber = sequenceNumber(b);
  if (aNumber !== bNumber) return aNumber - bNumber;
  return basename(a).localeCompare(basename(b), undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

function dateFromArchiveName(filename) {
  const name = basename(filename);

  // Examples:
  // test - 2020-07-10 000000.zip
  // Patient - 2026-08-11 112738.zip
  let match = name.match(
    /(\d{4})[-_](\d{2})[-_](\d{2})(?:[ T_-]?(\d{2})(\d{2})(\d{2}))?/
  );

  if (!match) {
    // Fallback for compact dates such as 20260728162957.
    match = name.match(
      /(\d{4})(\d{2})(\d{2})(?:[ T_-]?(\d{2})(\d{2})(\d{2}))?/
    );
  }

  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const hour = Number(match[4] || 0);
  const minute = Number(match[5] || 0);
  const second = Number(match[6] || 0);
  const date = new Date(year, month, day, hour, minute, second);

  return Number.isNaN(date.getTime()) ? null : date;
}

function classifyReportTitle(title) {
  const normalized = String(title || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (
    normalized.includes("TOPOMETRIC") ||
    normalized.includes("KC STAGING") ||
    normalized.includes("KERATOCONUS STAGING")
  ) {
    return "topometric";
  }

  if (
    normalized.includes("ENHANCED ECTASIA") ||
    (
      normalized.includes("BELIN") &&
      (
        normalized.includes("AMBROSIO") ||
        normalized.includes("AMBR")
      )
    )
  ) {
    return "bad";
  }

  return null;
}

function timestampFromPrefix(prefix) {
  const match = String(prefix).match(/(\d{14})$/);
  if (!match) return null;
  const value = match[1];
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6)) - 1;
  const day = Number(value.slice(6, 8));
  const hour = Number(value.slice(8, 10));
  const minute = Number(value.slice(10, 12));
  const second = Number(value.slice(12, 14));
  const date = new Date(year, month, day, hour, minute, second);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatTimestamp(date) {
  if (!date) return "Unknown date/time";
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

async function blobToBitmap(blob) {
  if ("createImageBitmap" in window) {
    return await createImageBitmap(blob);
  }
  return await new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = (event) => {
      URL.revokeObjectURL(url);
      reject(event);
    };
    image.src = url;
  });
}

function cropCoordinates(bitmap, box, insetFraction = 0) {
  const [x1, y1, x2, y2] = box;
  let sx = (x1 * bitmap.width) / REFERENCE_WIDTH;
  let sy = (y1 * bitmap.height) / REFERENCE_HEIGHT;
  let sw = ((x2 - x1) * bitmap.width) / REFERENCE_WIDTH;
  let sh = ((y2 - y1) * bitmap.height) / REFERENCE_HEIGHT;

  if (insetFraction > 0) {
    const dx = sw * insetFraction;
    const dy = sh * insetFraction;
    sx += dx;
    sy += dy;
    sw -= 2 * dx;
    sh -= 2 * dy;
  }

  return { sx, sy, sw, sh };
}

function makeCropCanvas(bitmap, box, scale = 8, insetFraction = 0) {
  const { sx, sy, sw, sh } = cropCoordinates(bitmap, box, insetFraction);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(sw * scale));
  canvas.height = Math.max(1, Math.round(sh * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function transformChannel(source, channel = "gray", invert = false) {
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(source, 0, 0);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = image.data;

  let min = 255;
  let max = 0;
  const values = new Uint8Array(canvas.width * canvas.height);

  for (let i = 0, j = 0; i < data.length; i += 4, j += 1) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    let value;
    if (channel === "r") value = r;
    else if (channel === "g") value = g;
    else if (channel === "b") value = b;
    else if (channel === "s") value = Math.max(r, g, b) - Math.min(r, g, b);
    else if (channel === "v") value = Math.max(r, g, b);
    else value = Math.round(0.299 * r + 0.587 * g + 0.114 * b);

    values[j] = value;
    if (value < min) min = value;
    if (value > max) max = value;
  }

  const span = Math.max(1, max - min);
  for (let i = 0, j = 0; i < data.length; i += 4, j += 1) {
    let value = Math.round(((values[j] - min) * 255) / span);
    if (invert) value = 255 - value;
    data[i] = value;
    data[i + 1] = value;
    data[i + 2] = value;
    data[i + 3] = 255;
  }

  ctx.putImageData(image, 0, 0);
  return canvas;
}

function thresholdCanvas(source, threshold = 150, invert = false) {
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(source, 0, 0);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = image.data;

  for (let i = 0; i < data.length; i += 4) {
    const gray = Math.round((data[i] + data[i + 1] + data[i + 2]) / 3);
    let value = gray > threshold ? 255 : 0;
    if (invert) value = 255 - value;
    data[i] = value;
    data[i + 1] = value;
    data[i + 2] = value;
    data[i + 3] = 255;
  }

  ctx.putImageData(image, 0, 0);
  return canvas;
}

function regularVariants(bitmap, box) {
  const base = makeCropCanvas(bitmap, box, 8, 0);
  const gray = transformChannel(base, "gray", false);
  return [
    gray,
    thresholdCanvas(gray, 125, false),
    thresholdCanvas(gray, 150, false),
    thresholdCanvas(gray, 175, false),
    thresholdCanvas(gray, 150, true),
  ];
}

function coloredVariants(bitmap, box) {
  const base = makeCropCanvas(bitmap, box, 12, 0.08);
  const variants = [];

  for (const channel of ["gray", "r", "g", "b", "s", "v"]) {
    const normal = transformChannel(base, channel, false);
    variants.push(normal);
    variants.push(transformChannel(base, channel, true));
  }

  const gray = transformChannel(base, "gray", false);
  for (const threshold of [90, 120, 150, 180, 210]) {
    variants.push(thresholdCanvas(gray, threshold, false));
    variants.push(thresholdCanvas(gray, threshold, true));
  }

  return variants;
}

async function recognizeCanvas(canvas, whitelist, psm = 7) {
  const worker = await ensureWorker();
  await worker.setParameters({
    tessedit_char_whitelist: whitelist,
    tessedit_pageseg_mode: String(psm),
    preserve_interword_spaces: "0",
  });

  const result = await worker.recognize(canvas);
  state.ocrJobsDone += 1;
  const fraction = Math.min(1, state.ocrJobsDone / Math.max(1, state.ocrJobsEstimated));
  setProgress(
    20 + fraction * 75,
    "Extracting Pentacam values…",
    `OCR field ${state.ocrJobsDone} of approximately ${state.ocrJobsEstimated}`
  );

  return {
    text: String(result?.data?.text || "").trim(),
    confidence: Number(result?.data?.confidence || 0),
  };
}

function numericTokens(text) {
  const matches = String(text).match(/-?\d+(?:\.\d+)?/g) || [];
  return matches.map((token) => ({ token, value: Number(token) })).filter((item) => Number.isFinite(item.value));
}

function chooseNumericValue(candidates, variable) {
  const [low, high] = PLAUSIBLE_RANGES[variable];
  const weighted = new Map();

  for (const candidate of candidates) {
    for (const item of numericTokens(candidate.text)) {
      let value = item.value;
      const token = item.token;

      if (variable === "BAD_D" && !token.includes(".")) {
        const digits = token.replace("-", "");
        if (digits.length === 3 && Math.abs(value) >= 100) value /= 100;
        else if (digits.length === 2 && Math.abs(value) > 20) value /= 10;
      }

      if (value < low || value > high) continue;

      const rounded = Math.round(value * 1000) / 1000;
      let weight = 1 + Math.max(0, candidate.confidence) / 100;

      if (variable === "BAD_D" && token.includes(".")) weight += 2.5;
      if (variable === "ARTmax" && token.replace(/[.\-]/g, "").length === 3) weight += 1.5;

      weighted.set(rounded, (weighted.get(rounded) || 0) + weight);
    }
  }

  if (!weighted.size) return null;
  const entries = [...weighted.entries()].sort((a, b) => b[1] - a[1]);
  const [bestValue, bestWeight] = entries[0];

  if (["BAD_D", "ARTmax"].includes(variable) && bestWeight < 2.2) return null;
  return Number(bestValue);
}

async function ocrVariable(bitmap, variable) {
  const isColored = variable === "BAD_D" || variable === "ARTmax";
  const box = isColored ? BAD_CROPS[variable] : TOPOMETRIC_CROPS[variable];
  const variants = isColored ? coloredVariants(bitmap, box) : regularVariants(bitmap, box);
  const candidates = [];

  const firstPassCount = isColored ? Math.min(variants.length, 12) : variants.length;
  for (let i = 0; i < firstPassCount; i += 1) {
    candidates.push(await recognizeCanvas(variants[i], "0123456789.-", 7));
  }

  let chosen = chooseNumericValue(candidates, variable);
  if (chosen !== null) return { value: chosen, candidates };

  // Fallback pass using a second page-segmentation mode.
  for (let i = 0; i < variants.length; i += 1) {
    candidates.push(await recognizeCanvas(variants[i], "0123456789.-", 13));
  }

  chosen = chooseNumericValue(candidates, variable);
  return { value: chosen, candidates };
}

async function detectEye(bitmap) {
  const variants = regularVariants(bitmap, TOPOMETRIC_CROPS.eye).slice(0, 3);
  const texts = [];
  for (const variant of variants) {
    texts.push(await recognizeCanvas(variant, "ODSLR", 7));
  }
  const combined = texts.map((item) => item.text).join(" ").toUpperCase().replace(/\s/g, "");
  if (combined.includes("OD")) return "OD";
  if (combined.includes("OS")) return "OS";
  return null;
}

async function recognizeHeader(bitmap) {
  const headerBox = [0, 0, REFERENCE_WIDTH, Math.round(REFERENCE_HEIGHT * 0.22)];
  const canvas = makeCropCanvas(bitmap, headerBox, 2.5, 0);
  const gray = transformChannel(canvas, "gray", false);
  const result = await recognizeCanvas(gray, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz/- ", 6);
  return result.text.toUpperCase().replace(/\s+/g, " ");
}

async function identifyRequiredPages(zip, pages) {
  let topometric = pages["-0006"] || null;
  let bad = pages["-0011"] || null;
  if (topometric && bad) return { topometric, bad };

  for (const filename of Object.values(pages)) {
    const blob = await zip.file(filename).async("blob");
    const bitmap = await blobToBitmap(blob);
    const title = await recognizeHeader(bitmap);
    bitmap.close?.();

    if (!topometric && (title.includes("TOPOMETRIC") || title.includes("KC-STAGING") || title.includes("KC STAGING"))) {
      topometric = filename;
    }
    if (!bad && title.includes("BELIN") && (title.includes("AMBROSIO") || title.includes("AMBR"))) {
      bad = filename;
    }
    if (topometric && bad) break;
  }

  return { topometric, bad };
}


async function detectEyeFromBroadPage(bitmap) {
  // Patient-information panel on Belin/Ambrósio reports.
  const infoBox = [100, 105, 625, 365];
  const infoCanvas = makeCropCanvas(bitmap, infoBox, 3, 0);
  const infoResult = await recognizeCanvas(
    transformChannel(infoCanvas, "gray", false),
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz: ",
    6
  );
  const info = String(infoResult.text || "")
    .toUpperCase()
    .replace(/\s+/g, " ");

  if (/\bRIGHT\b/.test(info) || /\bOD\b/.test(info)) return "OD";
  if (/\bLEFT\b/.test(info) || /\bOS\b/.test(info)) return "OS";

  // Large map labels are a second fallback.
  const mapBox = [650, 90, 1125, 360];
  const mapCanvas = makeCropCanvas(bitmap, mapBox, 3, 0);
  const mapResult = await recognizeCanvas(
    transformChannel(mapCanvas, "gray", false),
    "ODSLR",
    11
  );
  const mapText = String(mapResult.text || "")
    .toUpperCase()
    .replace(/\s/g, "");

  if (mapText.includes("OD")) return "OD";
  if (mapText.includes("OS")) return "OS";
  return null;
}

async function detectEyeForReport(bitmap, pageType) {
  if (pageType === "topometric") {
    const eye = await detectEye(bitmap);
    if (eye) return eye;
  }
  return await detectEyeFromBroadPage(bitmap);
}

async function scanGenericReportPages(zip, imageFiles, visitLabel) {
  const records = [];
  const orderedFiles = [...imageFiles].sort(naturalImageSort);

  // One header OCR pass per image plus extraction work for relevant pages.
  state.ocrJobsEstimated += orderedFiles.length;

  for (const [index, filename] of orderedFiles.entries()) {
    setProgress(
      20 + (index / Math.max(1, orderedFiles.length)) * 14,
      `Scanning ${visitLabel} report image ${index + 1} of ${orderedFiles.length}…`,
      "Anonymized sequential filenames detected. Identifying report titles locally."
    );

    const blob = await zip.file(filename).async("blob");
    const bitmap = await blobToBitmap(blob);
    const title = await recognizeHeader(bitmap);
    const pageType = classifyReportTitle(title);

    if (pageType) {
      const eye = await detectEyeForReport(bitmap, pageType);
      records.push({
        filename,
        index,
        title,
        pageType,
        eye,
      });
    }

    bitmap.close?.();
  }

  return records;
}

function pairGenericRequiredPages(records) {
  const topometricPages = records
    .filter((record) => record.pageType === "topometric")
    .sort((a, b) => a.index - b.index);

  const badPages = records
    .filter((record) => record.pageType === "bad")
    .sort((a, b) => a.index - b.index);

  const usedBad = new Set();
  const pairs = [];

  for (const topometric of topometricPages) {
    const unused = badPages.filter(
      (record) => !usedBad.has(record.filename)
    );

    if (!unused.length) continue;

    let candidates = unused;
    if (topometric.eye) {
      const sameEye = unused.filter(
        (record) => !record.eye || record.eye === topometric.eye
      );
      if (sameEye.length) candidates = sameEye;
    }

    candidates.sort(
      (a, b) =>
        Math.abs(a.index - topometric.index) -
        Math.abs(b.index - topometric.index)
    );

    const bad = candidates[0];
    const eye = topometric.eye || bad.eye || null;
    usedBad.add(bad.filename);

    pairs.push({
      topometric,
      bad,
      eye,
      order: Math.min(topometric.index, bad.index),
    });
  }

  return pairs.sort((a, b) => a.order - b.order);
}

async function extractGenericStudy(
  zip,
  pair,
  visitLabel,
  archiveDate,
  pairIndex
) {
  const topometricBlob = await zip
    .file(pair.topometric.filename)
    .async("blob");
  const badBlob = await zip
    .file(pair.bad.filename)
    .async("blob");

  const topometricBitmap = await blobToBitmap(topometricBlob);
  const badBitmap = await blobToBitmap(badBlob);

  let eye = pair.eye;
  if (!eye) {
    eye =
      (await detectEyeForReport(topometricBitmap, "topometric")) ||
      (await detectEyeForReport(badBitmap, "bad"));
  }

  const values = {};
  for (const variable of ["A", "B", "C", "Kmax"]) {
    const result = await ocrVariable(topometricBitmap, variable);
    values[variable] = result.value;
  }
  for (const variable of ["BAD_D", "ARTmax"]) {
    const result = await ocrVariable(badBitmap, variable);
    values[variable] = result.value;
  }

  topometricBitmap.close?.();
  badBitmap.close?.();

  // Preserve archive visit order locally without exporting the exact date.
  const timestamp = archiveDate
    ? new Date(archiveDate.getTime() + pairIndex * 1000)
    : null;

  return {
    visitLabel,
    prefix: `anonymized-sequential-${pairIndex + 1}`,
    timestamp,
    status: "ok",
    eye,
    values,
    filenameMode: "anonymized_sequential",
  };
}

async function parseGenericArchive(
  zip,
  imageFiles,
  file,
  visitLabel
) {
  const records = await scanGenericReportPages(
    zip,
    imageFiles,
    visitLabel
  );

  const pairs = pairGenericRequiredPages(records);
  if (!pairs.length) {
    const typesFound = records.map((record) => record.pageType);
    const foundTopometric = typesFound.includes("topometric");
    const foundBad = typesFound.includes("bad");

    throw new Error(
      `${visitLabel}: ${imageFiles.length} JPG/PNG files were found, ` +
      `but the required report pages could not be paired. ` +
      `Topometric/KC-Staging detected: ${foundTopometric ? "yes" : "no"}; ` +
      `Belin/Ambrósio detected: ${foundBad ? "yes" : "no"}.`
    );
  }

  state.ocrJobsEstimated += pairs.length * 45;
  const archiveDate = dateFromArchiveName(file.name);
  const studies = [];

  for (const [index, pair] of pairs.entries()) {
    setProgress(
      35 + (index / Math.max(1, pairs.length)) * 10,
      `Extracting ${visitLabel} study ${index + 1} of ${pairs.length}…`,
      "Reading Topometric/KC-Staging and Belin/Ambrósio measurements."
    );

    studies.push(
      await extractGenericStudy(
        zip,
        pair,
        visitLabel,
        archiveDate,
        index
      )
    );
  }

  const valid = studies.filter(
    (study) =>
      study.status === "ok" &&
      ["OD", "OS"].includes(study.eye)
  );

  if (!valid.length) {
    throw new Error(
      `${visitLabel}: the required report pages were found, ` +
      `but OD/OS could not be detected. Review the report export format.`
    );
  }

  return valid;
}

async function parseArchive(file, visitLabel) {
  const zip = await JSZip.loadAsync(file);
  const grouped = {};
  const imageFiles = [];

  for (const filename of Object.keys(zip.files)) {
    const entry = zip.files[filename];
    if (entry.dir) continue;

    if (isSupportedReportImage(filename)) {
      imageFiles.push(filename);
    }

    const parsed = reportFilenameParts(filename);
    if (!parsed) continue;
    grouped[parsed.prefix] ||= {};
    grouped[parsed.prefix][parsed.suffix] = filename;
  }

  const prefixes = Object.keys(grouped);

  // Original Continuum filename format:
  // 20260728162957.PdfReport.0000-0006.jpg
  if (prefixes.length) {
    state.ocrJobsEstimated += prefixes.length * 45;
    const studies = [];

    for (const [index, prefix] of prefixes.entries()) {
      setProgress(
        20 + (index / Math.max(1, prefixes.length)) * 10,
        `Opening ${visitLabel} study ${index + 1} of ${prefixes.length}…`,
        "Standard Continuum filenames detected."
      );

      const pages = grouped[prefix];
      const required = await identifyRequiredPages(zip, pages);

      if (!required.topometric || !required.bad) {
        studies.push({
          visitLabel,
          prefix,
          timestamp: timestampFromPrefix(prefix),
          status: "missing_pages",
          eye: null,
          values: {},
        });
        continue;
      }

      const topometricBlob = await zip
        .file(required.topometric)
        .async("blob");
      const badBlob = await zip
        .file(required.bad)
        .async("blob");

      const topometricBitmap = await blobToBitmap(topometricBlob);
      const badBitmap = await blobToBitmap(badBlob);

      const eye = await detectEyeForReport(
        topometricBitmap,
        "topometric"
      );
      const values = {};

      for (const variable of ["A", "B", "C", "Kmax"]) {
        const result = await ocrVariable(
          topometricBitmap,
          variable
        );
        values[variable] = result.value;
      }

      for (const variable of ["BAD_D", "ARTmax"]) {
        const result = await ocrVariable(
          badBitmap,
          variable
        );
        values[variable] = result.value;
      }

      topometricBitmap.close?.();
      badBitmap.close?.();

      studies.push({
        visitLabel,
        prefix,
        timestamp: timestampFromPrefix(prefix),
        status: "ok",
        eye,
        values,
        filenameMode: "continuum_pdfreport",
      });
    }

    return studies.filter(
      (study) =>
        study.status === "ok" &&
        ["OD", "OS"].includes(study.eye)
    );
  }

  // Anonymized Continuum filename format:
  // test-0001.jpg, test-0002.jpg, ...
  if (imageFiles.length) {
    return await parseGenericArchive(
      zip,
      imageFiles,
      file,
      visitLabel
    );
  }

  throw new Error(
    `${visitLabel}: no JPG, JPEG, or PNG report images were found in the ZIP.`
  );
}

function groupByEye(studies) {
  return {
    OD: studies.filter((study) => study.eye === "OD").sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0)),
    OS: studies.filter((study) => study.eye === "OS").sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0)),
  };
}

function latestStudy(studies) {
  return studies.length ? studies[studies.length - 1] : null;
}

function renderDetectedStudyTable(groups, title) {
  const studies = [...groups.OD, ...groups.OS].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
  const wrapper = document.createElement("div");
  const heading = document.createElement("h3");
  heading.textContent = title;
  wrapper.appendChild(heading);

  const table = document.createElement("table");
  table.className = "study-table";
  table.innerHTML = `
    <thead>
      <tr><th>Eye</th><th>Detected exam</th><th>Required pages</th></tr>
    </thead>
    <tbody></tbody>
  `;
  const body = table.querySelector("tbody");

  for (const study of studies) {
    const row = document.createElement("tr");
    row.innerHTML = `
      <td><strong>${study.eye}</strong></td>
      <td>${formatTimestamp(study.timestamp)}</td>
      <td>Found</td>
    `;
    body.appendChild(row);
  }
  wrapper.appendChild(table);
  return wrapper;
}

function createStudySelector(eye, studies, visitKey) {
  const field = document.createElement("label");
  field.className = "field";
  const label = document.createElement("span");
  label.textContent = `${visitKey} study used for ${eye}`;
  field.appendChild(label);

  const select = document.createElement("select");
  select.dataset.eye = eye;
  select.dataset.visit = visitKey;

  studies.forEach((study, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = `${eye} — ${formatTimestamp(study.timestamp)}`;
    if (index === studies.length - 1) option.selected = true;
    select.appendChild(option);
  });

  select.addEventListener("change", () => renderReview());
  field.appendChild(select);
  return field;
}

function selectedStudy(groups, eye, visitKey) {
  const studies = groups[eye] || [];
  if (!studies.length) return null;
  const select = document.querySelector(`select[data-eye="${eye}"][data-visit="${visitKey}"]`);
  const index = select ? Number(select.value) : studies.length - 1;
  return studies[index] || studies[studies.length - 1];
}

function valueInput(variable, value, inputId) {
  const meta = VARIABLE_META[variable];
  const wrapper = document.createElement("div");
  wrapper.className = "value-field";

  const label = document.createElement("label");
  label.htmlFor = inputId;
  label.textContent = meta.label;
  wrapper.appendChild(label);

  const input = document.createElement("input");
  input.id = inputId;
  input.type = "number";
  input.step = meta.step;
  input.value = value === null || value === undefined ? "" : Number(value).toFixed(meta.decimals);
  input.dataset.variable = variable;
  wrapper.appendChild(input);

  if (meta.unit) {
    const unit = document.createElement("span");
    unit.className = "unit";
    unit.textContent = meta.unit;
    wrapper.appendChild(unit);
  }

  return wrapper;
}

function visitCard(study, eye, visitKey, title) {
  const card = document.createElement("div");
  card.className = "visit-card";
  const heading = document.createElement("h4");
  heading.textContent = title;
  card.appendChild(heading);

  const grid = document.createElement("div");
  grid.className = "value-grid";
  for (const variable of ["A", "B", "C", "Kmax", "BAD_D", "ARTmax"]) {
    grid.appendChild(valueInput(variable, study?.values?.[variable] ?? null, `${visitKey}_${eye}_${variable}`));
  }
  card.appendChild(grid);

  const missing = Object.entries(study?.values || {})
    .filter(([, value]) => value === null || value === undefined)
    .map(([name]) => name);

  const status = document.createElement("div");
  status.className = missing.length ? "extraction-warning" : "extraction-ok";
  status.textContent = missing.length
    ? `Review required: OCR could not confidently extract ${missing.join(", ")}.`
    : "All six values were extracted. Compare every value with the source report.";
  card.appendChild(status);

  return card;
}

function readVisitValues(visitKey, eye) {
  const result = {};
  for (const variable of ["A", "B", "C", "Kmax", "BAD_D", "ARTmax"]) {
    const input = el(`${visitKey}_${eye}_${variable}`);
    if (!input || input.value === "") throw new Error(`${eye}: ${variable} is missing.`);
    const value = Number(input.value);
    const [low, high] = PLAUSIBLE_RANGES[variable];
    if (!Number.isFinite(value) || value < low || value > high) {
      throw new Error(`${eye}: ${variable} must be between ${low} and ${high}.`);
    }
    result[variable] = Math.round(value * 1000) / 1000;
  }
  return result;
}

function renderReview() {
  const content = el("reviewContent");
  content.innerHTML = "";
  state.values = {};

  if (state.mode === "baseline") {
    const groups = groupByEye(state.baselineStudies);
    const eyeGrid = document.createElement("div");
    eyeGrid.className = "eye-grid";

    for (const eye of ["OD", "OS"]) {
      if (!groups[eye].length) continue;
      const study = selectedStudy(groups, eye, "baseline");
      const eyeCard = document.createElement("div");
      eyeCard.className = "eye-card";
      const heading = document.createElement("h3");
      heading.textContent = eye === "OD" ? "Right eye — OD" : "Left eye — OS";
      eyeCard.appendChild(heading);
      eyeCard.appendChild(visitCard(study, eye, "baseline", "Selected visit"));
      eyeGrid.appendChild(eyeCard);
    }
    content.appendChild(eyeGrid);
  } else {
    const earlierGroups = groupByEye(state.earlierStudies);
    const laterGroups = groupByEye(state.laterStudies);
    const commonEyes = ["OD", "OS"].filter((eye) => earlierGroups[eye].length && laterGroups[eye].length);

    for (const eye of commonEyes) {
      const eyeCard = document.createElement("div");
      eyeCard.className = "eye-card";
      const heading = document.createElement("h3");
      heading.textContent = eye === "OD" ? "Right eye — OD" : "Left eye — OS";
      eyeCard.appendChild(heading);

      const visits = document.createElement("div");
      visits.className = "eye-grid";
      visits.appendChild(visitCard(selectedStudy(earlierGroups, eye, "earlier"), eye, "earlier", "Earlier visit"));
      visits.appendChild(visitCard(selectedStudy(laterGroups, eye, "later"), eye, "later", "Later visit"));
      eyeCard.appendChild(visits);
      content.appendChild(eyeCard);
    }

    const intervalWrap = document.createElement("div");
    intervalWrap.className = "form-grid two";
    intervalWrap.innerHTML = `
      <label class="field">
        <span>Days between visits</span>
        <input id="intervalDays" type="number" min="1" max="3650" step="1" />
        <small>Calculated locally from ZIP timestamps. Only the interval—not either date—is exported.</small>
      </label>
    `;
    content.prepend(intervalWrap);

    const earlierDates = commonEyes
      .map((eye) => selectedStudy(earlierGroups, eye, "earlier")?.timestamp)
      .filter(Boolean);
    const laterDates = commonEyes
      .map((eye) => selectedStudy(laterGroups, eye, "later")?.timestamp)
      .filter(Boolean);
    if (earlierDates.length && laterDates.length) {
      const earliest = new Date(Math.min(...earlierDates.map((d) => d.getTime())));
      const latest = new Date(Math.max(...laterDates.map((d) => d.getTime())));
      el("intervalDays").value = Math.max(1, Math.round(Math.abs(latest - earliest) / 86400000));
    }
  }

  el("reviewSection").classList.remove("hidden");
  el("confirmValues").checked = false;
  el("exportSection").classList.add("hidden");
}

function renderDetected() {
  const summary = el("detectedSummary");
  summary.innerHTML = "";

  if (state.mode === "baseline") {
    const groups = groupByEye(state.baselineStudies);
    summary.appendChild(renderDetectedStudyTable(groups, "Single-visit export"));

    const selects = document.createElement("div");
    selects.className = "form-grid two";
    for (const eye of ["OD", "OS"]) {
      if (groups[eye].length) selects.appendChild(createStudySelector(eye, groups[eye], "baseline"));
    }
    summary.appendChild(selects);
  } else {
    const earlierGroups = groupByEye(state.earlierStudies);
    const laterGroups = groupByEye(state.laterStudies);
    summary.appendChild(renderDetectedStudyTable(earlierGroups, "Earlier ZIP"));
    summary.appendChild(renderDetectedStudyTable(laterGroups, "Later ZIP"));

    const selects = document.createElement("div");
    selects.className = "form-grid two";
    for (const eye of ["OD", "OS"]) {
      if (earlierGroups[eye].length) selects.appendChild(createStudySelector(eye, earlierGroups[eye], "earlier"));
      if (laterGroups[eye].length) selects.appendChild(createStudySelector(eye, laterGroups[eye], "later"));
    }
    summary.appendChild(selects);
  }

  el("detectedSection").classList.remove("hidden");
}

function buildPayload() {
  const age = Number(el("age").value);
  if (!Number.isFinite(age) || age < 1 || age > 100) throw new Error("Enter a valid age.");
  const caseId = el("caseId").value.trim() || randomCaseId();

  const payload = {
    nkpi_import_version: "1.0",
    generated_by: `NKPI Browser Pentacam Extractor ${APP_VERSION}`,
    case_id: caseId,
    mode: state.mode,
    age: Math.round(age * 10) / 10,
  };

  if (state.mode === "baseline") {
    payload.eyes = {};
    for (const eye of ["OD", "OS"]) {
      if (el(`baseline_${eye}_A`)) payload.eyes[eye] = readVisitValues("baseline", eye);
    }
    if (!Object.keys(payload.eyes).length) throw new Error("No complete eye data are available.");
  } else {
    const intervalDays = Number(el("intervalDays")?.value);
    if (!Number.isFinite(intervalDays) || intervalDays < 1) throw new Error("Enter a valid scan interval.");
    payload.interval_days = Math.round(intervalDays);
    payload.baseline = {};
    payload.followup = {};

    for (const eye of ["OD", "OS"]) {
      if (el(`earlier_${eye}_A`) && el(`later_${eye}_A`)) {
        payload.baseline[eye] = readVisitValues("earlier", eye);
        payload.followup[eye] = readVisitValues("later", eye);
      }
    }
    if (!Object.keys(payload.baseline).length) throw new Error("No eye is complete in both visits.");
  }

  return payload;
}

async function processFiles() {
  resetResultsOnly();
  clearError();

  try {
    const age = Number(el("age").value);
    if (!Number.isFinite(age) || age < 1 || age > 100) throw new Error("Enter a valid age.");

    let baselineFile = null;
    let earlierFile = null;
    let laterFile = null;

    if (state.mode === "baseline") {
      baselineFile = el("baselineZip").files?.[0];
      if (!baselineFile) throw new Error("Choose a Continuum ZIP.");
    } else {
      earlierFile = el("earlierZip").files?.[0];
      laterFile = el("laterZip").files?.[0];
      if (!earlierFile || !laterFile) throw new Error("Choose both the earlier and later Continuum ZIPs.");
    }

    el("processButton").disabled = true;
    state.ocrJobsDone = 0;
    state.ocrJobsEstimated = 1;
    await ensureWorker();

    if (state.mode === "baseline") {
      state.baselineStudies = await parseArchive(baselineFile, "Single visit");
      if (!state.baselineStudies.length) throw new Error("No complete OD or OS study was detected.");
    } else {
      state.earlierStudies = await parseArchive(earlierFile, "Earlier visit");
      state.laterStudies = await parseArchive(laterFile, "Later visit");
      if (!state.earlierStudies.length) throw new Error("No complete eye was detected in the earlier ZIP.");
      if (!state.laterStudies.length) throw new Error("No complete eye was detected in the later ZIP.");
    }

    setProgress(100, "Extraction complete", "Review all values against the Pentacam reports.");
    renderDetected();
    renderReview();
    window.setTimeout(hideProgress, 1000);
    el("reviewSection").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) {
    console.error(error);
    hideProgress();
    showError(error?.message || String(error));
  } finally {
    el("processButton").disabled = false;
  }
}

function generateExport() {
  clearError();
  try {
    if (!el("confirmValues").checked) {
      el("exportSection").classList.add("hidden");
      return;
    }
    state.payload = buildPayload();
    el("jsonOutput").value = JSON.stringify(state.payload, null, 2);
    el("exportSection").classList.remove("hidden");
    el("exportSection").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) {
    el("confirmValues").checked = false;
    showError(error?.message || String(error));
  }
}

async function copyJson() {
  const text = el("jsonOutput").value;
  try {
    await navigator.clipboard.writeText(text);
    el("copyStatus").textContent = "Copied. Paste this JSON into the Streamlit calculator.";
  } catch {
    el("jsonOutput").focus();
    el("jsonOutput").select();
    document.execCommand("copy");
    el("copyStatus").textContent = "Copied.";
  }
}

function downloadJson() {
  if (!state.payload) return;
  const blob = new Blob([JSON.stringify(state.payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  const safeCase = String(state.payload.case_id || "NKPI_case").replace(/[^a-z0-9_-]/gi, "_");
  link.download = `${safeCase}_nkpi_import.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function clearSession() {
  state.baselineStudies = [];
  state.earlierStudies = [];
  state.laterStudies = [];
  state.values = {};
  state.selected = {};
  state.payload = null;

  for (const id of ["baselineZip", "earlierZip", "laterZip"]) {
    if (el(id)) el(id).value = "";
  }
  el("caseId").value = randomCaseId();
  resetResultsOnly();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

document.addEventListener("DOMContentLoaded", () => {
  el("caseId").value = randomCaseId();

  document.querySelectorAll('input[name="mode"]').forEach((input) => {
    input.addEventListener("change", (event) => setMode(event.target.value));
  });

  ["baselineZip", "earlierZip", "laterZip"].forEach((id) => {
    el(id)?.addEventListener("change", (event) => fileLabel(event.target));
  });

  el("processButton").addEventListener("click", processFiles);
  el("confirmValues").addEventListener("change", generateExport);
  el("copyButton").addEventListener("click", copyJson);
  el("downloadButton").addEventListener("click", downloadJson);
  el("clearButton").addEventListener("click", clearSession);
});
