'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { createService, POLICY } = require('../cloudfunctions/fridgeApi/service');
const { createStore, isRetryableTxError } = require('../cloudfunctions/fridgeApi/store');
const { createVision, CONSENT } = require('../cloudfunctions/fridgeApi/glm-vision');
const foodUnits = require('../miniprogram/utils/food-units');

class InstrumentedStore {
  constructor(withRead = true) {
    this.data = new Map();
    this.tail = Promise.resolve();
    this.txCount = 0;
    this.readCount = 0;
    this.userPuts = 0;
    this.metaTouches = 0;
    if (withRead) {
      this.read = async (c, id) => {
        this.readCount++;
        if (c === 'fridge_meta') this.metaTouches++;
        return structuredClone(this.data.get(c + '/' + id) || null);
      };
    }
  }
  transaction(run) {
    const task = this.tail.then(async () => {
      this.txCount++;
      const draft = structuredClone(this.data);
      let userPutsInTx = 0;
      const result = await run({
        get: async (c, id) => {
          if (c === 'fridge_meta') this.metaTouches++;
          return structuredClone(draft.get(c + '/' + id) || null);
        },
        put: async (c, id, data) => {
          if (c === 'fridge_users') userPutsInTx++;
          if (c === 'fridge_meta') this.metaTouches++;
          draft.set(c + '/' + id, structuredClone(data));
        },
        remove: async (c, id) => draft.delete(c + '/' + id),
      });
      this.data = draft;
      this.userPuts += userPutsInTx;
      return result;
    });
    this.tail = task.catch(() => {});
    return task;
  }
}

function setup({ withRead = true } = {}) {
  const store = new InstrumentedStore(withRead);
  let now = Date.parse('2026-10-13T04:00:00Z');
  let serial = 0;
  const service = createService(store, { clock: () => now, logger: false });
  const request = (who, action, data = {}, key = now + '-' + (++serial)) =>
    service({ action, data, key }, { appid: 'test-app', openid: who });
  const ok = async (...args) => {
    const res = await request(...args);
    assert.equal(res.ok, true, JSON.stringify(res));
    return res.data;
  };
  const joinFamily = async (members = [['mom', '妈妈'], ['dad', '爸爸']]) => {
    const [ownerId, ownerName] = members[0];
    await ok(ownerId, 'login', { policyVersion: POLICY });
    await ok(ownerId, 'profile.update', { name: ownerName });
    await ok(ownerId, 'home.create', { name: '测试之家' });
    const snap = await ok(ownerId, 'snapshot');
    for (const [id, name] of members.slice(1)) {
      await ok(id, 'login', { policyVersion: POLICY });
      await ok(id, 'profile.update', { name });
      await ok(id, 'home.join', { invite: snap.home.invite });
    }
    return snap.home;
  };
  return { store, service, request, ok, joinFamily, advance: ms => { now += ms; }, now: () => now };
}

