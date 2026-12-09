'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const foodUnits = require('../miniprogram/utils/food-units');
const { matchRecipes } = require('../cloudfunctions/fridgeApi/insights');
const recipesData = require('../cloudfunctions/fridgeApi/recipes.json');

function createHarness() {
  const storage = new Map();
  const toasts = [];
  const app = { globalData: { session: null, sessionAt: 0, lastUndo: null } };
  let actionSheetTapIndex = 0;
  let scanCodeResult = { result: '6907992512570' };

  const wx = {
    getStorageSync: k => {
      const v = storage.get(k);
      return v === undefined ? undefined : structuredClone(v);
    },
    setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
    removeStorageSync: k => storage.delete(k),
    reLaunch: () => {},
    switchTab: () => {},
    navigateTo: () => {},
    stopPullDownRefresh: () => {},
    showToast: opts => toasts.push(opts),
    showModal: opts => { if (opts && typeof opts.success === 'function') opts.success({ confirm: true }); },
    showActionSheet: opts => { if (opts && typeof opts.success === 'function') opts.success({ tapIndex: actionSheetTapIndex }); },
    scanCode: opts => { if (opts && typeof opts.success === 'function') opts.success(scanCodeResult); },
    cloud: { callFunction: async () => { throw new Error('Should not hit cloud in demo mode'); } },
  };
  const cfg = { appName: '小满冰箱', cloudEnv: '', functionName: 'fridgeApi', policyVersion: '2026-10-27-reminders', mediaCloudEnabled: false };

  const demoMod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/utils/demo.js'), 'utf8'), {
    module: demoMod, exports: demoMod.exports, wx, Date, Math,
  });

  const apiMod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/utils/api.js'), 'utf8'), {
    module: apiMod,
    exports: apiMod.exports,
    require: id => (id === './demo' ? demoMod.exports : cfg),
    getApp: () => app,
    wx,
    Date,
    Math,
  });

  const barcodesMod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/utils/barcodes.js'), 'utf8'), {
    module: barcodesMod,
    exports: barcodesMod.exports,
    require: id => (id === './food-units' ? foodUnits : {}),
    wx,
    Date,
    Math,
  });

  const loadPage = relPath => {
    const full = path.join(__dirname, '../miniprogram', relPath);
    let def = null;
    vm.runInNewContext(fs.readFileSync(full, 'utf8'), {
      Page: v => { def = v; },
      wx,
      getApp: () => app,
      require: id => {
        if (id.includes('utils/api')) return apiMod.exports;
        if (id.includes('utils/food-units')) return foodUnits;
        if (id.includes('utils/barcodes')) return barcodesMod.exports;
        if (id.endsWith('config')) return cfg;
        return {};
      },
      Date, Math, encodeURIComponent, setInterval, clearInterval,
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

  return {
    api: apiMod.exports,
    barcodes: barcodesMod.exports,
    storage,
    toasts,
    loadPage,
    setActionSheetIndex: idx => { actionSheetTapIndex = idx; },
    setScanResult: res => { scanCodeResult = res; },
  };
}

test('media review quick actions: fillMissingQtyOne, cycleFoodLocation, expandAllFoods and collapseReadyFoods', () => {
  const h = createHarness();
  h.api.enterDemo();
  const page = h.loadPage('pages/media/media.js');
  page.onShow();

  page.setFoods([
    { name: '老豆腐', quantity: null, unit: '斤', location: '冷藏', expiry: '', source: 'manual', receiptLine: '老豆腐/斤' },
    { name: '李锦记蒸鱼豉油410mL', quantity: 1, unit: '个', location: '冷藏', expiry: '', source: 'manual', receiptLine: '李锦记蒸鱼豉油410mL' },
    { name: '油麦菜', quantity: '', unit: 'kg', location: '冷藏', expiry: '', source: 'manual', receiptLine: '油麦菜./KG' },
  ], {}, true);

  assert.equal(page.data.missingQtyCount, 2);
  assert.equal(page.data.foodSummary.ready, 1);
  assert.equal(page.data.hasCollapsedFoods, true);

  // Ready card starts collapsed; cycling location works without expanding.
  const readyIdx = page.data.foods.findIndex(f => f.name === '李锦记蒸鱼豉油410mL');
  assert.equal(page.data.foods[readyIdx]._expanded, false);
  page.cycleFoodLocation({ currentTarget: { dataset: { index: readyIdx } } });
  assert.equal(page.data.foods[readyIdx].location, '冷冻');
  page.cycleFoodLocation({ currentTarget: { dataset: { index: readyIdx } } });
  assert.equal(page.data.foods[readyIdx].location, '常温');
  page.cycleFoodLocation({ currentTarget: { dataset: { index: readyIdx } } });
  assert.equal(page.data.foods[readyIdx].location, '冷藏');

  // Batch fill missing quantities to 1 keeps existing quantities intact.
  page.fillMissingQtyOne();
  assert.equal(page.data.missingQtyCount, 0);
  assert.equal(page.data.foodSummary.ready, 3);
  assert.equal(page.data.foods.every(f => Number(f.quantity) === 1), true);

  // Expand all / collapse ready toggles hasCollapsedFoods cleanly.
  page.expandAllFoods();
  assert.equal(page.data.hasCollapsedFoods, false);
  page.collapseReadyFoods();
  assert.equal(page.data.hasCollapsedFoods, true);
});

test('barcode lookup, household memory isolation, add/media scan flow, and demo reset cleanup', async () => {
  const h = createHarness();
  const { barcodes } = h;

  assert.equal(barcodes.normalizeBarcode(' 6907-9925 12570 '), '6907992512570');
  assert.equal(barcodes.normalizeBarcode('https://example.com/qr'), '');
  assert.equal(barcodes.normalizeBarcode('12345'), '');

  // Built-in catalog hit vs unknown code
  const builtin = barcodes.lookupBarcode('6907992512570', 'home-a');
  assert.equal(builtin.origin, 'builtin');
  assert.equal(builtin.name, '伊利纯牛奶250mL');
  assert.equal(builtin.location, '常温');

  const unknown = barcodes.lookupBarcode('6939999000123', 'home-a');
  assert.equal(unknown.origin, 'new');
  assert.equal(unknown.name, '');

  // Remembered barcode overrides built-in and is isolated per household
  barcodes.rememberBarcode('home-a', {
    code: '6907992512570',
    name: '伊利纯牛奶整箱装',
    unit: '箱',
    location: '常温',
    shelfDays: 90,
  });
  assert.equal(barcodes.lookupBarcode('6907992512570', 'home-a').origin, 'memory');
  assert.equal(barcodes.lookupBarcode('6907992512570', 'home-a').name, '伊利纯牛奶整箱装');
  assert.equal(barcodes.lookupBarcode('6907992512570', 'home-b').origin, 'builtin');

  // End-to-end add page in demo mode: scan built-in twice (increments qty), scan new code, save, then rescan -> memory hit!
  h.api.enterDemo();
  const addPage = h.loadPage('pages/add/add.js');
  await addPage.onShow();

  // Tap demo barcode #0 (6907992512570) twice -> fills blank row then increments qty to 2
  h.setActionSheetIndex(0);
  addPage.scanBarcode();
  assert.equal(addPage.data.rows.length, 1);
  assert.equal(addPage.data.rows[0].name, '伊利纯牛奶250mL');
  assert.equal(addPage.data.rows[0].quantity, 1);
  addPage.scanBarcode();
  assert.equal(addPage.data.rows.length, 1);
  assert.equal(addPage.data.rows[0].quantity, 2);

  // Tap demo barcode #3 (unknown 6939999000123) -> appends new row, user fills name & expiry, saves
  h.setActionSheetIndex(3);
  addPage.scanBarcode();
  assert.equal(addPage.data.rows.length, 2);
  assert.equal(addPage.data.rows[1].barcode, '6939999000123');
  addPage.input({ currentTarget: { dataset: { index: 1, field: 'name' } }, detail: { value: '自购苏打水' } });
  addPage.pickLocation({ currentTarget: { dataset: { index: 1, location: '常温' } } });
  addPage.quickDate({ currentTarget: { dataset: { index: 1, days: 30 } } });
  await addPage.save();

  // Rescanning 6939999000123 now hits household memory automatically!
  const hitAfterSave = barcodes.lookupBarcode('6939999000123', 'demo-home-1');
  assert.equal(hitAfterSave.origin, 'memory');
  assert.equal(hitAfterSave.name, '自购苏打水');
  assert.equal(hitAfterSave.location, '常温');
  assert.equal(hitAfterSave.shelfDays, 30);

  // Media page barcode scan populates foods and remembers on useFoods()
  const mediaPage = h.loadPage('pages/media/media.js');
  mediaPage.onShow();
  mediaPage.applyScannedCode('6939999000123');
  assert.equal(mediaPage.data.foods.length, 1);
  assert.equal(mediaPage.data.foods[0].name, '自购苏打水');
  mediaPage.setData({ confirmed: true });
  await mediaPage.useFoods();
  assert.equal(mediaPage.data.foods, null);

  // Resetting demo cleans demo barcode book cleanly
  h.api.resetDemo();
  assert.equal(barcodes.lookupBarcode('6939999000123', 'demo-home-1').origin, 'new');
});

test('recipes cook-and-consume flow deducts matched stock, adds cleared items to shopping, and handles conflicts', async () => {
  // Backend matchRecipes exposes version on matched items
  const NOW = Date.parse('2026-10-27T02:00:00Z');
  const matchedRes = matchRecipes(recipesData, [
    { id: 'i1', name: '番茄', quantity: 3, unit: '个', location: '冷藏', expiry: '', version: 4 },
    { id: 'i2', name: '鸡蛋', quantity: 6, unit: '个', location: '冷藏', expiry: '', version: 2 },
  ], { now: NOW });
  const dish = matchedRes.ready.find(r => r.name === '西红柿炒鸡蛋');
  assert.ok(dish);
  assert.equal(dish.matched.find(m => m.itemId === 'i1').version, 4);

  // End-to-end recipes page in demo mode
  const h = createHarness();
  h.api.enterDemo();
  const page = h.loadPage('pages/recipes/recipes.js');
  await page.onShow();
  assert.ok(page.data.buckets.ready.length >= 1);

  const target = page.data.buckets.ready.find(r => r.name === '西红柿炒鸡蛋');
  assert.ok(target);
  await page.openCook({ currentTarget: { dataset: { id: target.id } } });
  assert.equal(page.data.cookTarget.name, '西红柿炒鸡蛋');
  assert.equal(page.data.cookRows.length, 2);
  assert.equal(page.data.cookSelectedCount, 2);
  assert.equal(page.data.cookHasError, false);

  // Overdraw input is flagged immediately
  const tomatoIdx = page.data.cookRows.findIndex(r => r.name === '番茄');
  const eggIdx = page.data.cookRows.findIndex(r => r.name === '鸡蛋');
  const origTomatoMax = page.data.cookRows[tomatoIdx].max;
  const origEggMax = page.data.cookRows[eggIdx].max;
  page.inputCookQty({ currentTarget: { dataset: { index: tomatoIdx } }, detail: { value: String(origTomatoMax + 5) } });
  assert.equal(page.data.cookHasError, true);

  // Fill all tomatoes (will clear -> prompts auto shopping), deduct 2 eggs
  page.fillCookAll({ currentTarget: { dataset: { index: tomatoIdx } } });
  page.inputCookQty({ currentTarget: { dataset: { index: eggIdx } }, detail: { value: '2' } });
  assert.equal(page.data.cookHasError, false);
  assert.equal(page.data.cookWillClearCount, 1);

  await page.confirmCook();
  assert.equal(page.data.cookTarget, null);

  // Verify stock deducted and cleared tomato added to shopping list
  const snap = await h.api.fetchSnapshot({ force: true });
  assert.equal(snap.items.some(i => i.name === '番茄'), false);
  const eggAfter = snap.items.find(i => i.name === '鸡蛋');
  assert.equal(eggAfter.quantity, origEggMax - 2);
  assert.equal(snap.shopping.some(s => !s.done && s.name === '番茄'), true);

  // Conflict resilience: if one batch version is stale, the other batch still deducts cleanly
  const spinachDish = page.data.buckets.ready.find(r => r.name === '清炒菠菜');
  assert.ok(spinachDish);
  await page.openCook({ currentTarget: { dataset: { id: spinachDish.id } } });
  const staleRows = page.data.cookRows.map((r, i) => i === 0 ? { ...r, version: 999 } : r);
  page.setData({ cookRows: staleRows });
  const beforeSecond = (await h.api.fetchSnapshot({ force: true })).items.find(i => i.id === staleRows[1].itemId).quantity;
  await page.confirmCook();
  const afterSecond = (await h.api.fetchSnapshot({ force: true })).items.find(i => i.id === staleRows[1].itemId);
  assert.ok(!afterSecond || afterSecond.quantity < beforeSecond);
});
