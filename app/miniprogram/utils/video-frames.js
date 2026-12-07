'use strict';

const MAX_FRAMES = 5;
const MAX_FRAME_B64 = 90 * 1024;
const MAX_TOTAL_B64 = 450 * 1024;
const DEFAULT_SAMPLE_COUNT = 12;
const MIN_SHARPNESS_FLOOR = 12;
const MAX_ADAPTIVE_BLUR_THRESHOLD = 48;
const DECODE_TIMEOUT_MS = 15000;
const COMPRESS_PRESETS = [
  [896, 72],
  [768, 66],
  [640, 58],
  [512, 48],
  [384, 38],
  [320, 30],
  [256, 24],
];

function invoke(method, options) {
  return new Promise((resolve, reject) => wx[method]({ ...options, success: resolve, fail: reject }));
}

function targetFrameCount(durationSec, maxFrames = MAX_FRAMES) {
  const cap = Math.max(1, Math.min(Math.floor(Number(maxFrames) || MAX_FRAMES), MAX_FRAMES));
  const d = Number(durationSec) || 0;
  if (d <= 0) return Math.min(3, cap);
  if (d < 3) return Math.min(2, cap);
  if (d < 6) return Math.min(3, cap);
  if (d < 10) return Math.min(4, cap);
  return cap;
}

function lumaAt(rgba, idx) {
  return 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
}

function computeSharpness(rgba, width, height) {
  if (!rgba || width < 3 || height < 3 || rgba.length < width * height * 4) return 0;
  const step = Math.max(1, Math.floor(Math.max(width, height) / 240));
  const rowStride = width * 4;
  let count = 0;
  let sum = 0;
  let sumSq = 0;
  for (let y = step; y < height - step; y += step) {
    const row = y * rowStride;
    for (let x = step; x < width - step; x += step) {
      const i = row + x * 4;
      const c = lumaAt(rgba, i);
      const lap =
        4 * c -
        lumaAt(rgba, i - step * 4) -
        lumaAt(rgba, i + step * 4) -
        lumaAt(rgba, i - step * rowStride) -
        lumaAt(rgba, i + step * rowStride);
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }
  if (!count) return 0;
  const mean = sum / count;
  return Math.max(0, sumSq / count - mean * mean);
}

function computeLumaGrid(rgba, width, height, size = 16) {
  const grid = new Float32Array(size * size);
  if (!rgba || width < 1 || height < 1 || rgba.length < width * height * 4) return grid;
  const cellW = width / size;
  const cellH = height / size;
  for (let gy = 0; gy < size; gy++) {
    const y0 = Math.floor(gy * cellH);
    const y1 = Math.max(y0 + 1, Math.floor((gy + 1) * cellH));
    const yStep = Math.max(1, Math.floor((y1 - y0) / 4));
    for (let gx = 0; gx < size; gx++) {
      const x0 = Math.floor(gx * cellW);
      const x1 = Math.max(x0 + 1, Math.floor((gx + 1) * cellW));
      const xStep = Math.max(1, Math.floor((x1 - x0) / 4));
      let total = 0;
      let n = 0;
      for (let y = y0; y < y1; y += yStep) {
        const row = y * width * 4;
        for (let x = x0; x < x1; x += xStep) {
          total += lumaAt(rgba, row + x * 4);
          n++;
        }
      }
      grid[gy * size + gx] = n ? total / (n * 255) : 0;
    }
  }
  return grid;
}

function computeSignature(rgba, width, height) {
  const hist = new Float32Array(32);
  if (rgba && width > 0 && height > 0 && rgba.length >= width * height * 4) {
    const step = Math.max(1, Math.floor(Math.max(width, height) / 160));
    let total = 0;
    for (let y = 0; y < height; y += step) {
      const row = y * width * 4;
      for (let x = 0; x < width; x += step) {
        const bin = Math.min(31, Math.floor(lumaAt(rgba, row + x * 4) / 8));
        hist[bin] += 1;
        total += 1;
      }
    }
    if (total > 0) {
      for (let b = 0; b < 32; b++) hist[b] /= total;
    }
  }
  return { hist, grid: computeLumaGrid(rgba, width, height, 16) };
}

function gridDistance(a, b) {
  if (!a || !b || a.length !== b.length || !a.length) return 1;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i]);
  return diff / a.length;
}