function loadPage(relPath, apiMock, wxOverrides = {}) {
  const full = path.join(__dirname, '..', 'miniprogram', relPath);
  const src = fs.readFileSync(full, 'utf8');
  let captured = null;
  const toasts = [];
  const modals = [];
  let navigatedBack = 0;
  const storage = new Map();
  const wx = {
    showToast: opts => toasts.push(opts),
    showModal: opts => {
      modals.push(opts);
      if (opts && typeof opts.success === 'function') opts.success({ confirm: true });
    },
    navigateBack: () => { navigatedBack++; },
    navigateTo: () => {},
    switchTab: () => {},
    reLaunch: () => {},
    stopPullDownRefresh: () => {},
    getStorageSync: k => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: k => storage.delete(k),
    ...wxOverrides,
  };
  const sandbox = {
    Page: def => { captured = def; },
    wx,
    getApp: () => ({ globalData: { session: null } }),
    require: id => {
      if (id.endsWith('/utils/api') || id === '../../utils/api') return apiMock;
      if (id.endsWith('/utils/food-units') || id === '../../utils/food-units') return foodUnits;
      return {};
    },
    Date, Math, Number, String, Boolean, Array, Object, Map, Set, JSON, Error, Promise,
    encodeURIComponent, parseInt, parseFloat, isNaN, isFinite,
  };
  vm.runInNewContext(src, sandbox, { filename: full });
  const page = Object.assign({}, captured);
  page.data = structuredClone(captured.data);
  page.setData = function (patch) {
    for (const [k, v] of Object.entries(patch || {})) {
      if (k.includes('.')) {
        const parts = k.split('.');
        let cur = page.data;
        for (let i = 0; i < parts.length - 1; i++) {
          if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
          cur = cur[parts[i]];
        }
        cur[parts[parts.length - 1]] = JSON.parse(JSON.stringify(v));
      } else {
        page.data[k] = v === undefined ? undefined : JSON.parse(JSON.stringify(v));
      }
    }
  };
  return { page, toasts, modals, get navigatedBack() { return navigatedBack; }, storage };
}

function makeApiMock(handlers = {}) {
  const calls = [];
  const writes = [];
  const api = {
    call: async (action, data) => {
      calls.push({ action, data: data === undefined ? undefined : JSON.parse(JSON.stringify(data)) });
      if (handlers.call) return handlers.call(action, data);
      return {};
    },
    write: async (action, data) => {
      writes.push({ action, data: data === undefined ? undefined : JSON.parse(JSON.stringify(data)) });
      if (handlers.write) return handlers.write(action, data);
      return { ok: true };
    },
    ensure: async () => true,
    current: () => ({ user: { id: 'u1', homeId: 'h1' } }),
    decorate: item => ({ ...item, label: item.band || 'fresh' }),
    message: (page, err) => page.setData({ error: err.message }),
    load: async (page, cb) => {
      if (page.data.loading || page.data.busy) return;
      page.setData({ loading: true, error: '' });
      try { await cb({ user: { id: 'u1', homeId: 'h1' } }); }
      catch (err) { page.setData({ error: err.message }); }
      finally { page.setData({ loading: false }); }
    },
    run: async (page, cb) => {
      if (page.data.busy || page.data.loading) return;
      page.setData({ busy: true, error: '' });
      try { await cb(); }
      catch (err) { page.setData({ error: err.message }); }
      finally { page.setData({ busy: false }); }
    },
  };
  return { api, calls, writes };
}

// ---------------------------------------------------------------------------
// 1. store.js retry & lock-free read
// ---------------------------------------------------------------------------
test('store retries transient WriteConflict errors with exponential backoff and succeeds', async () => {
  const delays = [];
  let attempts = 0;
  const db = {
    runTransaction: async fn => {
      attempts++;
      if (attempts === 1) throw Object.assign(new Error('WriteConflict'), { code: 112 });
      if (attempts === 2) throw Object.assign(new Error('tx conflict'), { errCode: 'DATABASE_TRANSACTION_CONFLICT' });
      return fn({ collection: () => ({ doc: () => ({ get: async () => ({ data: { v: 9 } }), set: async () => {}, remove: async () => {} }) }) });
    },
  };
  const store = createStore(db, {
    maxRetries: 3,
    baseDelayMs: 25,
    random: () => 0.5,
    sleep: async ms => delays.push(ms),
  });
  const res = await store.transaction(async tx => (await tx.get('fridge_homes', 'h1')).v);
  assert.equal(res, 9);
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [38, 63]); // 25*1+13, 25*2+13
});

