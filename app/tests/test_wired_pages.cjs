'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const foodUnits = require('../miniprogram/utils/food-units');

function applySetData(target, patch) {
  for (const [k, v] of Object.entries(patch)) {
    const arrMatch = k.match(/^(\w+)\[(\d+)\]\.(\w+)$/);
    if (arrMatch) {
      target[arrMatch[1]][Number(arrMatch[2])][arrMatch[3]] = v;
    } else if (k.includes('.')) {
      const [head, rest] = k.split('.');
      target[head] = { ...(target[head] || {}), [rest]: v };
    } else {
      target[k] = v;
    }
  }
}

function loadPage(relPath, opts = {}) {
  let page;
  const storage = new Map(Object.entries(opts.storage || {}));
  const calls = [];
  const writes = [];
  const nav = [];
  let clipboard = '';
  const pendingModals = [];

  const wx = {
    stopPullDownRefresh() {},
    showToast() {},
    getStorageSync: k => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: k => storage.delete(k),
    navigateTo: o => nav.push(o.url),
    navigateBack: () => nav.push('BACK'),
    reLaunch: o => nav.push('RELAUNCH:' + o.url),
    setClipboardData: o => { clipboard = o.data; },
    showModal: o => {
      if (opts.autoConfirm === false) {
        if (o.success) o.success({ confirm: false });
        return;
      }
      if (o.success) {
        const res = o.success({ confirm: true, content: opts.modalContent || '' });
        if (res && typeof res.then === 'function') pendingModals.push(res);
      }
    },
    ...(opts.wx || {}),
  };

  const api = {
    current: () => opts.auth ?? { user: { id: 'u1', homeId: 'h1', name: '甲' }, home: { id: 'h1', name: '测试家' } },
    async ensure() { return opts.auth ?? { user: { id: 'u1', homeId: 'h1', name: '甲' }, home: { id: 'h1', name: '测试家' } }; },
    hasPending: () => false,
    decorate: item => ({ ...item, label: item.band || 'fresh' }),
    session() {},
    clearLocal() {},
    async call(action, data) {
      const cloned = data === undefined ? undefined : JSON.parse(JSON.stringify(data));
      calls.push({ action, data: cloned });
      if (opts.onCall) return opts.onCall(action, cloned);
      return {};
    },
    async write(action, data) {
      const cloned = data === undefined ? undefined : JSON.parse(JSON.stringify(data));
      writes.push({ action, data: cloned });
      if (opts.onWrite) return opts.onWrite(action, cloned);
      return { ok: true };
    },
    async load(p, fn) {
      p.setData({ loading: true, error: '' });
      try { await fn(api.current()); } catch (e) { p.setData({ error: e.message }); }
      finally { p.setData({ loading: false }); }
    },
    async run(p, fn) {
      p.setData({ busy: true, error: '' });
      try {
        const out = await fn();
        return out;
      } catch (e) { p.setData({ error: e.message }); }
      finally { p.setData({ busy: false }); }
    },
  };

  const fullPath = path.resolve(__dirname, '../miniprogram', relPath);
  vm.runInNewContext(fs.readFileSync(fullPath, 'utf8'), {
    wx,
    Page: def => { page = def; },
    require: req => {
      if (req.endsWith('/api')) return api;
      if (req.endsWith('/food-units')) return foodUnits;
      if (req.endsWith('/config')) return { mediaCloudEnabled: false, contactEmail: 'hi@example.com' };
      return () => ({});
    },
  });
  page.setData = patch => applySetData(page.data, patch);
  const flush = () => new Promise(resolve => setTimeout(resolve, 10));
  return { page, storage, calls, writes, nav, clipboard: () => clipboard, flush };
}