function signatureDistance(sigA, sigB) {
  if (!sigA || !sigB) return 1;
  if (sigA.hist && sigB.hist && sigA.grid && sigB.grid) {
    let histL1 = 0;
    for (let i = 0; i < sigA.hist.length; i++) histL1 += Math.abs(sigA.hist[i] - sigB.hist[i]);
    return 0.5 * (0.5 * histL1) + 0.5 * gridDistance(sigA.grid, sigB.grid);
  }
  return gridDistance(sigA, sigB);
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0];
  const pos = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function selectKeyframes(candidates, maxFrames = MAX_FRAMES, options = {}) {
  if (!Array.isArray(candidates) || !candidates.length) {
    return { selected: [], stats: { sharpCandidates: 0, rejectedBlur: 0, rejectedDup: 0 } };
  }
  const cap = Math.max(1, Math.min(Math.floor(Number(maxFrames) || MAX_FRAMES), MAX_FRAMES));
  const minSharpnessRatio = options.minSharpnessRatio ?? 0.2;
  const minDiff = options.minDiff ?? 0.055;
  const minFloor = options.minSharpnessFloor ?? MIN_SHARPNESS_FLOOR;
  const maxThreshold = options.maxBlurThreshold ?? MAX_ADAPTIVE_BLUR_THRESHOLD;

  const ordered = [...candidates].sort((a, b) => (Number(a.timestampSec) || 0) - (Number(b.timestampSec) || 0));
  const refSharpness = percentile(ordered.map(c => Number(c.sharpness) || 0), 65);
  const blurThreshold = Math.max(minFloor, Math.min(refSharpness * minSharpnessRatio, maxThreshold));

  let sharp = ordered.filter(c => (Number(c.sharpness) || 0) >= blurThreshold);
  if (!sharp.length) {
    sharp = [ordered.reduce((best, item) => ((Number(item.sharpness) || 0) > (Number(best.sharpness) || 0) ? item : best), ordered[0])];
  }
  const rejectedBlur = ordered.length - sharp.length;

  const reps = [];
  for (const item of sharp) {
    let matchedIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < reps.length; i++) {
      const dist = signatureDistance(item.signature, reps[i].signature);
      if (dist < minDiff && dist < bestDist) {
        bestDist = dist;
        matchedIdx = i;
      }
    }
    if (matchedIdx < 0) {
      reps.push(item);
    } else if ((Number(item.sharpness) || 0) > (Number(reps[matchedIdx].sharpness) || 0)) {
      reps[matchedIdx] = item;
    }
  }

  if (reps.length === 1 && cap >= 2 && sharp.length >= 2) {
    const anchor = reps[0];
    let farthest = null;
    let farthestDist = -1;
    for (const item of sharp) {
      if (item === anchor) continue;
      const dist = signatureDistance(item.signature, anchor.signature);
      if (dist > farthestDist) {
        farthestDist = dist;
        farthest = item;
      }
    }
    if (farthest && farthestDist >= minDiff * 0.55) reps.push(farthest);
  }

  reps.sort((a, b) => (Number(a.timestampSec) || 0) - (Number(b.timestampSec) || 0));
  const rejectedDup = Math.max(0, sharp.length - reps.length);

  let selected = reps;
  if (reps.length > cap) {
    const picked = new Set();
    for (let i = 0; i < cap; i++) {
      const pos = cap === 1 ? 0 : Math.round((i * (reps.length - 1)) / (cap - 1));
      picked.add(pos);
    }
    selected = [...picked].sort((a, b) => a - b).map(i => reps[i]);
  }

  return {
    selected,
    stats: { sharpCandidates: sharp.length, rejectedBlur, rejectedDup },
  };
}

function readBase64(filePath) {
  const fs = wx.getFileSystemManager();
  return new Promise((success, fail) => fs.readFile({ filePath, encoding: 'base64', success: r => success(r.data), fail }));
}

function isSupportedImageBase64(b64) {
  return typeof b64 === 'string' && /^(?:\/9j\/|iVBORw0KGgo)/.test(b64);
}

async function compressFrameToBudget(filePath, maxB64 = MAX_FRAME_B64) {
  const fs = wx.getFileSystemManager();
  try {
    const info = await new Promise((success, fail) => fs.stat({ path: filePath, success, fail }));
    if (info.stats && info.stats.size <= Math.floor((maxB64 * 3) / 4)) {
      const rawB64 = await readBase64(filePath);
      if (rawB64.length <= maxB64 && isSupportedImageBase64(rawB64)) {
        return { path: filePath, base64: rawB64 };
      }
    }
  } catch { /* Fall through to wx.compressImage presets. */ }

  for (const [compressedWidth, quality] of COMPRESS_PRESETS) {
    const image = await invoke('compressImage', { src: filePath, compressedWidth, quality });
    const b64 = await readBase64(image.tempFilePath);
    if (b64.length <= maxB64 && isSupportedImageBase64(b64)) {
      return { path: image.tempFilePath, base64: b64 };
    }
  }
  throw Error('单张关键帧压缩后仍超过体积限制，请改选更清晰简洁的照片。');
}