test('store never retries business errors and stops after maxRetries on persistent WriteConflict', async () => {
  let bizAttempts = 0;
  const bizStore = createStore({
    runTransaction: async () => {
      bizAttempts++;
      throw Object.assign(new Error('stale'), { code: 'CONFLICT' });
    },
  }, { maxRetries: 3, sleep: async () => {} });
  await assert.rejects(() => bizStore.transaction(async () => {}), { code: 'CONFLICT' });
  assert.equal(bizAttempts, 1);

  assert.equal(isRetryableTxError({ code: 'INVALID' }), false);
  assert.equal(isRetryableTxError({ public: true, message: 'WriteConflict' }), false);
  assert.equal(isRetryableTxError({ errorLabels: ['TransientTransactionError'] }), true);

  let conflictAttempts = 0;
  const alwaysBusy = createStore({
    runTransaction: async () => {
      conflictAttempts++;
      throw new Error('aborted due to lock timeout');
    },
  }, { maxRetries: 2, baseDelayMs: 0, sleep: async () => {} });
  await assert.rejects(() => alwaysBusy.transaction(async () => {}), /lock timeout/);
  assert.equal(conflictAttempts, 3);
});

test('store.read bypasses runTransaction and normalizes object or array responses', async () => {
  let txCalls = 0;
  const db = {
    collection: c => ({
      doc: id => ({
        get: async () => ({
          data: id === 'arr' ? [{ id: 'arr', c }] : id === 'missing' ? [] : { id, c },
        }),
      }),
    }),
    runTransaction: async () => { txCalls++; },
  };
  const store = createStore(db);
  assert.deepEqual(await store.read('fridge_users', 'u1'), { id: 'u1', c: 'fridge_users' });
  assert.deepEqual(await store.read('fridge_homes', 'arr'), { id: 'arr', c: 'fridge_homes' });
  assert.equal(await store.read('fridge_homes', 'missing'), null);
  assert.equal(txCalls, 0);
});

// ---------------------------------------------------------------------------
// 2. service.js lock-free read path & read rate limit
// ---------------------------------------------------------------------------
test('pure read actions use store.read with zero user writes while enforcing 100/min limit', async () => {
  const f = setup({ withRead: true });
  await f.joinFamily([['mom', '妈妈']]);
  const { ids } = await f.ok('mom', 'item.add', {
    items: [{ name: '牛奶', quantity: 2, unit: '盒', location: '冷藏', expiry: '2026-10-20', source: 'label' }],
  });
  const txBefore = f.store.txCount;
  const putsBefore = f.store.userPuts;

  await f.ok('mom', 'session');
  await f.ok('mom', 'snapshot');
  await f.ok('mom', 'item.get', { id: ids[0] });
  await f.ok('mom', 'todo.list');
  await f.ok('mom', 'recipe.list');
  await f.ok('mom', 'report.summary');
  await f.ok('mom', 'alias.list');
  await f.ok('mom', 'account.export');
  const rec = await f.ok('mom', 'inventory.reconcile', { items: [{ name: '牛奶', unit: '盒', quantity: 1 }] });
  assert.equal(rec.groups[0].batches[0].version, 1);

  assert.equal(f.store.txCount, txBefore, 'pure reads must not start write transactions');
  assert.equal(f.store.userPuts, putsBefore, 'pure reads must not write fridge_users');
  assert.ok(f.store.readCount >= 9);

  // joinFamily executed 1 snapshot + 9 reads above = 10 reads in this 60s window; 90 more succeed, the 101st is RATE_LIMITED.
  for (let i = 0; i < 90; i++) await f.ok('mom', 'session');
  const blocked = await f.request('mom', 'session');
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error.code, 'RATE_LIMITED');

  // After 60 seconds the window resets.
  f.advance(60000);
  await f.ok('mom', 'session');
});

test('pure reads still perform zero fridge_users writes on legacy stores without store.read', async () => {
  const f = setup({ withRead: false });
  await f.joinFamily([['mom', '妈妈']]);
  const putsBefore = f.store.userPuts;
  await f.ok('mom', 'snapshot');
  await f.ok('mom', 'todo.list');
  assert.equal(f.store.userPuts, putsBefore);
});

