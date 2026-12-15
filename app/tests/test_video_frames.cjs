'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const {
  targetFrameCount,
  computeSharpness,
  computeSignature,
  selectKeyframes,
} = require('../miniprogram/utils/video-frames');

function makeRgba(width, height, kind) {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 200;
      let g = 200;
      let b = 200;
      if (kind === 'checker') {
        const dark = ((Math.floor(x / 6) + Math.floor(y / 6)) % 2) === 0;
        r = g = b = dark ? 25 : 235;
      } else if (kind === 'bars') {
        const bar = Math.floor(x / 10) % 2 === 0;
        r = bar ? 30 : 210;
        g = bar ? 120 : 220;
        b = bar ? 40 : 190;
      } else if (kind === 'stripes') {
        const stripe = Math.floor(y / 8) % 2 === 0;
        r = stripe ? 18 : 130;
        g = stripe ? 28 : 95;
        b = stripe ? 70 : 185;
      } else if (kind === 'blur') {
        const v = Math.round(120 + 20 * Math.sin(x / 18) * Math.cos(y / 18));
        r = g = b = v;
      }
      const i = (y * width + x) * 4;
      buf[i] = r;
      buf[i + 1] = g;
      buf[i + 2] = b;
      buf[i + 3] = 255;
    }
  }
  return buf;
}

test('targetFrameCount adapts smoothly from 2 to 5 frames', () => {
  assert.equal(targetFrameCount(0), 3);
  assert.equal(targetFrameCount(1.8), 2);
  assert.equal(targetFrameCount(4.2), 3);
  assert.equal(targetFrameCount(8.5), 4);
  assert.equal(targetFrameCount(14), 5);
  assert.equal(targetFrameCount(25, 3), 3);
});

test('computeSharpness and selectKeyframes drop blurry and duplicate frames in chronological order', () => {
  const s1 = makeRgba(64, 48, 'checker');
  const s2 = makeRgba(64, 48, 'bars');
  const s3 = makeRgba(64, 48, 'stripes');
  const blur = makeRgba(64, 48, 'blur');

  assert.ok(computeSharpness(s1, 64, 48) > computeSharpness(blur, 64, 48) * 10);

  const raw = [
    { timestampSec: 0.4, rgba: s1, tag: 's1a' },
    { timestampSec: 1.0, rgba: s1, tag: 's1b' },
    { timestampSec: 2.0, rgba: blur, tag: 'blur' },
    { timestampSec: 3.5, rgba: s2, tag: 's2a' },
    { timestampSec: 5.0, rgba: s1, tag: 's1_revisit' },
    { timestampSec: 7.2, rgba: s3, tag: 's3' },
  ].map(item => ({
    timestampSec: item.timestampSec,
    tag: item.tag,
    sharpness: computeSharpness(item.rgba, 64, 48),
    signature: computeSignature(item.rgba, 64, 48),
  }));

  const { selected, stats } = selectKeyframes(raw, 5);
  assert.equal(selected.length, 3);
  assert.equal(stats.rejectedBlur, 1);
  assert.equal(stats.rejectedDup, 2);
  assert.deepEqual(
    selected.map(s => s.timestampSec),
    [...selected.map(s => s.timestampSec)].sort((a, b) => a - b)
  );
  assert.ok(selected.every(s => s.tag !== 'blur'));
});

function loadMediaPage(overrides = {}) {
  let page;
  const modalCalls = [];
  const apiCalls = [];
  let previewed = null;
  const wx = {
    stopPullDownRefresh() {},
    showToast() {},
    requirePrivacyAuthorize: o => o.success(),
    chooseMedia: o => o.success({ tempFiles: [] }),
    previewImage: o => { previewed = o; },
    showModal: o => { modalCalls.push(o); o.success({ confirm: overrides.confirmModal !== false }); },
    ...(overrides.wx || {}),
  };
  const api = {
    async ensure() { return true; },
    async call(action, data) {
      apiCalls.push({ action, data });
      if (action === 'vision.status') {
        return { ready: true, videoConsentVersion: 'zhipu-video-2026-12-07' };
      }
      return {};
    },
    load() {},
    async run(p, fn) {
      p.setData({ busy: true, error: '' });
      try { await fn(); } catch (e) { p.setData({ error: e.message }); }
      finally { p.setData({ busy: false }); }
    },
  };
  const videoFramesStub = overrides.videoFrames || {
    async extractVideoFrames() {
      throw Error('当前微信版本或设备不支持本机视频抽帧，请改选 2–5 张照片或仅识别封面帧。');
    },
    async preparePhotoFrames(paths, prefix) {
      return paths.map((path, i) => ({
        path,
        base64: Buffer.from([255, 216, 255, i, 0, 0, 0, 0, 0, 0, 0, 0]).toString('base64'),
        label: prefix === '封面帧' ? '封面帧' : prefix + ' ' + (i + 1),
        sizeKb: 42,
      }));
    },
  };
  const glmStub = overrides.glm || {
    async recognizeFrames(images, consentVersion, counting) {
      apiCalls.push({ action: 'recognizeFrames', count: images.length, consentVersion, counting });
      return {
        kind: 'video',
        frames: images.length,
        countingStatus: 'available',
        candidates: [{ name: '苹果', quantity: 3, unit: '个', location: '冷藏', expiry: '', source: 'manual', countNote: '单帧最多检测到 3 个可见目标' }],
      };
    },
  };
  const foodUnits = require('../miniprogram/utils/food-units');
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/pages/media/media.js'), 'utf8'), {
    wx,
    Page: p => { page = p; },
    require: p => {
      if (p.endsWith('/api')) return api;
      if (p.endsWith('/config')) return { mediaCloudEnabled: false };
      if (p.endsWith('/food-units')) return foodUnits;
      if (p.endsWith('/video-frames')) return videoFramesStub;
      if (p.endsWith('/glm-vision')) return glmStub;
      return () => ({});
    },
  });
  page.setData = patch => Object.assign(page.data, patch);
  return { page, modalCalls, apiCalls, previewed: () => previewed };
}

