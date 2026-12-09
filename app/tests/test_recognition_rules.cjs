'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { receiptRows } = require('../miniprogram/utils/receipt-ocr');
const parseLabel = require('../miniprogram/utils/label-parser');
const foodUnits = require('../miniprogram/utils/food-units');
const { applyCounts, applyVideoCounts, canonicalName, countableUnit, suggestLocation } = require('../cloudfunctions/fridgeApi/count-fusion');
const { createService, POLICY } = require('../cloudfunctions/fridgeApi/service');
const { createVision, parse, CONSENT, COUNT_CONSENT } = require('../cloudfunctions/fridgeApi/glm-vision');

// ---------------------------------------------------------------------------
// 1. Receipt parsing: exact printed names, no auto-classification for unit or
//    location, mL casing, e-commerce order shots, and ocr-service passthrough
// ---------------------------------------------------------------------------
test('receiptRows keeps exact printed names, defaults unit/location without guessing, and parses e-commerce lines', () => {
  const rows = receiptRows([
    '已完成',
    '预计送达 10:30',
    '有机菠菜 约300g/份 x2 ¥9.80',
    '速冻白菜猪肉水饺 500g/袋 ×3 35.70',
    '车厘子 约250g/盒 x1 29.90',
    '已退款 ¥29.90',
    '鲜榨橙汁 500ml 12.00',
    '冰鲜鸡胸肉 约400g/盒 14.90',
    '生抽酱油 500毫升 9.90',
    '保温袋 1个 1.00',
    '冰袋 2个 0.00',
    '准时宝 0.50',
    '骑手配送费 3.00',
    '共5件商品',
    '实付金额 82.30',
  ]);
  assert.deepEqual(
    rows.map(r => [r.name, r.quantity, r.unit, r.location, r.preserveName, r.unitChosen]),
    [
      ['有机菠菜', 2, '份', '冷藏', true, true],
      ['速冻白菜猪肉水饺', 3, '袋', '冷藏', true, true],
      ['鲜榨橙汁', 500, 'mL', '冷藏', true, true],
      ['冰鲜鸡胸肉', 1, '盒', '冷藏', true, true],
      ['生抽酱油', 500, 'mL', '冷藏', true, true],
    ]
  );
  // Every unit normalized for ml matches food-units.js standard list ('mL').
  assert.ok(foodUnits.units.includes('mL'));
  assert.equal(rows.some(r => r.unit === 'ml'), false);

  // Real-receipt defect regressions: wrapped 小计 header, m1->mL, Y->¥, 01147/ prefix,
  // /斤(原价...) suffix keeps printed unit without guessing unprinted units/locations,
  // glued 3001 / 1.09.99 guard, watermark & footer filtering.
  const realFixes = receiptRows([
    '品名 单价X数量',
    '小计',
    '李锦记蒸鱼豉油410m1',
    '102537 Y10.80x1 10.80',
    '1.01147/特价蔬菜 5.02',
    '老豆腐/斤（原价4.98)',
    '6932009600629谷金绿豆沙3001 3.50',
    '润之家苏打饼干(芝麻味)400g 1.09.99 9.99',
    '韩式炸鸡 6907992107622 13.9 1 13.9',
    '为您节省12.13',
    'REDMl Note 13 Pro 2026.10.18 17:59',
  ]);
  assert.deepEqual(realFixes.map(r => [r.name, r.quantity, r.unit, r.location]), [
    ['李锦记蒸鱼豉油410mL', 1, '个', '冷藏'],
    ['特价蔬菜', null, '个', '冷藏'],
    ['老豆腐', null, '斤', '冷藏'],
    ['谷金绿豆沙', null, '个', '冷藏'],
    ['润之家苏打饼干(芝麻味)400g', null, '个', '冷藏'],
    ['韩式炸鸡', null, '个', '冷藏'],
  ]);
  // prepareFood must never overwrite receipt units/locations even when quantity is null.
  assert.deepEqual(foodUnits.prepareFood(realFixes[2]).unit, '斤');
  assert.deepEqual(foodUnits.prepareFood(realFixes[4]).location, '冷藏');
  assert.deepEqual(foodUnits.prepareFood({ name: '纯牛奶', quantity: null, unit: '个', location: '冷藏', receiptLine: '纯牛奶 12.80' }).unit, '个');
});