test('reconcile page imports own draft, ignores other household draft, compares and applies updates safely', async () => {
  const foreign = loadPage('pages/reconcile/reconcile.js', {
    storage: { 'reconcile-draft-v1': { uid: 'other', homeId: 'h2', from: 'media', rows: [{ name: '香蕉', quantity: 2, unit: '根' }] } },
  });
  foreign.page.onShow();
  assert.equal(foreign.page.data.rows[0].name, '');

  const f = loadPage('pages/reconcile/reconcile.js', {
    storage: {
      'reconcile-draft-v1': {
        uid: 'u1', homeId: 'h1', from: 'media',
        rows: [
          { name: 'Dr.Pepper', quantity: 3, unit: '瓶', location: '冷藏' },
          { name: '牛奶', quantity: 2, unit: '盒', location: '冷藏' },
        ],
      },
    },
    onCall(action, data) {
      if (action === 'inventory.reconcile') {
        return {
          summary: { inputs: 2, matched: 1, new: 1, same: 0, more: 1, less: 0, unmentioned: 1 },
          groups: [{
            name: 'Dr.Pepper', unit: '瓶', inputQuantity: 3, currentQuantity: 1, delta: 2, status: 'more',
            batches: [{ itemId: 'b1', name: 'Dr.Pepper', quantity: 1, location: '冷藏', expiry: '' }],
          }],
          newGroups: [{ name: '牛奶', unit: '盒', inputQuantity: 2 }],
          unmentioned: [{
            name: '鸡蛋', unit: '个', quantity: 4,
            batches: [{ itemId: 'b2', name: '鸡蛋', quantity: 4, location: '冷藏', expiry: '2026-12-20' }],
          }],
          note: '只做比对',
        };
      }
      if (action === 'item.get') {
        return { item: { id: data.id, version: data.id === 'b1' ? 7 : 3 } };
      }
      return {};
    },
  });

  f.page.onShow();
  assert.equal(f.page.data.rows.length, 2);
  assert.equal(f.storage.has('reconcile-draft-v1'), false);

  await f.page.compare();
  assert.equal(f.calls[0].action, 'inventory.reconcile');
  assert.equal(f.page.data.result.groups[0].deltaText, '+2');

  f.page.applyGroup({ currentTarget: { dataset: { index: 0 } } });
  await f.flush();
  assert.deepEqual(f.writes[0], { action: 'item.change', data: { id: 'b1', version: 7, kind: '盘点', quantity: 3 } });
  assert.equal(f.page.data.doneKeys['Dr.Pepper::瓶'], true);

  f.page.addAllNew();
  await f.flush();
  assert.equal(f.writes[1].action, 'item.add');
  assert.equal(f.writes[1].data.items[0].name, '牛奶');

  f.page.clearUnmentioned({ currentTarget: { dataset: { itemId: 'b2', name: '鸡蛋', unit: '个', qty: 4 } } });
  await f.flush();
  assert.deepEqual(f.writes[2], { action: 'item.change', data: { id: 'b2', version: 3, kind: '盘点', quantity: 0 } });
  assert.equal(f.page.data.doneKeys.batch_b2, true);
});

test('aliases page lists, validates self-alias, creates and removes rules', async () => {
  const list = [{ from: '西红柿', to: '番茄', updatedAt: 1 }];
  const f = loadPage('pages/aliases/aliases.js', {
    onCall: action => action === 'alias.list' ? { items: [...list], limit: 50 } : {},
    onWrite: (action, data) => {
      if (action === 'alias.set') { list.unshift({ from: data.from, to: data.to, updatedAt: 2 }); return data; }
      if (action === 'alias.remove') { const i = list.findIndex(x => x.from === data.from); if (i >= 0) list.splice(i, 1); return { ok: true }; }
      return {};
    },
  });
  await f.page.refresh();
  assert.equal(f.page.data.items.length, 1);

  f.page.setData({ from: '土豆', to: '土豆' });
  f.page.add();
  assert.match(f.page.data.error, /不能相同/);
  assert.equal(f.writes.length, 0);

  f.page.setData({ from: '马铃薯', to: '土豆' });
  await f.page.add();
  assert.deepEqual(f.writes[0], { action: 'alias.set', data: { from: '马铃薯', to: '土豆' } });
  assert.equal(f.page.data.items.length, 2);

  f.page.remove({ currentTarget: { dataset: { from: '马铃薯' } } });
  await f.flush();
  assert.deepEqual(f.writes[1], { action: 'alias.remove', data: { from: '马铃薯' } });
  assert.equal(f.page.data.items.length, 1);
});

test('profile page exports household JSON, supports clipboard copy and safe share fallback', async () => {
  const f = loadPage('pages/profile/profile.js', {
    onCall: action => action === 'account.export' ? {
      schemaVersion: '1.0',
      exportedAt: '2026-12-07T10:00:00.000Z',
      user: { id: 'u1', name: '甲' },
      home: { id: 'h1', name: '测试家', members: [{ id: 'u1', name: '甲' }] },
      items: [{ name: '番茄' }],
      shopping: [{ name: '牛奶' }],
      events: [{ kind: '入库' }],
      aliases: [{ from: '西红柿', to: '番茄' }],
    } : {},
  });
  await f.page.refresh();
  await f.page.exportHome();
  assert.equal(f.page.data.exportData.items, 1);
  assert.equal(f.page.data.exportData.aliases, 1);
  assert.equal(f.page.data.exportData.filename, 'xiaoman-fridge-2026-12-07.json');

  f.page.copyExport();
  assert.ok(f.clipboard().includes('"schemaVersion": "1.0"'));

  f.page.shareExport();
  assert.match(f.page.data.error, /复制完整 JSON/);
});

