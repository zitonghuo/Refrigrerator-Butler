'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { createService, POLICY } = require('../cloudfunctions/fridgeApi/service');
const foodUnits = require('../miniprogram/utils/food-units');

class MemoryStore {
  constructor() { this.data = new Map(); this.tail = Promise.resolve(); }
  async read(c, id) { return structuredClone(this.data.get(c + '/' + id) || null); }
  transaction(run) {
    const task = this.tail.then(async () => {
      const draft = structuredClone(this.data);
      const res = await run({
        get: async (c, id) => structuredClone(draft.get(c + '/' + id) || null),
        put: async (c, id, val) => draft.set(c + '/' + id, structuredClone(val)),
        remove: async (c, id) => draft.delete(c + '/' + id),
      });
      this.data = draft;
      return res;
    });
    this.tail = task.catch(() => {});
    return task;
  }
}

function createApiSandbox({ nowStart = Date.parse('2026-12-08T02:30:00Z'), transport } = {}) {
  let now = nowStart;
  const storage = new Map();
  storage.set('consent-v2', POLICY);
  const calls = [];
  const routes = [];
  const app = { globalData: { session: null, sessionAt: 0, lastUndo: null } };
  let handler = transport || (async () => ({ result: { ok: true, data: {} } }));

  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const wx = {
    getStorageSync: k => {
      const v = storage.get(k);
      return v === undefined ? undefined : structuredClone(v);
    },
    setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
    removeStorageSync: k => storage.delete(k),
    reLaunch: args => routes.push(args.url),
    stopPullDownRefresh: () => {},
    cloud: {
      callFunction: async args => {
        calls.push(structuredClone(args));
        return handler(args);
      },
    },
  };
  const mod = { exports: {} };
  const src = fs.readFileSync(path.join(__dirname, '../miniprogram/utils/api.js'), 'utf8');
  vm.runInNewContext(src, {
    module: mod,
    exports: mod.exports,
    require: () => ({ cloudEnv: 'env-test', functionName: 'fridgeApi', policyVersion: POLICY }),
    getApp: () => app,
    wx,
    Date: FakeDate,
    Math,
  });
  return {
    api: mod.exports,
    storage,
    calls,
    routes,
    app,
    setTransport: fn => { handler = fn; },
    advance: ms => { now += ms; },
    now: () => now,
  };
}

function loadPage(relPath, api, { wxOverrides = {} } = {}) {
  const full = path.join(__dirname, '..', 'miniprogram', relPath);
  const src = fs.readFileSync(full, 'utf8');
  let captured = null;
  const toasts = [];
  let navigatedBack = 0;
  const wx = {
    showToast: opts => toasts.push(opts),
    showModal: opts => { if (opts && typeof opts.success === 'function') opts.success({ confirm: true }); },
    navigateBack: () => { navigatedBack++; },
    navigateTo: () => {},
    switchTab: () => {},
    reLaunch: () => {},
    stopPullDownRefresh: () => {},
    getStorageSync: () => undefined,
    setStorageSync: () => {},
    removeStorageSync: () => {},
    ...wxOverrides,
  };
  vm.runInNewContext(src, {
    Page: def => { captured = def; },
    wx,
    getApp: () => ({ globalData: { session: null } }),
    require: id => {
      if (id.includes('utils/api')) return api;
      if (id.includes('utils/food-units')) return foodUnits;
      if (id.endsWith('config')) return { contactEmail: 'test@example.com' };
      return {};
    },
    Date, Math, Number, String, Boolean, Array, Object, JSON, Error, Promise,
    encodeURIComponent, isFinite, isNaN,
  }, { filename: full });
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
  return { page, toasts, get navigatedBack() { return navigatedBack; } };
}