test('server glm-vision preserves verbatim receipt items without guessing location/alias and item.add honors preserveName', async () => {
  let user = { homeId: 'h' };
  const store = {
    transaction: async fn => fn({
      get: async c => c === 'fridge_users' ? user : { members: [{ id: 'u' }], aliases: { 西红柿: { to: '番茄' } } },
      put: async (c, id, val) => { user = val; },
    }),
  };
  const service = async () => ({ ok: true, data: { user: { id: 'u' } } });
  const run = createVision({
    store,
    service,
    env: {
      GLM_VISION_READY: 'false',
      RECEIPT_OCR_READY: 'true',
      RECEIPT_OCR_URL: 'https://ocr.example/recognize-receipt',
      OCR_TOKEN: 'tok',
    },
    request: async () => new Response(JSON.stringify({
      lines: ['raw noise line'],
      items: [
        { name: '鲜牛奶', quantity: 950, unit: 'ml', location: '冷藏', receiptLine: '鲜牛奶 950ml' },
        { name: '速冻汤圆', quantity: 2, unit: '袋', location: '冷冻' },
        { name: '李锦记蒸鱼豉油410mL', quantity: null, unit: '', location: '常温' },
        { name: '', quantity: 1 },
      ],
    })),
  });
  const jpg = Buffer.from([255, 216, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0]).toString('base64');
  const res = await run({ action: 'vision.recognize', data: { kind: 'receipt-lines', consentVersion: CONSENT, imageBase64: jpg } }, {});
  assert.equal(res.ok, true);
  assert.equal(res.data.items.length, 3);
  assert.equal(res.data.items[0].unit, 'mL');
  assert.equal(res.data.items[1].location, '冷藏');
  assert.equal(res.data.items[2].unit, '个');
  assert.equal(res.data.items[2].location, '冷藏');

  // Client glm-vision.js consumes response.items directly without guessing unit or location.
  const mod = { exports: {} };
  const clientPath = path.join(__dirname, '../miniprogram/utils/glm-vision.js');
  vm.runInNewContext(fs.readFileSync(clientPath, 'utf8'), {
    module: mod,
    exports: mod.exports,
    require: id => {
      if (id === './api') return { call: async () => res.data };
      if (id === './receipt-ocr') throw new Error('Should prefer response.items when present');
      return {};
    },
    wx: {
      getFileSystemManager: () => ({
        stat: ({ success }) => success({ stats: { size: 12 } }),
        readFile: ({ success }) => success({ data: jpg }),
      }),
    },
  });
  const parsed = await mod.exports.recognize('/tmp/r.jpg', CONSENT, 'receipt', false);
  assert.deepEqual(parsed.map(r => [r.name, r.quantity, r.unit, r.location, r.preserveName]), [
    ['鲜牛奶', 950, 'mL', '冷藏', true],
    ['速冻汤圆', 2, '袋', '冷藏', true],
    ['李锦记蒸鱼豉油410mL', null, '个', '冷藏', true],
  ]);

  // Legacy GLM kind='receipt' keeps rare/long names (>40 chars), default 冷藏, and skips family aliases.
  const longReceiptName = '山姆MemberMark墨西哥风味鹰嘴豆鸡肉卷家庭分享装冷冻即食装600g';
  assert.ok(longReceiptName.length < 80);
  const receiptFallback = createVision({
    store,
    service,
    env: { GLM_VISION_READY: 'true', ZHIPU_API_KEY: 'key' },
    request: async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ candidates: [{ name: '西红柿' }, { name: longReceiptName }] }) } }],
    })),
  });
  user = { homeId: 'h' };
  const fbRes = await receiptFallback({ action: 'vision.recognize', data: { kind: 'receipt', consentVersion: CONSENT, imageBase64: jpg } }, {});
  assert.equal(fbRes.ok, true);
  assert.deepEqual(fbRes.data.candidates.map(r => [r.name, r.location, r.preserveName]), [
    ['西红柿', '冷藏', true],
    [longReceiptName, '冷藏', true],
  ]);

  // Cloud service item.add keeps exact receipt name when preserveName is true, while normal add resolves aliases.
  const docs = new Map();
  const memStore = {
    transaction: async fn => fn({
      get: async (c, id) => { const v = docs.get(c + ':' + id); return v ? structuredClone(v) : null; },
      put: async (c, id, val) => { docs.set(c + ':' + id, structuredClone(val)); },
      del: async (c, id) => { docs.delete(c + ':' + id); },
    }),
  };
  const now = 1761530400000;
  const svc = createService(memStore, { clock: () => now, logger: false });
  const id = { appid: 'test-app', openid: 'o-receipt' };
  await svc({ action: 'login', data: { name: 'A', policyVersion: POLICY }, key: now + '-0' }, id);
  await svc({ action: 'home.create', data: { name: '家' }, key: now + '-1' }, id);
  await svc({ action: 'alias.set', data: { from: '西红柿', to: '番茄' }, key: now + '-2' }, id);
  const addRes = await svc({
    action: 'item.add',
    key: now + '-3',
    data: {
      items: [
        { name: '西红柿', quantity: 2, unit: '个', location: '冷藏', expiry: '', source: 'manual', preserveName: true },
        { name: '西红柿', quantity: 1, unit: '个', location: '冷藏', expiry: '', source: 'manual' },
      ],
    },
  }, id);
  assert.equal(addRes.ok, true, JSON.stringify(addRes));
  const snap = await svc({ action: 'snapshot' }, id);
  assert.deepEqual(snap.data.items.map(i => [i.name, i.aliasOf || '']), [
    ['西红柿', ''],
    ['番茄', '西红柿'],
  ]);
});