// ---------------------------------------------------------------------------
// 3. High-concurrency item.change & enriched CONFLICT / NOT_FOUND payloads
// ---------------------------------------------------------------------------
test('20-way concurrent consume never overdraws and returns actor/latest on CONFLICT', async () => {
  const members = Array.from({ length: 5 }, (_, i) => ['u' + i, '成员' + i]);
  const f = setup();
  const home = await f.joinFamily(members);
  const { ids } = await f.ok('u0', 'item.add', {
    items: [{ name: '鸡蛋', quantity: 10, unit: '个', location: '冷藏', expiry: '2026-10-25', source: 'label' }],
  });
  const id = ids[0];

  const results = await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      f.request('u' + (i % 5), 'item.change', { id, version: 1, kind: '消耗', quantity: 3 })
    )
  );
  const succeeded = results.filter(r => r.ok);
  const failed = results.filter(r => !r.ok);
  assert.equal(succeeded.length, 1);
  assert.equal(failed.length, 19);

  const sampleErr = failed[0].error;
  assert.equal(sampleErr.code, 'CONFLICT');
  assert.equal(sampleErr.latest.quantity, 7);
  assert.equal(sampleErr.latest.version, 2);
  assert.equal(sampleErr.lastEvent.kind, '消耗');
  assert.equal(sampleErr.lastEvent.quantity, 3);
  assert.match(sampleErr.message, /成员\d/);
  assert.equal(JSON.stringify(sampleErr).includes(home.invite), false);
  assert.equal(JSON.stringify(sampleErr).includes('openid'), false);

  // Deplete completely and verify NOT_FOUND includes lastEvent naming who finished it.
  await f.ok('u1', 'item.change', { id, version: 2, kind: '消耗', quantity: 7 });
  const gone = await f.request('u2', 'item.change', { id, version: 2, kind: '消耗', quantity: 1 });
  assert.equal(gone.ok, false);
  assert.equal(gone.error.code, 'NOT_FOUND');
  assert.equal(gone.error.lastEvent.actor, '成员1');
  assert.match(gone.error.message, /成员1/);
});

// ---------------------------------------------------------------------------
// 4. Field-level 3-way merge on item.update
// ---------------------------------------------------------------------------
test('item.update 3-way merges disjoint edits, deduplicates identical edits, and flags same-field conflicts', async () => {
  const f = setup();
  await f.joinFamily([['mom', '妈妈'], ['dad', '爸爸']]);
  const base = { name: '鲜牛奶', unit: '盒', location: '冷藏', expiry: '2026-10-20', source: 'label' };
  const { ids } = await f.ok('mom', 'item.add', { items: [{ ...base, quantity: 4 }] });
  const id = ids[0];

  // Mom moves milk to 冷冻 (v1 -> v2).
  await f.ok('mom', 'item.update', { ...base, location: '冷冻', id, version: 1, base });

  // Dad edits expiry using stale version 1 and the original base -> auto-merges!
  const merged = await f.ok('dad', 'item.update', { ...base, expiry: '2026-10-30', id, version: 1, base });
  assert.equal(merged.merged, true);
  assert.deepEqual(merged.mergedFields, ['expiry']);

  const afterMerge = await f.ok('mom', 'item.get', { id });
  assert.equal(afterMerge.item.location, '冷冻');
  assert.equal(afterMerge.item.expiry, '2026-10-30');
  assert.equal(afterMerge.item.version, 3);

  // Dad consumes 1 (v3 -> v4) while Mom edits unit with stale v3 -> merges cleanly, preserving quantity 3.
  const baseV3 = { ...base, location: '冷冻', expiry: '2026-10-30' };
  await f.ok('dad', 'item.change', { id, version: 3, kind: '消耗', quantity: 1 });
  const unitMerged = await f.ok('mom', 'item.update', { ...baseV3, unit: '瓶', id, version: 3, base: baseV3 });
  assert.equal(unitMerged.merged, true);
  const afterQtyMerge = await f.ok('dad', 'item.get', { id });
  assert.equal(afterQtyMerge.item.quantity, 3);
  assert.equal(afterQtyMerge.item.unit, '瓶');
  assert.equal(afterQtyMerge.item.version, 5);

  // Overlapping conflict on the same field (expiry).
  const baseV5 = { ...baseV3, unit: '瓶' };
  await f.ok('mom', 'item.update', { ...baseV5, expiry: '2026-11-01', id, version: 5, base: baseV5 });
  const conflict = await f.request('dad', 'item.update', { ...baseV5, expiry: '2026-11-05', id, version: 5, base: baseV5 });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.error.code, 'CONFLICT');
  assert.deepEqual(conflict.error.conflictFields, ['expiry']);
  assert.equal(conflict.error.latest.expiry, '2026-11-01');
  assert.equal(conflict.error.lastEvent.actor, '妈妈');

  // Same target value made concurrently merges as a no-op without bumping version.
  const sameEdit = await f.ok('dad', 'item.update', { ...baseV5, expiry: '2026-11-01', id, version: 5, base: baseV5 });
  assert.equal(sameEdit.merged, true);
  assert.equal((await f.ok('mom', 'item.get', { id })).item.version, 6);

  // Without base, stale version is strictly rejected.
  const noBase = await f.request('dad', 'item.update', { ...baseV5, name: '纯牛奶', id, version: 5 });
  assert.equal(noBase.ok, false);
  assert.equal(noBase.error.code, 'CONFLICT');
});

