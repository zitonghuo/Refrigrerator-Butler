'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const foodUnits = require('../miniprogram/utils/food-units');

function createDemoEnv({ cloudEnv = '' } = {}) {
  const storage = new Map();
  let cloudCalls = 0;
  const routes = [];
  const app = { globalData: { session: null, sessionAt: 0, lastUndo: null } };
  const wx = {
    getStorageSync: k => {
      const v = storage.get(k);
      return v === undefined ? undefined : structuredClone(v);
    },
    setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
    removeStorageSync: k => storage.delete(k),
    reLaunch: args => routes.push({ type: 'reLaunch', url: args.url }),
    switchTab: args => routes.push({ type: 'switchTab', url: args.url }),
    navigateTo: args => routes.push({ type: 'navigateTo', url: args.url }),
    stopPullDownRefresh: () => {},
    showToast: () => {},
    showModal: opts => { if (opts && typeof opts.success === 'function') opts.success({ confirm: true }); },
    cloud: { callFunction: async () => { cloudCalls++; throw new Error('Should never hit cloud in demo mode'); } },
  };
  const cfg = { appName: '小满冰箱', cloudEnv, functionName: 'fridgeApi', policyVersion: '2026-10-27-reminders', contactEmail: 'demo@example.com' };

  const demoMod = { exports: {} };
  const demoSrc = fs.readFileSync(path.join(__dirname, '../miniprogram/utils/demo.js'), 'utf8');
  vm.runInNewContext(demoSrc, { module: demoMod, exports: demoMod.exports, wx, Date, Math });

  const apiMod = { exports: {} };
  const apiSrc = fs.readFileSync(path.join(__dirname, '../miniprogram/utils/api.js'), 'utf8');
  vm.runInNewContext(apiSrc, {
    module: apiMod,
    exports: apiMod.exports,
    require: id => (id === './demo' ? demoMod.exports : cfg),
    getApp: () => app,
    wx,
    Date,
    Math,
  });

  const loadPage = relPath => {
    const full = path.join(__dirname, '../miniprogram', relPath);
    const src = fs.readFileSync(full, 'utf8');
    let def = null;
    vm.runInNewContext(src, {
      Page: v => { def = v; },
      wx,
      getApp: () => app,
      require: id => {
        if (id.includes('utils/api')) return apiMod.exports;
        if (id.includes('utils/food-units')) return foodUnits;
        if (id.endsWith('config')) return cfg;
        return {};
      },
      Date, Math, encodeURIComponent,
    }, { filename: full });
    const page = Object.assign({}, def);
    page.data = structuredClone(def.data);
    page.setData = patch => {
      for (const [k, v] of Object.entries(patch || {})) {
        page.data[k] = v === undefined ? undefined : JSON.parse(JSON.stringify(v));
      }
    };
    return page;
  };

  return { api: apiMod.exports, demo: demoMod.exports, storage, routes, loadPage, get cloudCalls() { return cloudCalls; } };
}

test('demo mode starts offline with zero cloudEnv, populates all bands, and supports incremental snapshot', async () => {
  const env = createDemoEnv({ cloudEnv: '' });
  assert.equal(env.api.isDemo(), false);

  const auth = env.api.enterDemo();
  assert.equal(env.api.isDemo(), true);
  assert.equal(auth.home.name, '小满示范厨房');
  assert.equal(auth.home.members.length, 3);

  const snap = await env.api.fetchSnapshot();
  const bands = new Set(snap.items.map(i => i.band));
  for (const b of ['expired', 'urgent', 'soon', 'week', 'fresh', 'unknown']) {
    assert.ok(bands.has(b), 'missing band: ' + b);
  }
  assert.ok(snap.shopping.some(s => !s.done) && snap.shopping.some(s => s.done));
  assert.ok(snap.events.length >= 8);

  const diff = await env.api.fetchSnapshot();
  assert.equal(diff._unchanged, true);
  assert.equal(diff.items.length, snap.items.length);
  assert.equal(env.cloudCalls, 0);
});