// ---------------------------------------------------------------------------
// 2. Packaging label parser: compact 8-digit, spaced, short-year, cross-line,
//    and deterministic estimatedExpiry without overwriting explicit expiry
// ---------------------------------------------------------------------------
test('parseLabel supports compact 8-digit, spaced, short-year, EN tags, and next-line values', () => {
  // Compact 8-digit print code + shelf life derivation (expiry stays empty per safety contract!)
  const a = parseLabel(['品名：巴氏鲜奶', '生产日期：20261208', '保质期：7天']);
  assert.equal(a.name, '巴氏鲜奶');
  assert.equal(a.production, '2026-12-08');
  assert.equal(a.shelfLife, '7天');
  assert.equal(a.expiry, '');
  assert.equal(a.estimatedExpiry, '2026-12-15');
  assert.equal(a.expiryBasis, '2026-12-08 + 7天');

  // Cross-line labels + spaced date + month-end clamping (Jan 31 + 1 month -> Feb 28)
  const b = parseLabel(['产品名称：', '燕麦奶', '生产日期：', '2026 01 31', '保质期：', '1个月']);
  assert.equal(b.name, '燕麦奶');
  assert.equal(b.production, '2026-01-31');
  assert.equal(b.shelfLife, '1个月');
  assert.equal(b.expiry, '');
  assert.equal(b.estimatedExpiry, '2026-02-28');

  // Leap year clamp (2024-02-29 + 1 year -> 2025-02-28)
  assert.equal(parseLabel.addShelfLife('2024-02-29', '1年'), '2025-02-28');
  assert.equal(parseLabel.addShelfLife('2026-12-01', '2周'), '2026-12-15');

  // Explicit EXP / 此日期前最佳 / 6-digit short year populates expiry directly, leaves estimatedExpiry empty
  const c = parseLabel(['EXP: 26/12/25', 'MFG: 26/06/25', '保质期：6个月']);
  assert.equal(c.expiry, '2026-12-25');
  assert.equal(c.production, '2026-06-25');
  assert.equal(c.estimatedExpiry, '');

  const d = parseLabel(['此日期前最佳', '20270315']);
  assert.equal(d.expiry, '2027-03-15');

  // Arbitrary unlabeled date or conflicting production dates never become expiry or estimatedExpiry
  assert.equal(parseLabel(['批号 20261208', '保质期：30天']).estimatedExpiry, '');
  assert.equal(parseLabel(['生产日期：20261001', '生产日期：20261005', '保质期：30天']).estimatedExpiry, '');
});