async function rebalanceFramesBudget(frames, maxTotalB64 = MAX_TOTAL_B64) {
  let total = frames.reduce((sum, f) => sum + f.base64.length, 0);
  if (total <= maxTotalB64) return frames;
  const perCap = Math.max(24 * 1024, Math.floor(maxTotalB64 / Math.max(1, frames.length)));
  const updated = [];
  for (const frame of frames) {
    if (frame.base64.length > perCap) {
      const shrunk = await compressFrameToBudget(frame.sourcePath || frame.path, perCap);
      updated.push({
        ...frame,
        path: shrunk.path,
        base64: shrunk.base64,
        sizeKb: Math.max(1, Math.round(shrunk.base64.length / 1024)),
      });
    } else {
      updated.push(frame);
    }
  }
  total = updated.reduce((sum, f) => sum + f.base64.length, 0);
  if (total > maxTotalB64) {
    throw Error('已选关键帧总大小超出限制，请移除部分画面后重试。');
  }
  return updated;
}

async function preparePhotoFrames(paths, labelPrefix = '照片') {
  if (!Array.isArray(paths) || !paths.length || paths.length > MAX_FRAMES) {
    throw Error('请选择 1 到 5 张照片。');
  }
  const rows = [];
  for (let i = 0; i < paths.length; i++) {
    const compressed = await compressFrameToBudget(paths[i], MAX_FRAME_B64);
    rows.push({
      path: compressed.path,
      sourcePath: paths[i],
      base64: compressed.base64,
      label: paths.length === 1 && labelPrefix === '封面帧' ? '封面帧' : labelPrefix + ' ' + (i + 1),
      sizeKb: Math.max(1, Math.round(compressed.base64.length / 1024)),
    });
  }
  const balanced = await rebalanceFramesBudget(rows, MAX_TOTAL_B64);
  return balanced.map(({ sourcePath, ...item }) => item);
}

function unlinkSilent(filePath) {
  if (!filePath || !wx.getFileSystemManager) return;
  try {
    wx.getFileSystemManager().unlink({ filePath, fail() {} });
  } catch { /* ignore cleanup failure */ }
}

async function saveRgbaToTempJpg(rgba, width, height, tag) {
  const maxSide = 768;
  const scale = Math.min(1, maxSide / Math.max(width, height, 1));
  const outW = Math.max(1, Math.round(width * scale));
  const outH = Math.max(1, Math.round(height * scale));

  const srcCanvas = wx.createOffscreenCanvas({ type: '2d', width, height });
  const srcCtx = srcCanvas.getContext('2d');
  if (!srcCtx) throw Error('当前设备无法创建离屏画布，请改选 2–5 张照片。');
  const imgData = srcCtx.createImageData(width, height);
  imgData.data.set(rgba);
  srcCtx.putImageData(imgData, 0, 0);

  let targetCanvas = srcCanvas;
  if (scale < 1) {
    targetCanvas = wx.createOffscreenCanvas({ type: '2d', width: outW, height: outH });
    const targetCtx = targetCanvas.getContext('2d');
    if (targetCtx) {
      targetCtx.drawImage(srcCanvas, 0, 0, outW, outH);
    } else {
      targetCanvas = srcCanvas;
    }
  }

  if (typeof wx.canvasToTempFilePath === 'function') {
    try {
      const res = await invoke('canvasToTempFilePath', {
        canvas: targetCanvas,
        fileType: 'jpg',
        quality: 0.78,
      });
      if (res && res.tempFilePath) return { filePath: res.tempFilePath, owned: false };
    } catch { /* Try toDataURL fallback below. */ }
  }

  if (typeof targetCanvas.toDataURL === 'function' && wx.env && wx.env.USER_DATA_PATH) {
    const dataUrl = targetCanvas.toDataURL('image/jpeg', 0.76);
    const match = typeof dataUrl === 'string' && dataUrl.match(/^data:image\/jpe?g;base64,(.+)$/i);
    if (match) {
      const filePath = wx.env.USER_DATA_PATH + '/vf_' + Date.now() + '_' + tag + '.jpg';
      const fs = wx.getFileSystemManager();
      await new Promise((success, fail) => fs.writeFile({ filePath, data: match[1], encoding: 'base64', success, fail }));
      return { filePath, owned: true };
    }
  }
  throw Error('当前微信基础库不支持导出视频关键帧，请改选 2–5 张照片或仅识别封面帧。');
}

function waitMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function readFrameAfterSeek(decoder) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const frame = decoder.getFrameData();
    if (frame && frame.data && frame.width > 0 && frame.height > 0) return frame;
    await waitMs(40);
  }
  return null;
}