test('video decode failure never silently substitutes the cover thumbnail', async () => {
  const f = loadMediaPage({
    wx: {
      chooseMedia: o => o.success({
        tempFiles: [{
          tempFilePath: 'wxfile://fridge.mp4',
          thumbTempFilePath: 'wxfile://thumb.jpg',
          size: 512000,
          duration: 9.5,
        }],
      }),
    },
  });
  await f.page.capture({ currentTarget: { dataset: { kind: 'video' } } });
  assert.equal(f.page.data.local.thumbPath, 'wxfile://thumb.jpg');

  await f.page.extractFrames();
  assert.equal(f.page.data.videoFrames.length, 0);
  assert.equal(f.page.data.videoSource, '');
  assert.match(f.page.data.videoDecodeError, /不支持本机视频抽帧/);
  assert.equal(f.apiCalls.length, 0);

  // Only explicit user action loads the single thumbnail with clear warning.
  await f.page.useVideoThumb();
  assert.equal(f.page.data.videoFrames.length, 1);
  assert.equal(f.page.data.videoSource, 'thumb');
  assert.match(f.page.data.status, /仅使用视频封面 1 帧/);
});

test('user can remove private frames before consenting and sending remaining frames', async () => {
  const f = loadMediaPage({
    videoFrames: {
      async extractVideoFrames() {
        return {
          frames: [
            { path: 'wxfile://f1.jpg', base64: 'AAAA', label: '0.5秒', sizeKb: 55 },
            { path: 'wxfile://f2_face.jpg', base64: 'BBBB', label: '3.2秒', sizeKb: 60 },
            { path: 'wxfile://f3.jpg', base64: 'CCCC', label: '6.8秒', sizeKb: 48 },
          ],
          meta: { sampled: 12, selected: 3, rejectedBlur: 4, rejectedDup: 5, totalKb: 163 },
        };
      },
    },
  });
  f.page.setData({ local: { path: 'wxfile://scan.mp4', kind: 'video', size: 1000, duration: 8 } });
  await f.page.extractFrames();
  assert.equal(f.page.data.videoFrames.length, 3);
  assert.equal(f.page.data.videoFrames.every(x => x.base64 === undefined), true);

  f.page.previewVideoFrame({ currentTarget: { dataset: { index: 0 } } });
  assert.equal(f.previewed().urls.length, 3);

  // Remove the middle frame (e.g. face / delivery label)
  f.page.removeVideoFrame({ currentTarget: { dataset: { index: 1 } } });
  assert.deepEqual(f.page.data.videoFrames.map(x => x.path), ['wxfile://f1.jpg', 'wxfile://f3.jpg']);

  await f.page.recognizeVideo();
  assert.equal(f.modalCalls.length, 1);
  assert.match(f.modalCalls[0].content, /2 张压缩关键帧/);
  assert.match(f.modalCalls[0].content, /仅消耗 1 次今日识别额度/);
  const sendCall = f.apiCalls.find(c => c.action === 'recognizeFrames');
  assert.equal(sendCall.count, 2);
  assert.equal(sendCall.consentVersion, 'zhipu-video-2026-12-07');
  assert.deepEqual(f.page._videoFrameBase64, ['AAAA', 'CCCC']);
  assert.equal(f.page.data.foods.length, 1);
  assert.equal(f.page.data.foods[0].name, '苹果');
  assert.equal(f.page.data.foods[0].quantity, 3);
});

test('multi-photo fallback prepares selected photos and respects modal cancellation', async () => {
  const f = loadMediaPage({
    confirmModal: false,
    wx: {
      chooseMedia: o => o.success({
        tempFiles: [
          { tempFilePath: 'wxfile://p1.jpg' },
          { tempFilePath: 'wxfile://p2.jpg' },
        ],
      }),
    },
  });
  await f.page.pickMultiPhotos();
  assert.equal(f.page.data.videoSource, 'photos');
  assert.equal(f.page.data.videoFrames.length, 2);

  await f.page.recognizeVideo();
  assert.equal(f.modalCalls.length, 1);
  assert.equal(f.apiCalls.filter(c => c.action === 'recognizeFrames').length, 0);
  assert.equal(f.page.data.foods, null);
});