// ---------------------------------------------------------------------------
// 1. Incremental snapshot (sinceRevision + sinceDay) & todoList version/source
// ---------------------------------------------------------------------------
test('snapshot returns unchanged when revision & Beijing day match, and full payload on write or midnight rollover', async () => {
  const store = new MemoryStore();
  let now = Date.parse('2026-12-08T15:50:00Z'); // 23:50 Beijing time
  let serial = 0;
  const service = createService(store, { clock: () => now, logger: false });
  const req = (action, data = {}) => service({ action, data, key: now + '-' + (++serial) }, { appid: 'app', openid: 'u1' });

  await req('login', { policyVersion: POLICY });
  await req('home.create', { name: '小家' });
  await req('item.add', { items: [{ name: '牛奶', quantity: 2, unit: '盒', location: '冷藏', expiry: '2026-12-09', source: 'estimate' }] });

  const full = (await req('snapshot')).data;
  assert.equal(full.day, '2026-12-08');
  assert.equal(full.items.length, 1);

  // Same revision + same Beijing day -> lightweight unchanged reply without items/events arrays.
  const diffHit = (await req('snapshot', { sinceRevision: full.revision, sinceDay: full.day })).data;
  assert.equal(diffHit.unchanged, true);
  assert.equal(diffHit.revision, full.revision);
  assert.equal(diffHit.items, undefined);

  // Cross midnight Beijing time (00:05 next day) with same revision -> full snapshot so expiry bands refresh!
  now += 15 * 60000;
  const rollover = (await req('snapshot', { sinceRevision: full.revision, sinceDay: '2026-12-08' })).data;
  assert.equal(rollover.unchanged, undefined);
  assert.equal(rollover.day, '2026-12-09');
  assert.equal(rollover.items[0].band, 'urgent');

  // After a write advances revision -> full snapshot.
  await req('shopping.add', { name: '鸡蛋' });
  const updated = (await req('snapshot', { sinceRevision: full.revision, sinceDay: '2026-12-09' })).data;
  assert.equal(updated.unchanged, undefined);
  assert.equal(updated.revision, full.revision + 1);
  assert.equal(updated.shopping.length, 1);

  // todo.list exposes version & source for inline actions and undo restore.
  const todo = (await req('todo.list')).data;
  assert.equal(todo.urgent[0].version, 1);
  assert.equal(todo.urgent[0].source, 'estimate');
});

// ---------------------------------------------------------------------------
// 1 & 2. api.js session TTL cache, fetchSnapshot incremental sync & invite strip
// ---------------------------------------------------------------------------
test('api.ensure caches session within 60s TTL, invalidates on profile/home write, and forces refresh on demand', async () => {
  const f = createApiSandbox({
    transport: async args => {
      if (args.data.action === 'session') {
        return { result: { ok: true, data: { user: { id: 'u1', name: '妈妈', homeId: 'h1' }, home: { id: 'h1', name: '家' } } } };
      }
      return { result: { ok: true, data: { ok: true } } };
    },
  });

  await f.api.ensure();
  await f.api.ensure();
  await f.api.ensure();
  assert.equal(f.calls.filter(c => c.data.action === 'session').length, 1);

  // Force refresh hits server immediately.
  await f.api.ensure(true, { force: true });
  assert.equal(f.calls.filter(c => c.data.action === 'session').length, 2);

  // Regular inventory write preserves session cache; profile.update invalidates it.
  await f.api.write('shopping.add', { name: '盐' });
  await f.api.ensure();
  assert.equal(f.calls.filter(c => c.data.action === 'session').length, 2);

  await f.api.write('profile.update', { name: '新名字' });
  await f.api.ensure();
  assert.equal(f.calls.filter(c => c.data.action === 'session').length, 3);

  // After 60s TTL expires -> fetches session again.
  f.advance(60001);
  await f.api.ensure();
  assert.equal(f.calls.filter(c => c.data.action === 'session').length, 4);
});