async function extractVideoFrames(filePath, durationSec, onProgress) {
  if (typeof wx.createVideoDecoder !== 'function' || typeof wx.createOffscreenCanvas !== 'function') {
    throw Error('当前微信版本或设备不支持本机视频抽帧，请改选 2–5 张照片或仅识别封面帧。');
  }
  const duration = Math.max(0.5, Number(durationSec) || 0);
  const sampleCount = duration < 3 ? 6 : duration < 6 ? 8 : DEFAULT_SAMPLE_COUNT;
  const startSec = duration > 0.6 ? 0.15 : 0;
  const endSec = Math.max(startSec, duration - 0.15);
  const sampleTimes = [];
  for (let i = 0; i < sampleCount; i++) {
    const t = sampleCount === 1 ? startSec : startSec + ((endSec - startSec) * i) / (sampleCount - 1);
    sampleTimes.push(Number(t.toFixed(2)));
  }

  const decoder = wx.createVideoDecoder();
  const createdTempFiles = [];
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; }, DECODE_TIMEOUT_MS);

  try {
    if (onProgress) onProgress('正在打开视频解码器…');
    await decoder.start({ source: filePath, mode: 1 });
    const candidates = [];

    for (let i = 0; i < sampleTimes.length; i++) {
      if (timedOut) throw Error('视频抽帧超时（超过 15 秒），请缩短视频或改选 2–5 张照片。');
      const t = sampleTimes[i];
      if (onProgress) onProgress('正在扫描画面 ' + (i + 1) + '/' + sampleTimes.length + '…');
      await decoder.seek(Math.round(t * 1000));
      const frame = await readFrameAfterSeek(decoder);
      if (!frame) continue;
      const rgba = new Uint8ClampedArray(frame.data);
      const sharpness = computeSharpness(rgba, frame.width, frame.height);
      const signature = computeSignature(rgba, frame.width, frame.height);
      const saved = await saveRgbaToTempJpg(rgba, frame.width, frame.height, i);
      if (saved.owned) createdTempFiles.push(saved.filePath);
      candidates.push({
        timestampSec: t,
        sharpness,
        signature,
        filePath: saved.filePath,
      });
    }

    if (!candidates.length) {
      throw Error('未能从这段视频中解码出有效画面（可能是编码格式不受支持），请改选 2–5 张照片或仅识别封面帧。');
    }

    const budget = targetFrameCount(duration, MAX_FRAMES);
    const { selected, stats } = selectKeyframes(candidates, budget);
    const chosenSet = new Set(selected.map(item => item.filePath));
    for (const file of createdTempFiles) {
      if (!chosenSet.has(file)) unlinkSilent(file);
    }

    if (onProgress) onProgress('正在压缩 ' + selected.length + ' 张关键帧…');
    const encoded = [];
    for (let i = 0; i < selected.length; i++) {
      const item = selected[i];
      const compressed = await compressFrameToBudget(item.filePath, MAX_FRAME_B64);
      encoded.push({
        path: compressed.path,
        sourcePath: item.filePath,
        base64: compressed.base64,
        timestampSec: item.timestampSec,
        label: item.timestampSec.toFixed(1) + '秒',
        sizeKb: Math.max(1, Math.round(compressed.base64.length / 1024)),
      });
    }
    const balanced = await rebalanceFramesBudget(encoded, MAX_TOTAL_B64);
    const finalFrames = balanced.map(({ sourcePath, ...item }) => item);
    const totalKb = Math.max(1, Math.round(finalFrames.reduce((sum, f) => sum + f.base64.length, 0) / 1024));
    return {
      frames: finalFrames,
      meta: {
        durationSec: Number(duration.toFixed(1)),
        budget,
        sampled: candidates.length,
        selected: finalFrames.length,
        rejectedBlur: stats.rejectedBlur,
        rejectedDup: stats.rejectedDup,
        totalKb,
      },
    };
  } catch (error) {
    for (const file of createdTempFiles) unlinkSilent(file);
    if (error instanceof Error && error.message && /微信|解码|超时|画布|关键帧|照片/.test(error.message)) {
      throw error;
    }
    throw Error('本机视频抽帧失败（设备或编码不支持），未自动改用封面帧。请改选 2–5 张照片或仅识别封面帧。');
  } finally {
    clearTimeout(timer);
    try { if (typeof decoder.stop === 'function') await decoder.stop(); } catch { /* ignore */ }
    try { if (typeof decoder.remove === 'function') decoder.remove(); } catch { /* ignore */ }
  }
}

module.exports = {
  MAX_FRAMES,
  MAX_FRAME_B64,
  MAX_TOTAL_B64,
  targetFrameCount,
  computeSharpness,
  computeLumaGrid,
  computeSignature,
  gridDistance,
  signatureDistance,
  selectKeyframes,
  compressFrameToBudget,
  rebalanceFramesBudget,
  preparePhotoFrames,
  extractVideoFrames,
};