// ---------------------------------------------------------------------------
// 5. shopping.add atomic deduplication & shopping CONFLICT payload
// ---------------------------------------------------------------------------
test('concurrent shopping.add deduplicates identical active names and shopping.set returns latest on CONFLICT', async () => {
  const f = setup();
  await f.joinFamily([['mom', '妈妈'], ['dad', '爸爸']]);
  const res = await Promise.all([
    f.ok('mom', 'shopping.add', { name: '鲜牛奶' }),
    f.ok('dad', 'shopping.add', { name: ' 鲜牛奶 ' }),
    f.ok('mom', 'shopping.add', { name: '鲜牛奶' }),
    f.ok('dad', 'shopping.add', { name: '鲜牛奶' }),
  ]);
  assert.equal(res.filter(r => !r.duplicate).length, 1);
  assert.equal(res.filter(r => r.duplicate).length, 3);

  const snap = await f.ok('mom', 'snapshot');
  assert.equal(snap.shopping.length, 1);
  const row = snap.shopping[0];

  await f.ok('mom', 'shopping.set', { id: row.id, version: 1, done: true });
  const stale = await f.request('dad', 'shopping.set', { id: row.id, version: 1, done: true });
  assert.equal(stale.ok, false);
  assert.equal(stale.error.code, 'CONFLICT');
  assert.deepEqual(stale.error.latest, { id: row.id, name: '鲜牛奶', done: true, version: 2 });

  // Once marked done, re-adding creates a fresh active row.
  const again = await f.ok('dad', 'shopping.add', { name: '鲜牛奶' });
  assert.equal(again.duplicate, undefined);
  assert.equal((await f.ok('dad', 'snapshot')).shopping.length, 2);
});