test('recipes page groups ready/almost/inspiration tabs, sends exclude list and toggles steps', async () => {
  const mk = (id, name, missing, expiring = 0) => ({
    id, name, minutes: 15, category: '家常菜', difficulty: '简单', calories: 220, coverage: missing.length ? 0.5 : 1,
    expiring, matched: [{ need: '番茄', expiring: expiring > 0 }], missing, steps: ['洗净', '翻炒'],
  });
  const f = loadPage('pages/recipes/recipes.js', {
    onCall: (action, data) => ({
      servings: data.servings,
      ready: [],
      almost: [mk('r1', '番茄炒蛋', ['鸡蛋'], 1)],
      inspiration: [mk('r2', '罗宋汤', ['牛肉', '土豆'])],
      recipes: [mk('r1', '番茄炒蛋', ['鸡蛋'], 1), mk('r2', '罗宋汤', ['牛肉', '土豆'])],
      note: 'HowToCook',
    }),
  });
  await f.page.refresh();
  assert.equal(f.page.data.tab, 'almost');
  assert.equal(f.page.data.visible.length, 1);
  assert.match(f.page.data.visible[0].matchedText, /番茄\(临期\)/);

  f.page.toggleSteps({ currentTarget: { dataset: { id: 'r1' } } });
  assert.equal(f.page.data.expanded.r1, true);

  f.page.switchTab({ currentTarget: { dataset: { tab: 'all' } } });
  assert.equal(f.page.data.visible.length, 2);

  f.page.inputExclude({ detail: { value: '香菜，花生 辣椒' } });
  f.page.applyExclude();
  await f.flush();
  assert.deepEqual(f.calls.at(-1).data.exclude, ['香菜', '花生', '辣椒']);
  assert.equal(f.page.data.excludeText, '香菜、花生、辣椒');
});

test('media exposes single-item button, estimate toggle and handoff to reconcile; detail edits source', async () => {
  const mediaMarkup = fs.readFileSync(path.resolve(__dirname, '../miniprogram/pages/media/media.wxml'), 'utf8');
  assert.ok(mediaMarkup.includes('data-kind="single"'));
  assert.equal(mediaMarkup.includes('radio-group'), false);

  const m = loadPage('pages/media/media.js');
  m.page.setData({
    foods: [
      { name: '菠菜', quantity: 1, unit: '把', location: '冷藏', expiry: '', source: 'manual' },
      { name: '牛奶', quantity: 1, unit: '盒', location: '冷藏', expiry: '2026-12-15', source: 'label' },
    ],
  });
  m.page.estimateAllFoods();
  assert.equal(m.page.data.foods[0].source, 'estimate');
  assert.equal(m.page.data.foods[1].source, 'label');

  m.page.reconcileFoods();
  assert.equal(m.nav[0], '/pages/reconcile/reconcile');
  assert.equal(m.storage.get('reconcile-draft-v1').rows.length, 2);

  const d = loadPage('pages/detail/detail.js', {
    onCall: () => ({ item: { id: 'i1', version: 2, name: '番茄', aliasOf: '西红柿', unit: '个', location: '冷藏', expiry: '', source: 'manual', estimateBasis: { rule: '默认', location: '冷藏', days: 7 } }, events: [] }),
  });
  d.page.onLoad({ id: 'i1' });
  await d.page.refresh();
  d.page.edit();
  d.page.source({ detail: { value: '2' } });
  await d.page.save();
  assert.equal(d.writes[0].data.source, 'estimate');

  const detailMarkup = fs.readFileSync(path.resolve(__dirname, '../miniprogram/pages/detail/detail.wxml'), 'utf8');
  assert.ok(detailMarkup.includes('item.aliasOf'));
  assert.ok(detailMarkup.includes('item.estimateBasis'));
});

