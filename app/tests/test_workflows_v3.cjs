'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const foodUnits = require('../miniprogram/utils/food-units');
const kitchenMood = require('../miniprogram/utils/kitchen-mood');
const quickParse = require('../miniprogram/utils/quick-parse');
const { matchRecipes } = require('../cloudfunctions/fridgeApi/insights');
const recipesData = require('../cloudfunctions/fridgeApi/recipes.json');

function createHarness() {
  const storage = new Map();
  const toasts = [];
  const navigations = [];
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
    navigateTo: opts => navigations.push(opts),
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
        if (id.includes('utils/kitchen-mood')) return kitchenMood;
        if (id.includes('utils/quick-parse')) return quickParse;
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
    navigations,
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

test('home warm kitchen hero computes greeting, freshness, zone meter, meal hint, and family feed', async () => {
  const kitchenMood = require('../miniprogram/utils/kitchen-mood');
  const eveningMs = Date.parse('2026-12-09T11:30:00Z'); // 19:30 Beijing
  const morningMs = Date.parse('2026-12-09T00:30:00Z'); // 08:30 Beijing

  assert.equal(kitchenMood.getKitchenGreeting(morningMs, { total: 5, urgent: 1, expired: 0 }).period, '早安');
  assert.equal(kitchenMood.getKitchenGreeting(eveningMs, { total: 5, urgent: 2, expired: 0 }).mealLabel, '今晚');

  const sampleItems = [
    { id: '1', name: '番茄', quantity: 3, unit: '个', location: '冷藏', band: 'soon' },
    { id: '2', name: '鸡蛋', quantity: 6, unit: '个', location: '冷藏', band: 'fresh' },
    { id: '3', name: '速冻水饺', quantity: 1, unit: '袋', location: '冷冻', band: 'fresh' },
    { id: '4', name: '土豆', quantity: 2, unit: '个', location: '常温', band: 'week' },
  ];
  const fresh = kitchenMood.computeFreshness(sampleItems);
  assert.equal(fresh.total, 4);
  assert.equal(fresh.chilled, 2);
  assert.equal(fresh.frozen, 1);
  assert.equal(fresh.pantry, 1);
  assert.ok(fresh.score >= 85 && fresh.tone === 'ok');
  assert.equal(fresh.chilledPct + fresh.frozenPct + fresh.pantryPct, 100);

  const hint = kitchenMood.pickMealHint(sampleItems, eveningMs);
  assert.ok(hint);
  assert.equal(hint.name, '西红柿炒鸡蛋');
  assert.equal(hint.badge, '优先清临期');
  assert.match(hint.headline, /今晚试试「西红柿炒鸡蛋」/);

  // Expired batch must not be recommended as ready meal ingredient
  const expiredOnly = [{ id: 'x', name: '番茄', quantity: 2, unit: '个', location: '冷藏', band: 'expired' }];
  assert.equal(kitchenMood.pickMealHint(expiredOnly, eveningMs), null);

  const feed = kitchenMood.formatKitchenFeed([
    { id: 'e1', name: '鲜牛奶', kind: '消耗', quantity: 250, unit: 'mL', actor: '妈妈', createdAt: eveningMs - 30 * 60000 },
  ], eveningMs);
  assert.equal(feed.actor, '妈妈');
  assert.equal(feed.initial, '妈');
  assert.equal(feed.actionText, '消耗了 鲜牛奶 250 mL');
  assert.equal(feed.timeText, '30 分钟前');

  // End-to-end home page in demo mode populates kitchen hero, mealHint, feed, and pickZone toggles filter
  const h = createHarness();
  h.api.enterDemo();
  const homePage = h.loadPage('pages/home/home.js');
  // Inject kitchen-mood into the vm harness by testing via loadPage after checking exports
  await homePage.refresh({ force: true });
  assert.ok(homePage.data.kitchen.total > 0);
  assert.ok(homePage.data.kitchen.chilled >= 1);
  assert.ok(homePage.data.kitchen.frozen >= 1);
  assert.ok(homePage.data.mealHint && homePage.data.mealHint.name);
  assert.ok(homePage.data.kitchenFeed && homePage.data.kitchenFeed.actor);

  homePage.pickZone({ currentTarget: { dataset: { name: '冷冻' } } });
  assert.equal(homePage.data.filter, '冷冻');
  assert.equal(homePage.data.visible.every(i => i.location === '冷冻'), true);
  homePage.pickZone({ currentTarget: { dataset: { name: '冷冻' } } });
  assert.equal(homePage.data.filter, '全部');

  // Freshness progress bar keeps explicit days-left reminders across bands
  const baseDay = Date.parse('2026-12-09T04:00:00Z'); // 2026-12-09 12:00 Beijing
  const expPast = kitchenMood.expiryProgress({ expiry: '2026-12-07', band: 'expired' }, baseDay);
  assert.equal(expPast.text, '已过期 2 天');
  assert.equal(expPast.barTone, 'expired');
  assert.equal(expPast.showBar, true);

  const expToday = kitchenMood.expiryProgress({ expiry: '2026-12-09', band: 'urgent' }, baseDay);
  assert.equal(expToday.text, '今天到期');
  assert.equal(expToday.barTone, 'urgent');

  const expSoon = kitchenMood.expiryProgress({ expiry: '2026-12-11', band: 'soon', source: 'estimate' }, baseDay);
  assert.equal(expSoon.text, '还剩 2 天 · 估算');
  assert.equal(expSoon.barTone, 'soon');
  assert.ok(expSoon.pct > 0 && expSoon.pct < 60);

  const expFresh = kitchenMood.expiryProgress({ expiry: '2026-12-25', band: 'fresh' }, baseDay);
  assert.equal(expFresh.text, '还剩 16 天');
  assert.equal(expFresh.barTone, 'fresh');
  assert.ok(expFresh.pct > 80);

  const expNone = kitchenMood.expiryProgress({ expiry: '' }, baseDay);
  assert.equal(expNone.text, '日期待补');
  assert.equal(expNone.showBar, false);

  // Recipes editorial spotlight + ingredient pills + coveragePct
  const recPage = h.loadPage('pages/recipes/recipes.js');
  await recPage.onShow();
  assert.ok(recPage.data.spotlight);
  assert.ok(recPage.data.spotlight.spotlightLabel);
  assert.ok(Array.isArray(recPage.data.spotlight.matchedPills) && recPage.data.spotlight.matchedPills.length > 0);
  assert.equal(recPage.data.visible[0].coveragePct, 100);

  // Reports health scorecard headline, grade and tone
  const repPage = h.loadPage('pages/reports/reports.js');
  await repPage.refresh();
  assert.ok(repPage.data.ratio);
  assert.ok(repPage.data.ratio.grade);
  assert.ok(repPage.data.ratio.headline);
  assert.equal(repPage.data.ratio.periodLabel, '近 7 天');
});

test('reminders cloud timer trigger config and demo subscribe -> simulate trigger -> cancel lifecycle', async () => {
  // Cloud function config.json declares daily timer trigger alongside subscribeMessage.send openapi permission
  const fnConfig = JSON.parse(fs.readFileSync(path.join(__dirname, '../cloudfunctions/fridgeApi/config.json'), 'utf8'));
  assert.ok(fnConfig.permissions.openapi.includes('subscribeMessage.send'));
  assert.ok(Array.isArray(fnConfig.triggers) && fnConfig.triggers.length >= 1);
  assert.equal(fnConfig.triggers[0].type, 'timer');
  assert.match(fnConfig.triggers[0].config, /^0 0 9,18 \* \* \* \*$/);

  const h = createHarness();
  h.api.enterDemo();
  const page = h.loadPage('pages/reminders/reminders.js');
  await page.onShow();
  assert.equal(page.data.demoMode, true);
  assert.equal(page.data.ready, true);
  assert.equal(page.data.pending, false);
  assert.ok(page.data.expiringCount >= 1);
  assert.equal(page.data.preview.isLive, true);

  // Demo subscribe via consent modal registers pending reminder
  page.subscribe();
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  assert.equal(page.data.pending, true);
  assert.ok(page.data.expiresText);

  // Simulated timer dispatch consumes one-time subscription and opens simulated WeChat notification preview
  page.simulateTrigger();
  assert.equal(page.data.pending, false);
  assert.ok(page.data.demoNotice);
  assert.equal(page.data.demoNotice.title, '冰箱临期食材');
  assert.ok(page.data.demoNotice.batches >= 1);
  assert.match(page.data.lastText, /已提交微信服务通知/);

  page.dismissDemoNotice();
  assert.equal(page.data.demoNotice, null);

  // Resubscribe then cancel cleanly
  page.subscribe();
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  assert.equal(page.data.pending, true);
  await page.cancel();
  assert.equal(page.data.pending, false);
  assert.match(page.data.lastText, /已取消/);
});

test('opened-package shelf-life rules, cloud 3-way merge, and detail/home/today opened workflow', async () => {
  const { createService, POLICY } = require('../cloudfunctions/fridgeApi/service');
  const nowMs = Date.parse('2026-12-14T04:00:00Z'); // 2026-12-14 12:00 Beijing

  // 1. Rules: pantry milk & oyster sauce shorten expiry and suggest moving to 冷藏
  const milkSug = foodUnits.openedShelfSuggestion('伊利纯牛奶250mL', '常温', '2027-06-01', nowMs);
  assert.equal(milkSug.days, 3);
  assert.equal(milkSug.targetLocation, '冷藏');
  assert.equal(milkSug.suggestMoveToChilled, true);
  assert.equal(milkSug.suggestedExpiry, '2026-12-17');
  assert.equal(milkSug.shortened, true);

  const oysterSug = foodUnits.openedShelfSuggestion('海天上等蚝油520g', '常温', '2027-10-01', nowMs);
  assert.equal(oysterSug.days, 30);
  assert.equal(oysterSug.targetLocation, '冷藏');
  assert.equal(oysterSug.suggestMoveToChilled, true);

  // Never extends past an already-earlier expiry date
  const tightSug = foodUnits.openedShelfSuggestion('鲜牛奶', '冷藏', '2026-12-15', nowMs);
  assert.equal(tightSug.keepOriginalEarlier, true);
  assert.equal(tightSug.suggestedExpiry, '2026-12-15');
  assert.equal(tightSug.shortened, false);

  // Frozen dumplings keep 冷冻 and tighten to 14 days
  const frozenSug = foodUnits.openedShelfSuggestion('三全水饺500g', '冷冻', '2027-05-01', nowMs);
  assert.equal(frozenSug.days, 14);
  assert.equal(frozenSug.targetLocation, '冷冻');
  assert.equal(frozenSug.suggestMoveToChilled, false);

  assert.equal(foodUnits.formatOpenedDays('2026-12-14', nowMs), '今天开封');
  assert.equal(foodUnits.formatOpenedDays('2026-12-13', nowMs), '昨天开封');
  assert.equal(foodUnits.formatOpenedDays('2026-12-11', nowMs), '已开封 3 天');

  // 2. Cloud service: openedAt validation, todoList passthrough, and disjoint 3-way merge
  const docs = new Map();
  const memStore = {
    transaction: async fn => fn({
      get: async (c, id) => { const v = docs.get(c + '/' + id); return v ? structuredClone(v) : null; },
      put: async (c, id, val) => { docs.set(c + '/' + id, structuredClone(val)); },
      remove: async (c, id) => { docs.delete(c + '/' + id); },
    }),
  };
  let seq = 0;
  const svc = createService(memStore, { clock: () => nowMs, logger: false });
  const call = (who, action, data = {}) => svc({ action, data, key: nowMs + '-' + (++seq) }, { appid: 'app', openid: who });
  await call('u1', 'login', { policyVersion: POLICY });
  await call('u1', 'home.create', { name: '小满家' });
  const added = await call('u1', 'item.add', {
    items: [{ name: '纯牛奶', quantity: 1, unit: '盒', location: '常温', expiry: '2027-03-01', source: 'label' }],
  });
  const itemId = added.data.ids[0];

  // Invalid openedAt date rejected
  const badRes = await call('u1', 'item.update', {
    id: itemId, version: 1, name: '纯牛奶', unit: '盒', location: '冷藏', expiry: '2026-12-17', source: 'estimate', openedAt: '2026-99-99',
  });
  assert.equal(badRes.ok, false);
  assert.equal(badRes.error.code, 'INVALID');

  // Member 1 renames item (v1 -> v2), while Member 2 concurrently marks openedAt based on v1 -> 3-way auto-merge!
  const r1 = await call('u1', 'item.update', {
    id: itemId, version: 1, name: '纯牛奶(大盒)', unit: '盒', location: '常温', expiry: '2027-03-01', source: 'label',
  });
  assert.equal(r1.ok, true);
  const r2 = await call('u1', 'item.update', {
    id: itemId,
    version: 1,
    base: { name: '纯牛奶', unit: '盒', location: '常温', expiry: '2027-03-01', source: 'label', openedAt: '' },
    name: '纯牛奶', unit: '盒', location: '冷藏', expiry: '2026-12-16', source: 'estimate', openedAt: '2026-12-14',
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.data.merged, true);

  const got = await call('u1', 'item.get', { id: itemId });
  assert.equal(got.data.item.name, '纯牛奶(大盒)');
  assert.equal(got.data.item.location, '冷藏');
  assert.equal(got.data.item.expiry, '2026-12-16');
  assert.equal(got.data.item.openedAt, '2026-12-14');

  const todos = await call('u1', 'todo.list');
  assert.equal(todos.data.soon.find(i => i.id === itemId).openedAt, '2026-12-14');

  // Clearing openedAt removes the field cleanly
  const r3 = await call('u1', 'item.update', {
    id: itemId, version: got.data.item.version, name: '纯牛奶(大盒)', unit: '盒', location: '冷藏', expiry: '2026-12-16', source: 'estimate', openedAt: '',
  });
  assert.equal(r3.ok, true);
  assert.equal((await call('u1', 'item.get', { id: itemId })).data.item.openedAt, undefined);

  // 3. End-to-end detail & home pages in demo mode
  const h = createHarness();
  h.api.enterDemo();

  const homePage = h.loadPage('pages/home/home.js');
  await homePage.refresh({ force: true });
  const seedMilk = homePage.data.items.find(i => i.id === 'd-milk');
  assert.ok(seedMilk && seedMilk.openedAt);

  // Add an unopened pantry oyster sauce, open detail, mark opened -> moves to 冷藏 & shortens expiry, then unmark
  const addRes = await h.api.write('item.add', {
    items: [{ name: '海天上等蚝油520g', quantity: 1, unit: '瓶', location: '常温', expiry: foodUnits.addDaysIso(240), source: 'label' }],
  });
  const sauceId = addRes.ids[0];
  const detailPage = h.loadPage('pages/detail/detail.js');
  detailPage.onLoad({ id: sauceId });
  await detailPage.refresh();
  assert.equal(Boolean(detailPage.data.item.openedAt), false);

  detailPage.openMarkOpened();
  assert.ok(detailPage.data.openSheet);
  assert.equal(detailPage.data.openSheet.suggestMoveToChilled, true);
  assert.equal(detailPage.data.openSheet.location, '冷藏');
  assert.equal(detailPage.data.openSheet.days, 30);

  await detailPage.confirmOpen();
  assert.equal(detailPage.data.openSheet, null);
  assert.ok(detailPage.data.item.openedAt);
  assert.equal(detailPage.data.item.location, '冷藏');
  assert.equal(detailPage.data.openedDaysText, '今天开封');

  detailPage.unmarkOpened();
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  assert.equal(Boolean(detailPage.data.item.openedAt), false);
});

test('quick-parse.js accurately parses Chinese spoken groceries, run-on streams, protected names, dates, opened states, and rejects chatter', () => {
  const quickParse = require('../miniprogram/utils/quick-parse');
  const nowMs = Date.parse('2026-12-14T12:00:00+08:00');

  // 1. Zero-punctuation run-on stream with protected name + colloquial measures
  const r1 = quickParse.parseSpokenGroceries('买了两个西红柿三个土豆半斤五花肉一打鸡蛋两袋速冻水饺放冷冻', { nowMs });
  assert.deepEqual(r1.items.map(i => [i.name, i.quantity, i.unit, i.location]), [
    ['西红柿', 2, '个', '冷藏'],
    ['土豆', 3, '个', '常温'],
    ['五花肉', 0.5, '斤', '冷冻'],
    ['鸡蛋', 12, '个', '冷藏'],
    ['速冻水饺', 2, '袋', '冷冻'],
  ]);

  // 2. Inline spec + run-on + container count
  const r2 = quickParse.parseSpokenGroceries('一瓶海天金标生抽500mL放常温两盒鲜牛奶', { nowMs });
  assert.deepEqual(r2.items.map(i => [i.name, i.quantity, i.unit, i.location]), [
    ['海天金标生抽500mL', 1, '瓶', '常温'],
    ['鲜牛奶', 2, '盒', '冷藏'],
  ]);

  // 3. Protected number-bearing foods, brands, 和牛 guard, 有机 guard, leading decimal safety
  const r3 = quickParse.parseSpokenGroceries(
    '1.5kg苹果，一罐六个核桃放常温，半斤四季豆，三两八爪鱼，两袋三只松鼠坚果，两盒和牛牛肉卷放冷冻，一袋有机西蓝花',
    { nowMs }
  );
  assert.deepEqual(r3.items.map(i => [i.name, i.quantity, i.unit, i.location]), [
    ['苹果', 1.5, 'kg', '冷藏'],
    ['六个核桃', 1, '罐', '常温'],
    ['四季豆', 0.5, '斤', '冷藏'],
    ['八爪鱼', 150, 'g', '冷冻'],
    ['三只松鼠坚果', 2, '袋', '常温'],
    ['和牛牛肉卷', 2, '盒', '冷冻'],
    ['有机西蓝花', 1, '袋', '冷藏'],
  ]);

  // 4. Comma-separated trailing modifiers, batch location, pre-name expiry, half-month, opened state
  const r4 = quickParse.parseSpokenGroceries(
    '半盒纯牛奶，刚开封的，一罐果酱半个月后到期，下个月5号到期的一盒奶酪，两盒酸奶1月8号到期',
    { nowMs }
  );
  assert.deepEqual(r4.items.map(i => [i.name, i.quantity, i.unit, i.location, i.expiry, Boolean(i.openedAt)]), [
    ['纯牛奶', 0.5, '盒', '冷藏', '2026-12-17', true],
    ['果酱', 1, '罐', '冷藏', '2026-12-29', false],
    ['奶酪', 1, '盒', '冷藏', '2027-01-05', false],
    ['酸奶', 2, '盒', '冷藏', '2027-01-08', false],
  ]);

  const r5 = quickParse.parseSpokenGroceries('两袋水饺，一斤牛肉卷，半斤虾仁，全放冷冻', { nowMs });
  assert.deepEqual(r5.items.map(i => [i.name, i.location]), [
    ['水饺', '冷冻'],
    ['牛肉卷', '冷冻'],
    ['虾仁', '冷冻'],
  ]);

  // 5. Non-food chatter & questions yield 0 false positives
  for (const noise of ['你好', '今天天气真好啊', '帮我看看冰箱里有什么菜', '嗯呃算了清空吧不用了', '今天晚上做什么菜比较好呢，帮我想想']) {
    const res = quickParse.parseSpokenGroceries(noise, { nowMs });
    assert.equal(res.items.length, 0, `expected 0 items for chatter: ${noise}`);
  }
});

test('voice quick-add flow: media -> add?voice=1 auto-opens, previews, fills rows with openedAt, and saves cleanly', async () => {
  const h = createHarness();
  h.api.enterDemo();

  // media quickVoice() routes to /pages/add/add?voice=1
  const mediaPage = h.loadPage('pages/media/media.js');
  mediaPage.quickVoice();
  assert.equal(h.navigations[h.navigations.length - 1].url, '/pages/add/add?voice=1');

  // add page auto-opens voice panel on ?voice=1
  const addPage = h.loadPage('pages/add/add.js');
  addPage.onLoad({ voice: '1' });
  await addPage.onShow();
  assert.equal(addPage.data.voiceOpen, true);
  assert.equal(addPage.data.voiceFocus, true);

  // Tap spoken sample #2 ("开封 + 到期日") -> live preview populates 3 items
  addPage.useVoiceSample({ currentTarget: { dataset: { index: 2 } } });
  assert.equal(addPage.data.voicePreview.length, 3);
  assert.equal(addPage.data.voicePreview[0].name, '纯牛奶');
  assert.equal(addPage.data.voicePreview[0].quantity, 0.5);
  assert.equal(addPage.data.voicePreview[0].unit, '盒');
  assert.equal(addPage.data.voicePreview[0].location, '冷藏');
  assert.ok(addPage.data.voicePreview[0].openedAt);

  // Apply voice text -> replaces initial blank row with 3 ready rows & closes panel
  addPage.applyVoiceText();
  assert.equal(addPage.data.voiceOpen, false);
  assert.equal(addPage.data.rows.length, 3);
  assert.equal(addPage.data.rowSummary.missing, 0);
  assert.ok(addPage.data.rows[0].openedAt);

  // Verify draft preserves openedAt without internal _ui
  const draft = h.storage.get('add-draft-v2');
  assert.ok(draft && draft.rows.length === 3);
  assert.ok(draft.rows[0].openedAt);
  assert.equal(draft.rows[0]._ui, undefined);

  // Save to inventory and verify openedAt persisted on 纯牛奶
  await addPage.save();
  const snap = await h.api.call('snapshot', {});
  const addedMilk = snap.items.find(i => i.name === '纯牛奶' && i.quantity === 0.5);
  const addedSalmon = snap.items.find(i => i.name === '三文鱼' && i.quantity === 2);
  assert.ok(addedMilk, 'voice-added opened milk should exist in inventory');
  assert.ok(addedMilk.openedAt, 'openedAt should persist through add.save()');
  assert.equal(addedMilk.location, '冷藏');
  assert.ok(addedSalmon, 'voice-added salmon should exist in inventory');
  assert.ok(addedSalmon.expiry, 'relative expiry should persist through add.save()');
});

test('decluttered UI flows: home add/tools sheets, add mode switcher + ?scan=1, and recipes collapsible exclude', async () => {
  const h = createHarness();
  h.api.enterDemo();

  // 1. Home unified Add Sheet & More Tools Sheet
  const home = h.loadPage('pages/home/home.js');
  await home.refresh({ force: true });
  home.openAddSheet();
  assert.equal(home.data.addSheetOpen, true);
  assert.equal(home.data.toolsSheetOpen, false);
  home.pickAddMode({ currentTarget: { dataset: { mode: 'voice' } } });
  assert.equal(home.data.addSheetOpen, false);
  assert.equal(h.navigations.at(-1).url, '/pages/add/add?voice=1');

  home.openAddSheet();
  home.pickAddMode({ currentTarget: { dataset: { mode: 'barcode' } } });
  assert.equal(h.navigations.at(-1).url, '/pages/add/add?scan=1');

  home.openToolsSheet();
  assert.equal(home.data.toolsSheetOpen, true);
  home.pickTool({ currentTarget: { dataset: { tool: 'reconcile' } } });
  assert.equal(home.data.toolsSheetOpen, false);
  assert.equal(h.navigations.at(-1).url, '/pages/reconcile/reconcile');

  // 2. Add page 2-mode switcher & ?scan=1 auto-scan
  const addPage = h.loadPage('pages/add/add.js');
  addPage.onLoad({ scan: '1' });
  await addPage.onShow();
  assert.equal(addPage.data.rows.some(r => r.barcode), true, '?scan=1 should trigger barcode lookup after auth loads');

  addPage.switchAddMode({ currentTarget: { dataset: { mode: 'voice' } } });
  assert.equal(addPage.data.voiceOpen, true);
  addPage.switchAddMode({ currentTarget: { dataset: { mode: 'manual' } } });
  assert.equal(addPage.data.voiceOpen, false);

  // 3. Recipes collapsible exclude panel starts closed and toggles smoothly
  const recipes = h.loadPage('pages/recipes/recipes.js');
  await recipes.onShow();
  assert.equal(recipes.data.excludeOpen, false);
  recipes.toggleExcludePanel();
  assert.equal(recipes.data.excludeOpen, true);
  recipes.toggleExcludePanel();
  assert.equal(recipes.data.excludeOpen, false);
});