test('api.fetchSnapshot strips invite code in storage, handles unchanged diff, and clears on logout', async () => {
  let step = 0;
  const f = createApiSandbox({
    transport: async args => {
      if (args.data.action === 'session') {
        return { result: { ok: true, data: { user: { id: 'u1', homeId: 'h1' }, home: { id: 'h1', name: '家', invite: 'SECRET123' } } } };
      }
      if (args.data.action === 'snapshot') {
        step++;
        if (step === 1) {
          return {
            result: {
              ok: true,
              data: {
                user: { id: 'u1', homeId: 'h1' },
                home: { id: 'h1', name: '家', invite: 'SECRET123', inviteExpires: 999 },
                items: [{ id: 'i1', name: '苹果', quantity: 3, unit: '个', location: '冷藏', band: 'fresh', version: 1 }],
                shopping: [{ id: 's1', name: '牛奶', done: false, version: 1 }],
                events: [],
                revision: 7,
                day: '2026-12-08',
              },
            },
          };
        }
        assert.equal(args.data.data.sinceRevision, 7);
        assert.equal(args.data.data.sinceDay, '2026-12-08');
        return {
          result: {
            ok: true,
            data: {
              unchanged: true,
              revision: 7,
              day: '2026-12-08',
              user: { id: 'u1', homeId: 'h1' },
              home: { id: 'h1', name: '家', invite: 'SECRET123' },
            },
          },
        };
      }
      return { result: { ok: true, data: {} } };
    },
  });

  await f.api.ensure();
  const first = await f.api.fetchSnapshot();
  assert.equal(first.items.length, 1);
  assert.equal(first.home.invite, 'SECRET123'); // returned to caller intact

  // Stored cache MUST strip invite code.
  const rawCached = f.storage.get('snapshot-cache-v1-u1');
  assert.equal(rawCached.data.home.invite, '');
  assert.equal(rawCached.data.home.inviteExpires, 0);

  // Second call sends sinceRevision=7 and seamlessly reconstructs full items/shopping from cache.
  const second = await f.api.fetchSnapshot();
  assert.equal(second._unchanged, true);
  assert.equal(second.items[0].name, '苹果');
  assert.equal(second.shopping[0].name, '牛奶');

  // clearLocal removes snapshot cache.
  f.api.clearLocal();
  assert.equal(f.storage.has('snapshot-cache-v1-u1'), false);
});

// ---------------------------------------------------------------------------
// 2 & 4. Offline SWR fallback + PENDING banner resume & discard on home/profile
// ---------------------------------------------------------------------------
test('home, shopping, and history render cached snapshot with offlineLabel when network fails', async () => {
  const f = createApiSandbox();
  f.api.session({ user: { id: 'u1', homeId: 'h1' }, home: { id: 'h1', name: '测试之家' } });
  f.api.writeCachedSnapshot({
    user: { id: 'u1', homeId: 'h1' },
    home: { id: 'h1', name: '测试之家' },
    items: [{ id: 'i1', name: '牛肉', quantity: 500, unit: 'g', location: '冷藏', band: 'fresh', expiry: '2026-12-20', version: 1 }],
    shopping: [{ id: 's1', name: '番茄', done: false, version: 1 }],
    events: [{ id: 'e1', name: '牛肉', kind: '修改资料', quantity: 0, unit: 'g', actor: '妈妈', createdAt: f.now() }],
    revision: 3,
    day: '2026-12-08',
  });
  f.setTransport(async () => { throw new Error('offline'); });

  const h = loadPage('pages/home/home.js', f.api);
  await h.page.refresh({ force: true });
  assert.equal(h.page.data.items.length, 1);
  assert.equal(h.page.data.error, '');
  assert.match(h.page.data.offlineLabel, /离线缓存 · 更新于/);

  const s = loadPage('pages/shopping/shopping.js', f.api);
  await s.page.refresh({ force: true });
  assert.equal(s.page.data.todoItems.length, 1);
  assert.match(s.page.data.offlineLabel, /离线缓存/);

  const hi = loadPage('pages/history/history.js', f.api);
  await hi.page.refresh({ force: true });
  assert.equal(hi.page.data.events.length, 1);
  assert.match(hi.page.data.offlineLabel, /离线缓存/);
  assert.ok(hi.page.data.kinds.includes('修改资料'));
  hi.page.setFilter({ currentTarget: { dataset: { kind: '修改资料' } } });
  assert.equal(hi.page.data.visible.length, 1);
});