test('food assessment classifies missing vs uncertain vs ready and sorts attention items first', () => {
  const { assessFood, summarizeFoods, sortFoodsForReview } = foodUnits;
  const rows = [
    { name: '苹果', quantity: 3, unit: '个', location: '冷藏', expiry: '2026-12-20', source: 'label' },
    { name: '桃子', quantity: 2, unit: '个', location: '冷藏', expiry: '', source: 'manual', conflictCount: 1, alternatives: ['苹果'] },
    { name: '瓜', quantity: 1, unit: '个', location: '冷藏', expiry: '', source: 'manual', receiptLine: '1 瓜 5.00' },
    { name: '牛肉', quantity: null, unit: 'g', location: '冷藏', expiry: '', source: 'manual' },
  ];
  const sorted = sortFoodsForReview(rows);
  assert.deepEqual(sorted.map(r => r.name), ['牛肉', '桃子', '瓜', '苹果']);
  const packed = summarizeFoods(sorted);
  assert.deepEqual(packed.summary, { total: 4, missing: 1, uncertain: 2, ready: 1, attention: 3, noDate: 3 });
  assert.equal(packed.foods[0]._ui.reviewState, 'missing');
  assert.equal(packed.foods[1]._ui.stateBadge, '归属争议');
  assert.equal(packed.foods[2]._ui.stateBadge, '疑似漏字');
  assert.equal(packed.foods[3]._ui.reviewState, 'ready');
  assert.equal(assessFood({ name: '番茄', quantity: 0, unit: '个' }, { allowZero: true }).isMissing, false);
  assert.equal(assessFood({ name: '番茄', quantity: 0, unit: '个' }).isMissing, true);
});

test('add strips internal _ui metadata on save; shopping groups items; reports computes chart ratios', async () => {
  let switched = '';
  const a = loadPage('pages/add/add.js', { wx: { switchTab: o => { switched = o.url; } } });
  a.page.input({ currentTarget: { dataset: { index: 0, field: 'name' } }, detail: { value: '鸡蛋' } });
  a.page.pickLocation({ currentTarget: { dataset: { index: 0, location: '常温' } } });
  a.page.pickSource({ currentTarget: { dataset: { index: 0, source: 'estimate' } } });
  assert.equal(a.page.data.rowSummary.missing, 0);
  await a.page.save();
  assert.equal(switched, '/pages/home/home');
  assert.equal(Object.hasOwn(a.writes[0].data.items[0], '_ui'), false);
  assert.equal(Object.hasOwn(a.writes[0].data.items[0], 'unitChosen'), false);
  assert.equal(a.writes[0].data.items[0].location, '常温');
  assert.equal(a.writes[0].data.items[0].source, 'estimate');

  const s = loadPage('pages/shopping/shopping.js', {
    onCall: () => ({ shopping: [{ id: '1', name: '牛奶', done: false, version: 1 }, { id: '2', name: '番茄', done: true, version: 2 }] }),
  });
  await s.page.refresh();
  assert.equal(s.page.data.todoItems.length, 1);
  assert.equal(s.page.data.doneItems.length, 1);
  s.page.add();
  assert.match(s.page.data.error, /请先输入/);

  const r = loadPage('pages/reports/reports.js', {
    onCall: () => ({
      from: '2026-12-01', to: '2026-12-07', partial: false, note: '', amountReason: '',
      totals: {
        in: { count: 4, units: { 个: 8 } },
        consume: { count: 3, units: { 个: 5 } },
        discard: { count: 1, units: { 个: 1 } },
        adjust: { count: 0, units: {} },
        nearExpiryConsumed: { count: 2, units: { 个: 3 } },
      },
      byDay: [
        { date: '2026-12-06', in: { count: 2, units: { 个: 4 } }, consume: { count: 1, units: { 个: 2 } } },
        { date: '2026-12-07', in: { count: 2, units: { 个: 4 } }, consume: { count: 2, units: { 个: 3 } }, discard: { count: 1, units: { 个: 1 } } },
      ],
    }),
  });
  await r.page.refresh();
  assert.equal(r.page.data.ratio.consumePct, 75);
  assert.equal(r.page.data.ratio.discardPct, 25);
  assert.equal(r.page.data.chartDays.length, 2);
  assert.equal(r.page.data.chartDays[1].total, 5);
  assert.equal(r.page.data.daily[0].date, '2026-12-07');
});

test('tabBar icons exist as valid PNGs and stepper/date/event helpers work', () => {
  const appJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../miniprogram/app.json'), 'utf8'));
  for (const tab of appJson.tabBar.list) {
    for (const key of ['iconPath', 'selectedIconPath']) {
      const p = path.resolve(__dirname, '../miniprogram', tab[key]);
      assert.ok(fs.existsSync(p), `Missing ${tab[key]}`);
      const head = fs.readFileSync(p).subarray(0, 8);
      assert.equal(head.toString('hex'), '89504e470d0a1a0a', `${tab[key]} must be PNG`);
    }
  }
  assert.ok(fs.existsSync(path.resolve(__dirname, '../miniprogram/images/brand-fridge.png')));

  const { stepQuantity, addDaysIso, eventTone } = foodUnits;
  assert.equal(stepQuantity('', 1, 1), '1');
  assert.equal(stepQuantity('2', 1, 1), '3');
  assert.equal(stepQuantity('1', -1, 1), '1');
  assert.equal(stepQuantity('1', -1, 0), '0');
  assert.equal(addDaysIso(7, Date.parse('2026-12-07T02:00:00Z')), '2026-12-14');
  assert.equal(eventTone('丢弃'), 'missing');
});