// ---------------------------------------------------------------------------
// 6. glm-vision optional global daily quota circuit breaker
// ---------------------------------------------------------------------------
test('glm-vision enforces optional GLM_DAILY_GLOBAL_LIMIT across users and skips fridge_meta when unset', async () => {
  const tinyPng = Buffer.from(
    '89504e470d0a1a0a0000000049454e44ae426082',
    'hex'
  ).toString('base64');
  const fakeReq = async () => ({
    ok: true,
    status: 200,
    body: [Buffer.from(JSON.stringify({ choices: [{ message: { content: '{"candidates":[{"name":"番茄"}]}' } }] }))],
  });

  // Unset env -> never touches fridge_meta
  const f1 = setup();
  await f1.joinFamily([['u1', '一']]);
  const vOff = createVision({
    store: f1.store,
    service: f1.service,
    env: { GLM_VISION_READY: 'true', ZHIPU_API_KEY: 'test-key' },
    request: fakeReq,
    clock: f1.now,
  });
  const okOff = await vOff({ action: 'vision.recognize', data: { kind: 'photo', consentVersion: CONSENT, imageBase64: tinyPng } }, { appid: 'test-app', openid: 'u1' });
  assert.equal(okOff.ok, true);
  assert.equal(f1.store.metaTouches, 0);

  // Set limit = 2 -> 3 distinct users hit circuit breaker on 3rd request; resets next day
  const f2 = setup();
  await f2.joinFamily([['u1', '一'], ['u2', '二'], ['u3', '三']]);
  const vOn = createVision({
    store: f2.store,
    service: f2.service,
    env: { GLM_VISION_READY: 'true', ZHIPU_API_KEY: 'test-key', GLM_DAILY_GLOBAL_LIMIT: '2' },
    request: fakeReq,
    clock: f2.now,
  });
  const callAs = openid => vOn(
    { action: 'vision.recognize', data: { kind: 'photo', consentVersion: CONSENT, imageBase64: tinyPng } },
    { appid: 'test-app', openid }
  );
  const burst = await Promise.all([callAs('u1'), callAs('u2'), callAs('u3')]);
  assert.equal(burst.filter(r => r.ok).length, 2);
  const rejected = burst.find(r => !r.ok);
  assert.equal(rejected.error.code, 'RATE_LIMIT');
  assert.match(rejected.error.message, /总次数/);

  f2.advance(24 * 3600000);
  assert.equal((await callAs('u3')).ok, true);
});

// ---------------------------------------------------------------------------
// 7. Mini Program client conflict recovery tests
// ---------------------------------------------------------------------------
test('api.call preserves latest, lastEvent, and conflictFields on thrown Error', async () => {
  const apiPath = path.join(__dirname, '..', 'miniprogram', 'utils', 'api.js');
  const src = fs.readFileSync(apiPath, 'utf8');
  const mod = { exports: {} };
  vm.runInNewContext(src, {
    module: mod,
    exports: mod.exports,
    require: () => ({ cloudEnv: 'env-1', functionName: 'fridgeApi', policyVersion: POLICY }),
    wx: {
      cloud: {
        callFunction: async () => ({
          result: {
            ok: false,
            error: {
              code: 'CONFLICT',
              message: '「妈妈」刚刚消耗了 1 个',
              latest: { id: 'i1', quantity: 4, version: 2 },
              lastEvent: { actor: '妈妈', kind: '消耗', quantity: 1, unit: '个', createdAt: 1 },
              conflictFields: ['expiry'],
            },
          },
        }),
      },
      stopPullDownRefresh: () => {},
      reLaunch: () => {},
      getStorageSync: () => '',
      setStorageSync: () => {},
      removeStorageSync: () => {},
    },
    getApp: () => ({ globalData: { session: null } }),
    Error, Date, Math, JSON, Array, Object, String,
  }, { filename: apiPath });

  await assert.rejects(
    () => mod.exports.call('item.change', {}),
    err => err.code === 'CONFLICT'
      && err.latest.version === 2
      && err.lastEvent.actor === '妈妈'
      && err.conflictFields[0] === 'expiry'
  );
});