test('demo mode supports image, single, receipt, and video recognition plus shopping, recipes, and family management', async () => {
  const env = createDemoEnv();
  env.api.enterDemo();

  // Vision status & all 4 recognition kinds
  const status = await env.api.call('vision.status');
  assert.equal(status.ready, true);
  assert.equal(status.countingReady, true);
  assert.equal(status.receiptOcrReady, true);

  const photo = await env.api.call('vision.recognize', { kind: 'photo', counting: true });
  assert.ok(photo.candidates.length >= 4);
  assert.equal(photo.countingStatus, 'available');

  const single = await env.api.call('vision.recognize', { kind: 'single' });
  assert.equal(single.candidates.length, 1);
  assert.ok(Array.isArray(single.candidates[0].alternatives));

  const receiptLines = await env.api.call('vision.recognize', { kind: 'receipt-lines' });
  assert.ok(receiptLines.lines.length >= 5);

  const video = await env.api.call('vision.recognize', { kind: 'video', images: ['a', 'b', 'c', 'd'] });
  assert.equal(video.frames, 4);
  assert.ok(video.candidates.length >= 3);

  // Inventory add with alias resolution + estimate, while preserveName keeps verbatim receipt name
  const added = await env.api.write('item.add', {
    items: [
      { name: '西红柿', quantity: 2, unit: '个', location: '冷藏', expiry: '', source: 'estimate' },
      { name: '西红柿', quantity: 1, unit: '个', location: '冷藏', expiry: '', source: 'manual', preserveName: true },
    ],
  });
  const got = await env.api.call('item.get', { id: added.ids[0] });
  assert.equal(got.item.name, '番茄');
  assert.equal(got.item.aliasOf, '西红柿');
  assert.ok(got.item.expiry);
  const verbatim = await env.api.call('item.get', { id: added.ids[1] });
  assert.equal(verbatim.item.name, '西红柿');
  assert.equal(verbatim.item.aliasOf, undefined);

  const receiptSample = env.api.demoSample('receipt');
  assert.deepEqual(Array.from(receiptSample.candidates.slice(0, 2), c => c.name), ['有机西兰花', '鲜嫩青椒']);
  assert.equal(receiptSample.candidates.every(c => c.location === '冷藏' && c.preserveName === true), true);

  // Shopping deduplication & toggle
  const dup = await env.api.write('shopping.add', { name: '西兰花' });
  assert.equal(dup.duplicate, true);
  const fresh = await env.api.write('shopping.add', { name: '可乐' });
  assert.equal(fresh.duplicate, undefined);

  // Recipes match ready / almost / inspiration and respect exclude
  const rec = await env.api.call('recipe.list', { servings: 2, exclude: ['牛腩'] });
  assert.ok(rec.ready.length >= 3);
  assert.ok(rec.almost.length >= 2);
  assert.equal(rec.recipes.some(r => r.name.includes('牛腩')), false);

  // Reports, todos, reconcile, aliases, export
  const rep = await env.api.call('report.summary', { days: 7 });
  assert.ok(rep.totals.consume.count > 0 && rep.byDay.length >= 4);

  const todo = await env.api.call('todo.list');
  assert.ok(todo.expired.length >= 2 && Number.isInteger(todo.expired[0].version));

  const cmp = await env.api.call('inventory.reconcile', { items: [{ name: '鸡蛋', unit: '个', quantity: 10 }] });
  assert.equal(cmp.groups[0].status, 'less');
  assert.equal(cmp.groups[0].batches[0].version, 1);

  await env.api.write('alias.set', { from: '洋芋', to: '马铃薯' });
  const aliases = await env.api.call('alias.list');
  assert.equal(aliases.items.find(a => a.from === '洋芋').to, '土豆');
  await assert.rejects(() => env.api.write('alias.set', { from: '土豆', to: '洋芋' }), { code: 'INVALID' });

  const exported = await env.api.call('account.export');
  assert.equal(exported.home.name, '小满示范厨房');
  assert.equal(exported.home.invite, undefined);

  // Family management
  const rot = await env.api.write('home.rotate', {});
  assert.ok(rot.invite.startsWith('DEMO'));
  await env.api.write('profile.update', { name: '小明' });
  assert.equal((await env.api.call('session')).user.name, '小明');
  await assert.rejects(() => env.api.write('home.leave', {}), { code: 'TRANSFER_REQUIRED' });
  await env.api.write('home.removeMember', { memberId: 'demo-dad' });
  assert.equal((await env.api.call('session')).home.members.length, 2);

  assert.equal(env.cloudCalls, 0);
});

test('resetDemo restores seed and exitDemo cleans demo keys without touching real user keys', async () => {
  const env = createDemoEnv();
  env.storage.set('pending-v2-real-user', { action: 'item.add' });
  env.storage.set('snapshot-cache-v1-real-user', { uid: 'real-user' });

  const loginPage = env.loadPage('pages/login/login.js');
  loginPage.enterDemo();
  assert.equal(env.routes[0].url, '/pages/home/home');

  await env.api.write('shopping.add', { name: '临时演示项' });
  env.api.resetDemo();
  const snap = await env.api.fetchSnapshot({ force: true });
  assert.equal(snap.shopping.some(s => s.name === '临时演示项'), false);

  // Media one-tap sample recognition populates foods with attention items first
  const mediaPage = env.loadPage('pages/media/media.js');
  mediaPage.onShow();
  assert.equal(mediaPage.data.demoMode, true);
  for (const sample of ['photo', 'single', 'receipt', 'video']) {
    mediaPage.demoRecognize({ currentTarget: { dataset: { sample } } });
    assert.ok(mediaPage.data.foods.length >= 1);
    assert.match(mediaPage.data.status, /演示模式/);
  }

  env.api.exitDemo();
  assert.equal(env.api.isDemo(), false);
  assert.equal(env.storage.has('demo-state-v1'), false);
  assert.equal(env.storage.has('snapshot-cache-v1-demo-self'), false);
  assert.equal(env.storage.has('pending-v2-real-user'), true);
  assert.equal(env.storage.has('snapshot-cache-v1-real-user'), true);
});