test('home sorts expiring-first, supports quick consume -1, detail quick chips, shopping-to-add and history filter', async () => {
  let switched = '';
  const homeItems = [
    { id: '1', name: '苹果', quantity: 3, unit: '个', location: '冷藏', band: 'fresh', expiry: '2026-12-25', version: 2, createdAt: 100 },
    { id: '2', name: '菠菜', quantity: 1, unit: '把', location: '冷藏', band: 'urgent', expiry: '2026-12-08', version: 1, createdAt: 200 },
    { id: '3', name: '牛奶', quantity: 2, unit: '盒', location: '冷藏', band: 'expired', expiry: '2026-12-01', version: 4, createdAt: 50 },
  ];
  const h = loadPage('pages/home/home.js', {
    wx: { switchTab: o => { switched = o.url; } },
    onCall: () => ({ home: { name: '测试家' }, items: homeItems, shopping: [{ id: 's1', name: '鸡蛋', done: false }] }),
  });
  await h.page.refresh();
  assert.deepEqual(h.page.data.visible.map(i => i.id), ['3', '2', '1']);

  h.page.tapExpired();
  assert.deepEqual(h.page.data.visible.map(i => i.id), ['3']);
  h.page.clear();
  h.page.setSort({ currentTarget: { dataset: { sort: 'recent' } } });
  assert.deepEqual(h.page.data.visible.map(i => i.id), ['2', '1', '3']);

  await h.page.quickConsume({ currentTarget: { dataset: { id: '1' } } });
  assert.deepEqual(h.writes[0], { action: 'item.change', data: { id: '1', version: 2, kind: '消耗', quantity: 1 } });

  h.page.quickConsume({ currentTarget: { dataset: { id: '2' } } });
  await h.flush();
  assert.deepEqual(h.writes[1], { action: 'item.change', data: { id: '2', version: 1, kind: '消耗', quantity: 1 } });

  h.page.tapShopping();
  assert.equal(switched, '/pages/shopping/shopping');

  const d = loadPage('pages/detail/detail.js', {
    onCall: action => action === 'snapshot'
      ? { shopping: [] }
      : { item: { id: '1', name: '鸡蛋', quantity: 6, unit: '个', location: '冷藏', expiry: '', source: 'manual', version: 3 }, events: [{ id: 'e1', kind: '入库', quantity: 6, unit: '个', actor: '甲', createdAt: 1700000000000 }] },
  });
  d.page.onLoad({ id: '1' });
  await d.page.refresh();
  assert.equal(d.page.data.halfQty, 3);
  await d.page.quickAction({ currentTarget: { dataset: { mode: 'half' } } });
  assert.deepEqual(d.writes[0], { action: 'item.change', data: { id: '1', version: 3, kind: '消耗', quantity: 3 } });
  await d.page.addToShopping();
  assert.deepEqual(d.writes[1], { action: 'shopping.add', data: { name: '鸡蛋' } });

  const s = loadPage('pages/shopping/shopping.js', {
    onCall: () => ({ shopping: [{ id: 's1', name: '黄瓜', done: true, version: 1 }, { id: 's2', name: '牛奶', done: false, version: 1 }] }),
  });
  await s.page.refresh();
  s.page.moveDoneToAdd();
  await s.flush();
  const draft = s.storage.get('add-draft-v2');
  assert.equal(draft.rows.length, 1);
  assert.equal(draft.rows[0].name, '黄瓜');
  assert.equal(draft.rows[0].unit, '根');
  assert.equal(s.nav[0], '/pages/add/add');

  const hi = loadPage('pages/history/history.js', {
    onCall: () => ({ events: [
      { id: '1', name: '番茄', kind: '入库', quantity: 2, unit: '个', actor: '甲', createdAt: 1700000000000 },
      { id: '2', name: '番茄', kind: '丢弃', quantity: 1, unit: '个', actor: '甲', createdAt: 1700000001000 },
    ] }),
  });
  await hi.page.refresh();
  hi.page.setFilter({ currentTarget: { dataset: { kind: '丢弃' } } });
  assert.equal(hi.page.data.visible.length, 1);
  assert.equal(hi.page.data.visible[0].tone, 'missing');
});