test('home confirmConsume refreshes target in-place on CONFLICT and closes on NOT_FOUND', async () => {
  let snapQty = 4;
  let snapVer = 2;
  let failCode = 'CONFLICT';
  const { api } = makeApiMock({
    call: async action => {
      if (action === 'snapshot') {
        return {
          home: { id: 'h1', name: '家' },
          items: snapQty > 0 ? [{ id: 'i1', name: '鸡蛋', quantity: snapQty, unit: '个', location: '冷藏', band: 'fresh', expiry: '2026-10-25', version: snapVer }] : [],
          shopping: [],
        };
      }
      return {};
    },
    write: async () => {
      if (failCode === 'CONFLICT') {
        throw Object.assign(new Error('「爸爸」刚刚消耗了 2 个，当前剩余 4 个'), {
          code: 'CONFLICT',
          latest: { id: 'i1', name: '鸡蛋', quantity: snapQty, unit: '个', version: snapVer },
        });
      }
      if (failCode === 'NOT_FOUND') {
        throw Object.assign(new Error('该食材刚刚已被「爸爸」消耗并移出库存'), { code: 'NOT_FOUND' });
      }
      return { ok: true };
    },
  });
  const { page, toasts } = loadPage('pages/home/home.js', api);
  page.setData({
    items: [{ id: 'i1', name: '鸡蛋', quantity: 6, unit: '个', version: 1 }],
  });
  page.quickConsume({ currentTarget: { dataset: { id: 'i1' } } });
  page.inputConsume({ detail: { value: '2' } });
  await page.confirmConsume();

  // Sheet stays open, refreshed to quantity 4 / version 2, notice shown, input still valid (2 <= 4).
  assert.equal(page.data.consumeTarget.quantity, 4);
  assert.equal(page.data.consumeTarget.version, 2);
  assert.match(page.data.consumeNotice, /爸爸/);
  assert.equal(page.data.consumeError, '');

  // If user asked for 5 (> 4), consumeError blocks submit until adjusted.
  snapQty = 3;
  snapVer = 3;
  page.inputConsume({ detail: { value: '4' } });
  await page.confirmConsume();
  assert.equal(page.data.consumeTarget.quantity, 3);
  assert.match(page.data.consumeError, /不能超过当前库存 3/);

  // On NOT_FOUND, sheet closes and toast explains.
  failCode = 'NOT_FOUND';
  snapQty = 0;
  page.inputConsume({ detail: { value: '1' } });
  await page.confirmConsume();
  assert.equal(page.data.consumeTarget, null);
  assert.ok(toasts.some(t => /移出/.test(t.title)));
});

test('detail supports auto-merge toast, inline conflict comparison card, acceptCloud, and overwrite', async () => {
  let writeMode = 'merge';
  const serverItem = { id: 'i1', name: '牛奶', quantity: 3, unit: '盒', location: '冷藏', expiry: '2026-10-20', source: 'label', version: 1, band: 'fresh' };
  const { api, writes } = makeApiMock({
    call: async action => action === 'item.get' ? { item: { ...serverItem }, events: [] } : {},
    write: async (action, data) => {
      if (action === 'item.update' && writeMode === 'merge') return { ok: true, merged: true, mergedFields: ['expiry'] };
      if (action === 'item.update' && writeMode === 'conflict') {
        throw Object.assign(new Error('「妈妈」刚刚修改了食材资料'), {
          code: 'CONFLICT',
          conflictFields: ['expiry'],
          latest: { ...serverItem, expiry: '2026-10-22', version: 2 },
        });
      }
      return { ok: true };
    },
  });
  const { page, toasts } = loadPage('pages/detail/detail.js', api);
  page.onLoad({ id: 'i1' });
  await page.fetch();
  page.edit();
  page.input({ currentTarget: { dataset: { field: 'expiry' } }, detail: { value: '2026-10-28' } });
  await page.save();

  assert.equal(writes[0].data.base.expiry, '2026-10-20');
  assert.ok(toasts.some(t => t.title === '已与家人修改自动合并'));

  // Trigger overlapping conflict.
  writeMode = 'conflict';
  page.edit();
  page.input({ currentTarget: { dataset: { field: 'expiry' } }, detail: { value: '2026-10-29' } });
  await page.save();

  assert.equal(page.data.editing, true);
  assert.equal(page.data.item.version, 2);
  assert.equal(page.data.form.expiry, '2026-10-29'); // user's draft kept
  assert.equal(page.data.conflictInfo.fields[0].cloud, '2026-10-22');
  assert.equal(page.data.conflictInfo.fields[0].local, '2026-10-29');

  // Overwriting sends refreshed version 2 WITHOUT base.
  writeMode = 'ok';
  await page.save();
  assert.equal(writes[2].data.version, 2);
  assert.equal(writes[2].data.base, undefined);
  assert.equal(page.data.conflictInfo, null);

  // Trigger conflict again and choose acceptCloud.
  writeMode = 'conflict';
  page.edit();
  page.input({ currentTarget: { dataset: { field: 'expiry' } }, detail: { value: '2026-11-01' } });
  await page.save();
  page.acceptCloud();
  assert.equal(page.data.conflictInfo, null);
  assert.equal(page.data.form.expiry, '2026-10-22');
});