test('pendingInfo shows friendly label and home/profile can discard or resume pending op', async () => {
  const f = createApiSandbox({
    transport: async () => { throw new Error('timeout'); },
  });
  f.api.session({ user: { id: 'u1', homeId: 'h1' }, home: { id: 'h1', name: '家' } });
  await assert.rejects(() => f.api.write('item.change', { id: 'i1', version: 1, kind: '消耗', quantity: 1 }), { code: 'NETWORK' });

  const info = f.api.pendingInfo();
  assert.equal(info.action, 'item.change');
  assert.equal(info.label, '更新库存');

  const h = loadPage('pages/home/home.js', f.api);
  h.page.syncPending();
  assert.equal(h.page.data.pendingOp.label, '更新库存');

  // Resume once network is back.
  f.setTransport(async args => {
    if (args.data.action === 'snapshot') {
      return { result: { ok: true, data: { user: { id: 'u1', homeId: 'h1' }, home: { id: 'h1', name: '家' }, items: [], shopping: [], events: [], revision: 2, day: '2026-12-08' } } };
    }
    return { result: { ok: true, data: { ok: true } } };
  });
  await h.page.resumePending();
  assert.equal(f.api.hasPending(), false);
  assert.equal(h.page.data.pendingOp, null);

  // Trigger another pending op and discard it from home.
  f.setTransport(async () => { throw new Error('timeout'); });
  await assert.rejects(() => f.api.write('shopping.add', { name: '鸡蛋' }), { code: 'NETWORK' });
  h.page.syncPending();
  assert.equal(h.page.data.pendingOp.label, '加入采购');
  h.page.discardPending();
  assert.equal(f.api.hasPending(), false);
  assert.equal(h.page.data.pendingOp, null);

  // And discard from profile.
  await assert.rejects(() => f.api.write('item.add', { items: [] }), { code: 'NETWORK' });
  const p = loadPage('pages/profile/profile.js', f.api);
  p.page.setData(p.page.pendingState());
  assert.equal(p.page.data.pendingLabel, '添加食材');
  p.page.discardPending();
  assert.equal(p.page.data.pending, false);
  assert.equal(f.api.hasPending(), false);
});

// ---------------------------------------------------------------------------
// 5 & 6. Today inline consume/discard, batch clearExpired, and cross-page Undo
// ---------------------------------------------------------------------------
test('today supports inline consume, conflict refresh, single discard, batch clearExpired, and undo restore', async () => {
  const f = createApiSandbox();
  f.api.session({ user: { id: 'u1', homeId: 'h1' }, home: { id: 'h1', name: '家' } });
  const writes = [];
  f.setTransport(async args => {
    const { action, data } = args.data;
    if (action === 'todo.list') {
      return {
        result: {
          ok: true,
          data: {
            expired: [
              { id: 'e1', name: '过期酸奶', quantity: 2, unit: '杯', location: '冷藏', expiry: '2026-12-01', source: 'label', version: 1, band: 'expired' },
              { id: 'e2', name: '过期生菜', quantity: 1, unit: '把', location: '冷藏', expiry: '2026-12-02', source: 'estimate', version: 2, band: 'expired' },
              { id: 'e3', name: '冲突豆腐', quantity: 1, unit: '盒', location: '冷藏', expiry: '2026-12-03', source: 'manual', version: 1, band: 'expired' },
            ],
            urgent: [
              { id: 'u1', name: '鲜牛奶', quantity: 4, unit: '盒', location: '冷藏', expiry: '2026-12-08', source: 'label', version: 3, band: 'urgent' },
            ],
            soon: [],
            shopping: [],
          },
        },
      };
    }
    if (action === 'item.change') {
      writes.push({ action, data: JSON.parse(JSON.stringify(data)) });
      if (data.id === 'e2') return { result: { ok: false, error: { code: 'NOT_FOUND', message: 'gone' } } };
      if (data.id === 'e3') return { result: { ok: false, error: { code: 'CONFLICT', message: 'changed' } } };
      return { result: { ok: true, data: { ok: true } } };
    }
    if (action === 'item.add') {
      writes.push({ action, data: JSON.parse(JSON.stringify(data)) });
      return { result: { ok: true, data: { ids: ['new1'] } } };
    }
    return { result: { ok: true, data: {} } };
  });

  const t = loadPage('pages/today/today.js', f.api);
  await t.page.refresh();

  // Partial inline consume -> sets restore-partial undo and undoing sends nextVersion = 4, prevQuantity = 4.
  t.page.openConsume({ currentTarget: { dataset: { id: 'u1' } } });
  t.page.inputSheet({ detail: { value: '1' } });
  await t.page.confirmConsume();
  assert.deepEqual(writes[0], { action: 'item.change', data: { id: 'u1', version: 3, kind: '消耗', quantity: 1 } });
  assert.match(t.page.data.undoBar.label, /鲜牛奶/);

  await t.page.undoLast();
  assert.deepEqual(writes[1], { action: 'item.change', data: { id: 'u1', version: 4, kind: '盘点', quantity: 4 } });
  assert.equal(t.page.data.undoBar, null);

  // Batch clearExpired tolerates NOT_FOUND (e2) and CONFLICT (e3), and undo restores ONLY e1.
  t.page.clearExpired();
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  assert.ok(t.toasts.some(x => /已清理 1 项/.test(x.title) && /1 项已被家人更改/.test(x.title)));
  assert.match(t.page.data.undoBar.label, /已清理 1 项过期食材/);

  await t.page.undoLast();
  const restoreCall = writes.at(-1);
  assert.equal(restoreCall.action, 'item.add');
  assert.equal(restoreCall.data.items.length, 1);
  assert.equal(restoreCall.data.items[0].name, '过期酸奶');
  assert.equal(restoreCall.data.items[0].source, 'label');
});