// ---------------------------------------------------------------------------
// 3. Smart storage location, expanded container units, and family alias fusion
// ---------------------------------------------------------------------------
test('suggestLocation and countableUnit classify frozen, pantry, chilled, and packaged goods accurately', () => {
  const locCases = [
    ['速冻水饺', '冷冻'],
    ['冰淇淋', '冷冻'],
    ['牛腩', '冷冻'],
    ['冰鲜鸡胸肉', '冷藏'],
    ['卤牛肉', '冷藏'],
    ['牛肉干', '常温'],
    ['干香菇', '常温'],
    ['纯牛奶', '常温'],
    ['鲜牛奶', '冷藏'],
    ['生抽', '常温'],
    ['土豆', '常温'],
    ['番茄', '冷藏'],
  ];
  for (const [name, expected] of locCases) {
    assert.equal(suggestLocation(name), expected, `server suggestLocation(${name})`);
    assert.equal(foodUnits.suggestedLocation(name), expected, `client suggestedLocation(${name})`);
  }

  // Server parse() attaches suggested location directly instead of hardcoded 冷藏
  const parsed = parse('{"candidates":[{"name":"速冻水饺"},{"name":"生抽"},{"name":"菠菜"}]}');
  assert.deepEqual(parsed.map(r => [r.name, r.location]), [
    ['速冻水饺', '冷冻'],
    ['生抽', '常温'],
    ['菠菜', '冷藏'],
  ]);

  // Expanded container units including milk, bags, cans, tins, bottles, and explicit qualifier precedence
  assert.equal(countableUnit('牛奶'), '盒');
  assert.equal(countableUnit('鲜牛奶'), '盒');
  assert.equal(countableUnit('燕麦奶'), '盒');
  assert.equal(countableUnit('燕麦'), '包');
  assert.equal(countableUnit('瓶装牛奶'), '瓶');
  assert.equal(countableUnit('袋装牛奶'), '袋');
  assert.equal(countableUnit('听装可乐'), '听');
  assert.equal(countableUnit('午餐肉罐头'), '罐');
  assert.equal(countableUnit('速冻水饺'), '袋');
  assert.equal(countableUnit('鱼豆腐'), '袋');
  assert.equal(countableUnit('嫩豆腐'), '盒');
  assert.equal(countableUnit('方便面'), '包');
  assert.equal(countableUnit('整箱苹果'), '箱');
  // Uncountable loose produce and raw meat stay null
  assert.equal(countableUnit('牛肉'), null);
  assert.equal(countableUnit('葡萄'), null);
  assert.equal(countableUnit('草莓'), null);
  assert.equal(countableUnit('盒装草莓'), '盒');
});

test('count fusion respects household custom aliases across photo, video, and uncounted GLM responses', async () => {
  const aliases = {
    大红果: { to: '番茄' },
    番茄: { to: '西红柿' }, // User explicitly prefers 西红柿 over built-in 番茄!
    循环A: { to: '循环B' },
    循环B: { to: '循环A' },
  };
  assert.equal(canonicalName('大红果', aliases), '西红柿');
  assert.equal(canonicalName('循环A', aliases), '循环B'); // terminates safely without infinite loop

  const rows = parse('{"candidates":[{"name":"大红果"},{"name":"西红柿"},{"name":"牛奶"}]}');
  const counted = applyCounts(rows, {
    candidates: [
      { name: '大红果', ids: [1, 2] },
      { name: '西红柿', ids: [3] },
      { name: '牛奶', ids: [4, 5] },
    ],
  }, 5, aliases);
  assert.deepEqual(counted.map(r => [r.name, r.quantity, r.unit]), [
    ['西红柿', 3, '个'],
    ['牛奶', 2, '盒'],
  ]);
  assert.equal(counted[0].aliasOf, '大红果');

  const vRows = parse('{"candidates":[{"name":"大红果"},{"name":"西红柿"}]}');
  const vCounted = applyVideoCounts(vRows, {
    candidates: [
      { name: '大红果', frames: [{ frame: 1, ids: [1] }] },
      { name: '西红柿', frames: [{ frame: 1, ids: [2] }, { frame: 2, ids: [1] }] },
    ],
  }, [2, 1], aliases);
  assert.equal(vCounted.length, 1);
  assert.equal(vCounted[0].name, '西红柿');
  assert.equal(vCounted[0].quantity, 2);

  // End-to-end inside createVision: loads home.aliases in the same quota transaction
  let user = { homeId: 'h' };
  const store = {
    transaction: async fn => fn({
      get: async c => c === 'fridge_users' ? user : { members: [{ id: 'u' }], aliases: { 红果: { to: '番茄' } } },
      put: async (c, id, val) => { user = val; },
    }),
  };
  const jpg = Buffer.from([255, 216, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0]).toString('base64');
  const run = createVision({
    store,
    service: async () => ({ ok: true, data: { user: { id: 'u' } } }),
    env: {
      GLM_VISION_READY: 'true',
      ZHIPU_API_KEY: 'key',
      COUNTING_READY: 'true',
      COUNTING_URL: 'https://counter.example/count',
      COUNTING_TOKEN: 'tok',
    },
    request: async url => url.includes('counter.example')
      ? new Response(JSON.stringify({ engine: 'instance-counter', objects: [{ id: 1 }, { id: 2 }], imageBase64: jpg }))
      : new Response(JSON.stringify({ choices: [{ message: { content: '{"candidates":[{"name":"红果","ids":[1]},{"name":"番茄","ids":[2]}]}' } }] })),
  });
  const res = await run({ action: 'vision.recognize', data: { kind: 'photo', counting: true, consentVersion: COUNT_CONSENT, imageBase64: jpg } }, {});
  assert.equal(res.ok, true);
  assert.equal(res.data.candidates.length, 1);
  assert.equal(res.data.candidates[0].name, '番茄');
  assert.equal(res.data.candidates[0].quantity, 2);
});