test('shopping clearDone tolerates NOT_FOUND and CONFLICT without aborting batch', async () => {
  const { api, writes } = makeApiMock({
    call: async () => ({ shopping: [{ id: 's3', name: '盐', done: false, version: 2 }] }),
    write: async (action, data) => {
      if (data.id === 's2') throw Object.assign(new Error('gone'), { code: 'NOT_FOUND' });
      if (data.id === 's3') throw Object.assign(new Error('changed'), { code: 'CONFLICT' });
      return { ok: true };
    },
  });
  const { page, toasts } = loadPage('pages/shopping/shopping.js', api);
  page.setData({
    doneItems: [
      { id: 's1', name: '葱', done: true, version: 1 },
      { id: 's2', name: '姜', done: true, version: 1 },
      { id: 's3', name: '盐', done: true, version: 1 },
    ],
  });
  page.clearDone();
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));

  assert.equal(writes.length, 3);
  assert.ok(toasts.some(t => /已清空 1 项/.test(t.title) && /1 项已被家人更改/.test(t.title)));
});

test('reconcile uses captured batch.version without pre-fetching item.get and auto-recompares on CONFLICT', async () => {
  let reconcileCalls = 0;
  let throwConflict = true;
  const { api, calls, writes } = makeApiMock({
    call: async action => {
      if (action === 'inventory.reconcile') {
        reconcileCalls++;
        return {
          summary: { same: 0, more: 0, less: 1, new: 0, unmentioned: 0 },
          note: '',
          groups: [{
            name: '番茄', unit: '个', inputQuantity: 2, currentQuantity: reconcileCalls === 1 ? 5 : 3,
            delta: reconcileCalls === 1 ? -3 : -1, status: 'less',
            batches: [{ itemId: 'b1', name: '番茄', quantity: reconcileCalls === 1 ? 5 : 3, version: reconcileCalls === 1 ? 4 : 5, location: '冷藏', expiry: '' }],
          }],
          newGroups: [],
          unmentioned: [],
        };
      }
      throw new Error('Unexpected call: ' + action);
    },
    write: async () => {
      if (throwConflict) {
        throwConflict = false;
        throw Object.assign(new Error('库存已更新'), { code: 'CONFLICT' });
      }
      return { ok: true };
    },
  });
  const { page } = loadPage('pages/reconcile/reconcile.js', api);
  page.setData({ rows: [{ name: '番茄', quantity: '2', unit: '个' }] });
  await page.compare();
  page.applyGroup({ currentTarget: { dataset: { index: 0 } } });
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));

  // No item.get call was made; captured version 4 was sent directly; CONFLICT triggered re-compare!
  assert.equal(calls.some(c => c.action === 'item.get'), false);
  assert.equal(writes[0].data.version, 4);
  assert.equal(reconcileCalls, 2);
  assert.match(page.data.status, /重新比对/);
  assert.equal(page.data.result.groups[0].batches[0].version, 5);
});