test('cross-page undo carries full consume from detail back to home and expires after 8 seconds', async () => {
  const f = createApiSandbox();
  f.api.session({ user: { id: 'u1', homeId: 'h1' }, home: { id: 'h1', name: '家' } });
  const writes = [];
  let snapshotReads = 0;
  f.setTransport(async args => {
    const { action, data } = args.data;
    if (action === 'item.get') {
      return { result: { ok: true, data: { item: { id: 'i1', name: '草莓', quantity: 2, unit: '盒', location: '冷藏', expiry: '2026-12-10', source: 'label', version: 2, band: 'soon' }, events: [] } } };
    }
    if (action === 'snapshot') {
      snapshotReads++;
      return { result: { ok: true, data: { user: { id: 'u1', homeId: 'h1' }, home: { id: 'h1', name: '家' }, items: [], shopping: [], events: [], revision: 5, day: '2026-12-08' } } };
    }
    if (action === 'shopping.add') {
      writes.push({ action, data: JSON.parse(JSON.stringify(data)) });
      return { result: { ok: true, data: { ok: true, duplicate: true } } };
    }
    writes.push({ action, data: JSON.parse(JSON.stringify(data)) });
    return { result: { ok: true, data: { ok: true } } };
  });

  const d = loadPage('pages/detail/detail.js', f.api);
  d.page.onLoad({ id: 'i1' });
  await d.page.refresh();

  // Item 8: addToShopping no longer fires an extra snapshot call and handles duplicate response.
  await d.page.addToShopping();
  assert.equal(snapshotReads, 0);
  assert.ok(d.toasts.some(t => t.title === '已在采购清单中'));

  // Full consume in detail triggers navigateBack and stores undo record for home.
  d.page.quickAction({ currentTarget: { dataset: { mode: 'all' } } });
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  assert.equal(d.navigatedBack, 1);

  const h = loadPage('pages/home/home.js', f.api);
  h.page.syncUndo();
  assert.match(h.page.data.undoBar.label, /草莓/);

  // Undo restores item via item.add with original metadata.
  await h.page.undoLast();
  const added = writes.at(-1);
  assert.equal(added.action, 'item.add');
  assert.deepEqual(added.data.items[0], {
    name: '草莓', quantity: 2, unit: '盒', location: '冷藏', expiry: '2026-12-10', source: 'label',
  });

  // Expiry check: after 8s peekUndo returns null.
  f.api.setUndo({ mode: 'restore-items', items: [{ name: '梨' }], label: 'test' });
  assert.ok(f.api.peekUndo());
  f.advance(8001);
  assert.equal(f.api.peekUndo(), null);
});

// ---------------------------------------------------------------------------
// 8. Unified Beijing time formatter
// ---------------------------------------------------------------------------
test('formatTime and formatClock produce deterministic Chinese labels across time ranges', () => {
  const { formatTime, formatClock } = foodUnits;
  // 2026-12-08 14:30:00 Beijing time = 2026-12-08T06:30:00Z
  const now = Date.parse('2026-12-08T06:30:00Z');
  assert.equal(formatTime(now - 20 * 1000, now), '刚刚');
  assert.equal(formatTime(now - 12 * 60000, now), '12 分钟前');
  assert.equal(formatTime(Date.parse('2026-12-08T01:05:00Z'), now), '今天 09:05');
  assert.equal(formatTime(Date.parse('2026-12-07T12:20:00Z'), now), '昨天 20:20');
  assert.equal(formatTime(Date.parse('2026-10-01T00:00:00Z'), now), '10-01 08:00');
  assert.equal(formatTime(Date.parse('2025-12-31T04:15:00Z'), now), '2025-12-31 12:15');
  assert.equal(formatTime('2026-12-08T06:29:40Z', now), '刚刚');
  assert.equal(formatTime('invalid', now), '');
  assert.equal(formatClock(Date.parse('2026-12-08T02:05:00Z'), now), '10:05');
  assert.equal(formatClock(Date.parse('2026-12-07T02:05:00Z'), now), '12-07 10:05');
});
