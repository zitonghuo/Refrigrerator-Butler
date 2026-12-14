'use strict';
// Local offline demo backend for classroom demonstration without cloud/API setup.
// Uses wx storage only (no Node built-ins) and keeps all data isolated under demo-state-v1.

const DEMO_FLAG_KEY = 'demo-mode-v1';
const DEMO_STATE_KEY = 'demo-state-v1';
const DEMO_UID = 'demo-self';
const DEMO_HOME_ID = 'demo-home-1';
const POLICY = '2026-10-27-reminders';
const CONSENT = 'zhipu-photo-2026-10-27';
const COUNT_CONSENT = 'zhipu-count-photo-2026-11-23';
const VIDEO_CONSENT = 'zhipu-video-2026-12-07';
const DEMO_REMINDER_TEMPLATE_ID = 'demo-template-fridge-expiry-v1';

const DAY_MS = 86400000;
const BJ_OFFSET = 8 * 3600000;
const LOCATIONS = ['冷藏', '冷冻', '常温'];
const EDITABLE_FIELDS = ['name', 'unit', 'location', 'expiry', 'source', 'openedAt'];

const SHELF_RULES = [
  { rule: '叶菜', test: /菠菜|生菜|油菜|小白菜|上海青|香菜|韭菜|芹菜|小葱/, 冷藏: 3, 冷冻: 30, 常温: 1 },
  { rule: '浆果', test: /草莓|蓝莓|樱桃|车厘子|杨梅/, 冷藏: 3, 冷冻: 30, 常温: 2 },
  { rule: '奶', test: /牛奶|鲜奶|酸奶|豆奶|奶油/, 冷藏: 7, 冷冻: 30, 常温: 1 },
  { rule: '肉类', test: /牛|猪|羊|鸡|鸭|排骨|肉/, 冷藏: 2, 冷冻: 90, 常温: 1 },
  { rule: '水产', test: /鱼|虾|蟹|贝|蛤蜊/, 冷藏: 1, 冷冻: 60, 常温: 1 },
  { rule: '蛋', test: /鸡蛋|鸭蛋|鹅蛋|鹌鹑蛋/, 冷藏: 30, 冷冻: 60, 常温: 14 },
  { rule: '瓜茄椒豆', test: /番茄|西红柿|黄瓜|茄子|青椒|辣椒|玉米|豆角/, 冷藏: 7, 冷冻: 60, 常温: 3 },
  { rule: '菌菇', test: /蘑菇|香菇|金针菇|杏鲍菇|平菇/, 冷藏: 5, 冷冻: 30, 常温: 2 },
  { rule: '根茎', test: /土豆|马铃薯|胡萝卜|萝卜|红薯|山药|洋葱|莲藕/, 冷藏: 14, 冷冻: 60, 常温: 21 },
  { rule: '水果', test: /苹果|梨|橙|橘|香蕉|葡萄|芒果|猕猴桃/, 冷藏: 7, 冷冻: 60, 常温: 4 },
  { rule: '主食', test: /面包|吐司|馒头|包子|饺子|面条|挂面/, 冷藏: 5, 冷冻: 30, 常温: 3 },
];

const DEMO_RECIPES = [
  {
    id: 'demo-r1', name: '西红柿炒鸡蛋', category: '家常菜', minutes: 12, servings: 2, calories: 280, difficulty: '简单',
    main: ['番茄', '鸡蛋'], optional: ['大蒜'],
    steps: ['番茄切块，鸡蛋打散加少许盐拌匀。', '热锅少油炒熟鸡蛋盛出。', '下番茄炒出汁，倒回鸡蛋翻炒均匀出锅。'],
    source: '演示示例菜谱', sourceUrl: '',
  },
  {
    id: 'demo-r2', name: '清炒菠菜', category: '素菜', minutes: 8, servings: 2, calories: 110, difficulty: '简单',
    main: ['菠菜', '大蒜'], optional: [],
    steps: ['菠菜洗净焯水 20 秒捞出沥干。', '蒜末爆香，下菠菜大火快炒 1 分钟调味。'],
    source: '演示示例菜谱', sourceUrl: '',
  },
  {
    id: 'demo-r3', name: '凉拌拍黄瓜', category: '凉菜', minutes: 10, servings: 2, calories: 95, difficulty: '简单',
    main: ['黄瓜', '大蒜'], optional: [],
    steps: ['黄瓜拍碎切段，加蒜末、醋、生抽与少许香油拌匀即可。'],
    source: '演示示例菜谱', sourceUrl: '',
  },
  {
    id: 'demo-r4', name: '番茄土豆炖牛腩', category: '炖菜', minutes: 55, servings: 3, calories: 460, difficulty: '中等',
    main: ['牛腩', '番茄', '土豆'], optional: ['大蒜'],
    steps: ['牛腩冷水下锅焯水洗净。', '炒香番茄出沙，放牛腩与热水炖 35 分钟。', '加入土豆块续炖 15 分钟收汁。'],
    source: '演示示例菜谱', sourceUrl: '',
  },
  {
    id: 'demo-r5', name: '香菇焖鸡翅', category: '荤菜', minutes: 30, servings: 2, calories: 420, difficulty: '中等',
    main: ['鸡翅中', '鲜香菇'], optional: ['大蒜'],
    steps: ['鸡翅划刀煎至两面金黄。', '加入香菇与调味料焖煮 15 分钟收汁。'],
    source: '演示示例菜谱', sourceUrl: '',
  },
  {
    id: 'demo-r6', name: '草莓鲜奶杯', category: '早餐', minutes: 5, servings: 1, calories: 190, difficulty: '简单',
    main: ['草莓', '鲜牛奶'], optional: [],
    steps: ['草莓洗净切丁压出果泥铺底，倒入冷藏鲜牛奶搅匀即可。'],
    source: '演示示例菜谱', sourceUrl: '',
  },
  {
    id: 'demo-r7', name: '番茄鸡蛋面', category: '主食', minutes: 15, servings: 2, calories: 390, difficulty: '简单',
    main: ['番茄', '鸡蛋', '挂面'], optional: ['菠菜'],
    steps: ['番茄炒汁加水煮沸，下挂面煮熟。', '淋入蛋液并放入少许青菜，调味出锅。'],
    source: '演示示例菜谱', sourceUrl: '',
  },
  {
    id: 'demo-r8', name: '青椒炒鸡蛋', category: '家常菜', minutes: 10, servings: 2, calories: 260, difficulty: '简单',
    main: ['鸡蛋', '青椒'], optional: ['大蒜'],
    steps: ['青椒切丝，鸡蛋炒散盛出。', '青椒快炒断生后合入鸡蛋翻炒调味。'],
    source: '演示示例菜谱', sourceUrl: '',
  },
  {
    id: 'demo-r9', name: '蒜蓉西兰花', category: '素菜', minutes: 10, servings: 2, calories: 130, difficulty: '简单',
    main: ['西兰花', '大蒜'], optional: [],
    steps: ['西兰花切小朵焯水 1 分钟。', '爆香蒜末翻炒西兰花，加少许盐勾薄芡。'],
    source: '演示示例菜谱', sourceUrl: '',
  },
  {
    id: 'demo-r10', name: '可乐鸡翅', category: '荤菜', minutes: 25, servings: 2, calories: 440, difficulty: '简单',
    main: ['鸡翅中', '可乐'], optional: ['生姜'],
    steps: ['鸡翅焯水后煎至微黄，倒入可乐与少许生抽焖至汤汁浓稠。'],
    source: '演示示例菜谱', sourceUrl: '',
  },
  {
    id: 'demo-r11', name: '虾仁滑蛋', category: '荤菜', minutes: 12, servings: 2, calories: 310, difficulty: '简单',
    main: ['鸡蛋', '虾仁'], optional: [],
    steps: ['虾仁煎变色后倒入蛋液，小火轻推至刚凝固。'],
    source: '演示示例菜谱', sourceUrl: '',
  },
  {
    id: 'demo-r12', name: '宫保鸡丁', category: '荤菜', minutes: 22, servings: 2, calories: 480, difficulty: '中等',
    main: ['鸡胸肉', '黄瓜', '花生'], optional: ['胡萝卜'],
    steps: ['鸡丁腌制滑炒，加入黄瓜丁、花生与糖醋汁大火翻匀。'],
    source: '演示示例菜谱', sourceUrl: '',
  },
];

const DEMO_VISION_SAMPLES = {
  photo: {
    label: '示例冰箱照（6 项）',
    countingStatus: 'available',
    candidates: [
      { name: '鸡蛋', quantity: 6, unit: '个', location: '冷藏', expiry: '', source: 'estimate', confidence: 0.96, countNote: '演示模式 · 模拟编号计数 #1-#6' },
      { name: '番茄', quantity: 3, unit: '个', location: '冷藏', expiry: '', source: 'estimate', confidence: 0.94, countNote: '演示模式 · 模拟编号计数 #7-#9' },
      { name: '黄瓜', quantity: 2, unit: '根', location: '冷藏', expiry: '', source: 'estimate', confidence: 0.91, countNote: '演示模式 · 模拟编号计数 #10-#11' },
      { name: '鲜牛奶', quantity: 1, unit: '盒', location: '冷藏', expiry: '', source: 'manual', confidence: 0.95, countNote: '演示模式 · 模拟编号计数 #12' },
      { name: '青椒', quantity: 2, unit: '个', location: '冷藏', expiry: '', source: 'estimate', confidence: 0.86, alternatives: ['线椒'], countNote: '演示模式 · 请核对品种' },
      { name: '生菜', quantity: null, unit: '把', location: '冷藏', expiry: '', source: 'estimate', confidence: 0.82, countNote: '计数暂不可用，请手动填写数量（演示模式）' },
    ],
  },
  single: {
    label: '示例单品辨认',
    countingStatus: 'available',
    candidates: [
      { name: '生姜', quantity: 1, unit: '块', location: '常温', expiry: '', source: 'estimate', confidence: 0.89, alternatives: ['沙姜'], countNote: '演示模式 · 单品主体识别' },
    ],
  },
  receipt: {
    label: '示例购物小票（5 项）',
    countingStatus: 'not_requested',
    lines: [
      '品名 数量 单价 金额',
      '1 有机西兰花 1颗 6.80 6.80',
      '2 鲜嫩青椒 2个 4.50 4.50',
      '3 巴氏鲜牛奶 950mL 15.90 15.90',
      '4 猪里脊肉 0.500kg 22.80 22.80',
      '5 生抽酱油 1瓶 11.50 11.50',
      '合计 61.50',
    ],
    candidates: [
      { name: '有机西兰花', quantity: 1, unit: '颗', unitChosen: true, preserveName: true, location: '冷藏', expiry: '', source: 'manual', confidence: 0.95, receiptLine: '1 有机西兰花 1颗 6.80' },
      { name: '鲜嫩青椒', quantity: 2, unit: '个', unitChosen: true, preserveName: true, location: '冷藏', expiry: '', source: 'manual', confidence: 0.93, receiptLine: '2 鲜嫩青椒 2个 4.50' },
      { name: '巴氏鲜牛奶', quantity: 950, unit: 'mL', unitChosen: true, preserveName: true, location: '冷藏', expiry: '', source: 'manual', confidence: 0.96, receiptLine: '3 巴氏鲜牛奶 950mL 15.90' },
      { name: '猪里脊肉', quantity: 0.5, unit: 'kg', unitChosen: true, preserveName: true, location: '冷藏', expiry: '', source: 'manual', confidence: 0.92, receiptLine: '4 猪里脊肉 0.500kg 22.80' },
      { name: '生抽酱油', quantity: 1, unit: '瓶', unitChosen: true, preserveName: true, location: '冷藏', expiry: '', source: 'manual', confidence: 0.90, receiptLine: '5 生抽酱油 1瓶 11.50' },
    ],
  },
  video: {
    label: '示例扫拍视频（3 帧去重）',
    frames: 3,
    countingStatus: 'available',
    candidates: [
      { name: '苹果', quantity: 4, unit: '个', location: '冷藏', expiry: '', source: 'estimate', confidence: 0.95, countNote: '演示模式 · 第 1/2 帧跨帧去重，单帧最多 4 个' },
      { name: '酸奶', quantity: 3, unit: '盒', location: '冷藏', expiry: '', source: 'manual', confidence: 0.93, countNote: '演示模式 · 第 2 帧最多 3 盒' },
      { name: '胡萝卜', quantity: 2, unit: '根', location: '冷藏', expiry: '', source: 'estimate', confidence: 0.90, countNote: '演示模式 · 第 3 帧最多 2 根' },
      { name: '速冻水饺', quantity: 1, unit: '袋', location: '冷冻', expiry: '', source: 'estimate', confidence: 0.92, countNote: '演示模式 · 第 3 帧最多 1 袋' },
      { name: '香葱', quantity: null, unit: '把', location: '冷藏', expiry: '', source: 'estimate', confidence: 0.80, countNote: '计数暂不可用，请手动填写数量（演示模式）' },
    ],
  },
};

function dayKey(ms) {
  return new Date(ms + BJ_OFFSET).toISOString().slice(0, 10);
}
function addDays(baseMs, days) {
  return dayKey(baseMs + days * DAY_MS);
}
function diffDays(iso, nowMs) {
  const a = Date.parse(iso + 'T00:00:00Z');
  const b = Date.parse(dayKey(nowMs) + 'T00:00:00Z');
  return Math.round((a - b) / DAY_MS);
}
function band(expiry, nowMs) {
  if (!expiry) return 'unknown';
  const d = diffDays(expiry, nowMs);
  if (d < 0) return 'expired';
  if (d === 0) return 'urgent';
  if (d <= 3) return 'soon';
  if (d <= 7) return 'week';
  return 'fresh';
}
function makeId(prefix = 'id') {
  return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}
function fail(code, message, extra) {
  const err = new Error(message);
  err.code = code;
  if (extra && typeof extra === 'object') Object.assign(err, extra);
  return err;
}
function check(ok, code, message) {
  if (!ok) throw fail(code, message);
}
function text(value, max = 80) {
  check(typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max, 'INVALID', '文字为空或过长');
  return value.trim();
}
function qty(value, allowZero = false) {
  check(typeof value === 'number' || (typeof value === 'string' && value.trim() !== ''), 'INVALID', '数量格式不正确');
  const n = Number(value);
  check(Number.isFinite(n) && n >= (allowZero ? 0 : 0.000001) && n <= 1000000, 'INVALID', '数量需在允许范围内');
  return Math.round(n * 1e6) / 1e6;
}
function validDate(value) {
  if (value === '' || value == null) return '';
  check(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value), 'INVALID', '日期格式不正确');
  const s = new Date(value + 'T00:00:00Z');
  check(!Number.isNaN(s.getTime()) && s.toISOString().slice(0, 10) === value, 'INVALID', '日期不存在');
  return value;
}
function fields(data) {
  check(data && typeof data === 'object', 'INVALID', '食材格式不正确');
  check(LOCATIONS.includes(data.location), 'INVALID', '请选择存放位置');
  check(['manual', 'label', 'estimate'].includes(data.source), 'INVALID', '日期来源不正确');
  const out = { name: text(data.name), unit: text(data.unit, 12), location: data.location, expiry: validDate(data.expiry), source: data.source };
  if (data.openedAt !== undefined) out.openedAt = validDate(data.openedAt);
  return out;
}
function applyEstimate(item, nowMs) {
  if (!item) return item;
  if (item.source !== 'estimate' || item.expiry) {
    delete item.estimateBasis;
    return item;
  }
  const hit = SHELF_RULES.find(r => r.test.test(item.name));
  const defaults = { 冷藏: 7, 冷冻: 60, 常温: 3 };
  const days = (hit && hit[item.location]) || defaults[item.location] || 7;
  item.expiry = addDays(nowMs, days);
  item.estimateBasis = { days, rule: hit ? hit.rule : '默认', location: item.location };
  return item;
}
function resolveAlias(home, name) {
  const map = home.aliases || {};
  let cur = name;
  const seen = new Set([cur]);
  for (let i = 0; i < 5; i++) {
    const entry = map[cur];
    if (!entry || !entry.to || seen.has(entry.to)) break;
    seen.add(entry.to);
    cur = entry.to;
  }
  return cur === name ? { name, aliasOf: '' } : { name: cur, aliasOf: name };
}
function addBucket(bucket, unit, amount) {
  bucket.count++;
  const prev = Number(bucket.units[unit] || 0);
  bucket.units[unit] = Math.round((prev + amount) * 1e6) / 1e6;
}
function recordStats(home, item, kind, amount, nowMs) {
  if (!home.stats) home.stats = { days: {} };
  const d = dayKey(nowMs);
  if (!home.stats.days[d]) home.stats.days[d] = {};
  const row = home.stats.days[d];
  const key = kind === '入库' ? 'in' : kind === '消耗' ? 'consume' : kind === '丢弃' ? 'discard' : kind === '盘点' ? 'adjust' : '';
  if (!key) return;
  if (!row[key]) row[key] = { count: 0, units: {} };
  addBucket(row[key], item.unit, amount);
  if (kind === '消耗') {
    const b = band(item.expiry, nowMs);
    if (b === 'urgent' || b === 'soon') {
      if (!row.nearExpiryConsumed) row.nearExpiryConsumed = { count: 0, units: {} };
      addBucket(row.nearExpiryConsumed, item.unit, amount);
    }
  }
}

function buildSeed(nowMs = Date.now()) {
  const mkItem = (id, name, quantity, unit, location, offsetDays, source, extra = {}) => ({
    id,
    name,
    quantity,
    unit,
    location,
    expiry: offsetDays === null ? '' : addDays(nowMs, offsetDays),
    source,
    version: 1,
    createdAt: nowMs - (extra.ageHours || 12) * 3600000,
    ...(extra.aliasOf ? { aliasOf: extra.aliasOf } : {}),
    ...(extra.estimateBasis ? { estimateBasis: extra.estimateBasis } : {}),
    ...(extra.openedAt ? { openedAt: extra.openedAt } : {}),
  });

  const items = [
    mkItem('d-yogurt', '酸奶', 2, '盒', '冷藏', -1, 'label', { ageHours: 140 }),
    mkItem('d-bokchoy', '上海青', 1, '把', '冷藏', -2, 'estimate', { ageHours: 120, estimateBasis: { days: 3, rule: '叶菜', location: '冷藏' } }),
    mkItem('d-milk', '鲜牛奶', 1000, 'mL', '冷藏', 0, 'label', { ageHours: 96, openedAt: addDays(nowMs, -1) }),
    mkItem('d-berry', '草莓', 1, '盒', '冷藏', 0, 'estimate', { ageHours: 60, estimateBasis: { days: 3, rule: '浆果', location: '冷藏' } }),
    mkItem('d-spinach', '菠菜', 1, '把', '冷藏', 1, 'estimate', { ageHours: 48, estimateBasis: { days: 3, rule: '叶菜', location: '冷藏' } }),
    mkItem('d-tomato', '番茄', 5, '个', '冷藏', 2, 'label', { ageHours: 40, aliasOf: '西红柿' }),
    mkItem('d-wing', '鸡翅中', 500, 'g', '冷藏', 2, 'estimate', { ageHours: 28, estimateBasis: { days: 2, rule: '肉类', location: '冷藏' } }),
    mkItem('d-mushroom', '鲜香菇', 250, 'g', '冷藏', 4, 'estimate', { ageHours: 24, estimateBasis: { days: 5, rule: '菌菇', location: '冷藏' } }),
    mkItem('d-cucumber', '黄瓜', 3, '根', '冷藏', 5, 'manual', { ageHours: 20 }),
    mkItem('d-egg', '鸡蛋', 12, '个', '冷藏', 18, 'label', { ageHours: 72 }),
    mkItem('d-beef', '牛腩', 800, 'g', '冷冻', 45, 'label', { ageHours: 110 }),
    mkItem('d-potato', '土豆', 4, '个', '常温', 14, 'estimate', { ageHours: 36, estimateBasis: { days: 14, rule: '根茎', location: '常温' } }),
    mkItem('d-garlic', '大蒜', 2, '头', '常温', 20, 'manual', { ageHours: 80 }),
    mkItem('d-noodle', '挂面', 1, '包', '常温', null, 'manual', { ageHours: 90 }),
  ];

  const shopping = [
    { id: 'ds-1', name: '西兰花', done: false, version: 1, createdAt: nowMs - 2 * 3600000 },
    { id: 'ds-2', name: '青椒', done: false, version: 1, createdAt: nowMs - 5 * 3600000 },
    { id: 'ds-3', name: '生抽', done: false, version: 1, createdAt: nowMs - 16 * 3600000 },
    { id: 'ds-4', name: '生姜', done: true, version: 2, createdAt: nowMs - 24 * 3600000 },
  ];

  const events = [
    { id: 'de-1', itemId: 'd-milk', name: '鲜牛奶', kind: '消耗', quantity: 250, unit: 'mL', actorId: 'demo-mom', actor: '妈妈', createdAt: nowMs - 25 * 60000 },
    { id: 'de-2', itemId: 'd-tomato', name: '番茄', kind: '修改资料', quantity: 0, unit: '个', actorId: 'demo-dad', actor: '爸爸', createdAt: nowMs - 3 * 3600000 },
    { id: 'de-3', itemId: 'd-egg', name: '鸡蛋', kind: '消耗', quantity: 2, unit: '个', actorId: DEMO_UID, actor: '我', createdAt: nowMs - 6 * 3600000 },
    { id: 'de-4', itemId: 'd-cucumber', name: '黄瓜', kind: '入库', quantity: 3, unit: '根', actorId: 'demo-mom', actor: '妈妈', createdAt: nowMs - 20 * 3600000 },
    { id: 'de-5', itemId: 'd-mushroom', name: '鲜香菇', kind: '入库', quantity: 250, unit: 'g', actorId: DEMO_UID, actor: '我', createdAt: nowMs - 24 * 3600000 },
    { id: 'de-6', itemId: 'd-old-1', name: '吐司', kind: '消耗', quantity: 1, unit: '袋', actorId: 'demo-dad', actor: '爸爸', createdAt: nowMs - 36 * 3600000 },
    { id: 'de-7', itemId: 'd-old-2', name: '香菜', kind: '丢弃', quantity: 1, unit: '把', actorId: 'demo-mom', actor: '妈妈', createdAt: nowMs - 52 * 3600000 },
    { id: 'de-8', itemId: 'd-tomato', name: '番茄', kind: '入库', quantity: 5, unit: '个', actorId: DEMO_UID, actor: '我', createdAt: nowMs - 70 * 3600000 },
    { id: 'de-9', itemId: 'd-egg', name: '鸡蛋', kind: '盘点', quantity: -1, unit: '个', actorId: 'demo-dad', actor: '爸爸', createdAt: nowMs - 90 * 3600000 },
    { id: 'de-10', itemId: 'd-beef', name: '牛腩', kind: '入库', quantity: 800, unit: 'g', actorId: 'demo-mom', actor: '妈妈', createdAt: nowMs - 110 * 3600000 },
  ];

  const statsDays = {};
  const putStat = (offset, data) => { statsDays[addDays(nowMs, offset)] = data; };
  putStat(-5, { in: { count: 3, units: { g: 800, 盒: 2 } }, consume: { count: 1, units: { 个: 2 } } });
  putStat(-4, { in: { count: 2, units: { 个: 12, 把: 1 } }, adjust: { count: 1, units: { 个: -1 } } });
  putStat(-3, { in: { count: 2, units: { 个: 5, 盒: 1 } }, consume: { count: 2, units: { 袋: 1, 个: 2 } }, nearExpiryConsumed: { count: 1, units: { 袋: 1 } } });
  putStat(-2, { consume: { count: 2, units: { 把: 1, mL: 300 } }, discard: { count: 1, units: { 把: 1 } }, nearExpiryConsumed: { count: 1, units: { 把: 1 } } });
  putStat(-1, { in: { count: 3, units: { 根: 3, g: 750 } }, consume: { count: 2, units: { 个: 3, 盒: 1 } }, nearExpiryConsumed: { count: 1, units: { 盒: 1 } } });
  putStat(0, { consume: { count: 2, units: { mL: 250, 个: 2 } }, nearExpiryConsumed: { count: 1, units: { mL: 250 } } });

  return {
    user: { id: DEMO_UID, name: '我', homeId: DEMO_HOME_ID, policyVersion: POLICY, reminder: { state: 'off', result: '' } },
    home: {
      id: DEMO_HOME_ID,
      name: '小满示范厨房',
      ownerId: DEMO_UID,
      members: [
        { id: DEMO_UID, name: '我' },
        { id: 'demo-mom', name: '妈妈' },
        { id: 'demo-dad', name: '爸爸' },
      ],
      invite: 'DEMO8866XM',
      inviteExpires: nowMs + 7 * DAY_MS,
      items,
      shopping,
      events,
      aliases: {
        西红柿: { to: '番茄', updatedAt: nowMs - 72 * 3600000 },
        马铃薯: { to: '土豆', updatedAt: nowMs - 48 * 3600000 },
      },
      stats: { days: statsDays },
      revision: 1,
      createdAt: nowMs - 14 * DAY_MS,
    },
    receipts: {},
  };
}

function isEnabled() {
  try { return wx.getStorageSync(DEMO_FLAG_KEY) === true; } catch { return false; }
}
function loadState() {
  let state = null;
  try { state = wx.getStorageSync(DEMO_STATE_KEY); } catch { state = null; }
  if (!state || !state.user) {
    state = buildSeed(Date.now());
    saveState(state);
  }
  return state;
}
function saveState(state) {
  try { wx.setStorageSync(DEMO_STATE_KEY, state); } catch { /* ignore storage limit */ }
}
function enable(reset = false) {
  wx.setStorageSync(DEMO_FLAG_KEY, true);
  if (reset) {
    try { wx.removeStorageSync('barcode-book-v1-' + DEMO_HOME_ID); } catch { /* ignore */ }
  }
  let state = reset ? null : wx.getStorageSync(DEMO_STATE_KEY);
  if (!state || !state.user) state = buildSeed(Date.now());
  saveState(state);
  return {
    user: publicUser(state.user),
    home: state.home ? publicHome(state.home, state.user.id) : null,
  };
}
function reset() {
  return enable(true);
}
function disable() {
  try {
    wx.removeStorageSync(DEMO_FLAG_KEY);
    wx.removeStorageSync(DEMO_STATE_KEY);
    wx.removeStorageSync('pending-v2-' + DEMO_UID);
    wx.removeStorageSync('snapshot-cache-v1-' + DEMO_UID);
    wx.removeStorageSync('barcode-book-v1-' + DEMO_HOME_ID);
  } catch { /* ignore */ }
}

function publicUser(u) {
  return { id: u.id, name: u.name, homeId: u.homeId, policyVersion: u.policyVersion };
}
function publicHome(h, uid) {
  return {
    id: h.id,
    name: h.name,
    ownerId: h.ownerId,
    members: h.members,
    isOwner: h.ownerId === uid,
    invite: h.ownerId === uid ? h.invite : '',
    inviteExpires: h.ownerId === uid ? h.inviteExpires : 0,
  };
}
function fullSnapshot(home, user, nowMs) {
  return {
    user: publicUser(user),
    home: publicHome(home, user.id),
    items: (home.items || []).filter(i => i.quantity > 0).map(i => ({ ...i, band: band(i.expiry, nowMs) })),
    shopping: home.shopping || [],
    events: home.events || [],
    revision: home.revision,
    day: dayKey(nowMs),
  };
}
function summarize(home, data, nowMs) {
  const days = Number(data && data.days) === 30 ? 30 : 7;
  const statsDays = (home.stats && home.stats.days) || {};
  const totals = {
    in: { count: 0, units: {} },
    consume: { count: 0, units: {} },
    discard: { count: 0, units: {} },
    adjust: { count: 0, units: {} },
    nearExpiryConsumed: { count: 0, units: {} },
  };
  const byDay = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = addDays(nowMs, -i);
    const src = statsDays[d] || {};
    const entry = { date: d };
    for (const k of ['in', 'consume', 'discard', 'adjust', 'nearExpiryConsumed']) {
      if (src[k] && src[k].count) {
        entry[k] = { count: src[k].count, units: { ...src[k].units } };
        totals[k].count += src[k].count;
        for (const [u, n] of Object.entries(src[k].units || {})) {
          totals[k].units[u] = Math.round(((totals[k].units[u] || 0) + Number(n)) * 1e6) / 1e6;
        }
      }
    }
    if (entry.in || entry.consume || entry.discard || entry.adjust) byDay.push(entry);
  }
  return {
    days,
    from: addDays(nowMs, -(days - 1)),
    to: dayKey(nowMs),
    partial: days === 30,
    source: 'stats',
    totals,
    byDay,
    amount: null,
    amountReason: '未录入食材价格，暂不统计金额。',
    note: '本地演示模式 · 统计数据会随你的消耗、入库和丢弃操作实时更新。',
  };
}
function matchRecipes(home, data, nowMs) {
  const servings = Number.isInteger(data && data.servings) && data.servings > 0 && data.servings <= 10 ? data.servings : 2;
  const exclude = Array.isArray(data && data.exclude) ? data.exclude.map(x => String(x).trim()).filter(Boolean) : [];
  const active = (home.items || []).filter(i => i.quantity > 0 && band(i.expiry, nowMs) !== 'expired');
  const stockMap = new Map();
  for (const item of active) {
    const names = [item.name, resolveAlias(home, item.name).name];
    const b = band(item.expiry, nowMs);
    for (const n of names) {
      const prev = stockMap.get(n);
      const expiring = b === 'urgent' || b === 'soon';
      if (!prev || (expiring && !prev.expiring)) {
        stockMap.set(n, {
          itemId: item.id,
          name: item.name,
          quantity: item.quantity,
          unit: item.unit,
          version: item.version,
          expiring,
          band: b,
        });
      }
    }
  }
  const hasIngredient = need => {
    if (stockMap.has(need)) return stockMap.get(need);
    for (const [k, v] of stockMap.entries()) {
      if (k.includes(need) || need.includes(k)) return v;
    }
    return null;
  };
  const list = [];
  for (const r of DEMO_RECIPES) {
    const allNames = [...r.main, ...(r.optional || [])];
    if (exclude.some(ex => r.name.includes(ex) || allNames.some(n => n.includes(ex)))) continue;
    const matched = [];
    const missing = [];
    for (const need of r.main) {
      const hit = hasIngredient(need);
      if (hit) {
        matched.push({
          need,
          itemId: hit.itemId,
          name: hit.name,
          quantity: hit.quantity,
          unit: hit.unit,
          version: hit.version,
          band: hit.band,
          expiring: hit.expiring,
        });
      } else missing.push(need);
    }
    list.push({
      id: r.id, name: r.name, category: r.category, minutes: r.minutes, servings: r.servings,
      calories: r.calories, difficulty: r.difficulty, matched, missing,
      coverage: Math.round((matched.length / r.main.length) * 100) / 100,
      expiring: matched.filter(m => m.expiring).length,
      steps: r.steps, source: r.source, sourceUrl: r.sourceUrl,
    });
  }
  list.sort((a, b) => a.missing.length - b.missing.length || b.matched.length - a.matched.length || b.expiring - a.expiring || a.minutes - b.minutes);
  const ready = list.filter(e => e.missing.length === 0);
  const almost = list.filter(e => e.missing.length === 1 && e.matched.length > 0);
  const inspiration = list.filter(e => e.missing.length >= 2 || (e.missing.length === 1 && e.matched.length === 0));
  return {
    servings,
    ready,
    almost,
    inspiration,
    recipes: list,
    stats: { ready: ready.length, almost: almost.length, total: list.length },
    note: '本地演示模式 · 内置 12 道家常菜谱按当前在库食材实时匹配，已自动排除过期批次。',
  };
}
function todoList(home, nowMs) {
  const groups = { expired: [], urgent: [], soon: [] };
  for (const item of home.items || []) {
    if (!(item.quantity > 0) || !item.expiry) continue;
    const b = band(item.expiry, nowMs);
    if (!groups[b]) continue;
    groups[b].push({
      id: item.id, name: item.name, quantity: item.quantity, unit: item.unit,
      location: item.location || '冷藏', expiry: item.expiry, source: item.source || 'manual',
      ...(item.openedAt ? { openedAt: item.openedAt } : {}),
      version: item.version, band: b,
    });
  }
  for (const arr of Object.values(groups)) arr.sort((a, b) => a.expiry.localeCompare(b.expiry));
  const shopping = (home.shopping || []).filter(i => !i.done).map(i => ({ id: i.id, name: i.name }));
  return {
    date: dayKey(nowMs),
    counts: { expired: groups.expired.length, urgent: groups.urgent.length, soon: groups.soon.length, shopping: shopping.length },
    expired: groups.expired,
    urgent: groups.urgent,
    soon: groups.soon,
    shopping,
    note: '本地演示模式 · 支持直接在下方消耗、丢弃或一键清理已过期食材。',
  };
}
function reconcile(home, entries, nowMs) {
  const keyOf = (n, u) => n + '\u0000' + u;
  const inputs = new Map();
  for (const e of entries) {
    const name = resolveAlias(home, e.name).name;
    const k = keyOf(name, e.unit);
    if (!inputs.has(k)) inputs.set(k, { name, unit: e.unit, quantity: 0 });
    inputs.get(k).quantity = Math.round((inputs.get(k).quantity + e.quantity) * 1e6) / 1e6;
  }
  const batches = new Map();
  for (const item of (home.items || []).filter(i => i.quantity > 0)) {
    const name = resolveAlias(home, item.name).name;
    const k = keyOf(name, item.unit);
    if (!batches.has(k)) batches.set(k, { name, unit: item.unit, quantity: 0, items: [] });
    const g = batches.get(k);
    g.quantity = Math.round((g.quantity + item.quantity) * 1e6) / 1e6;
    g.items.push({ itemId: item.id, name: item.name, quantity: item.quantity, version: item.version, location: item.location, expiry: item.expiry, band: band(item.expiry, nowMs) });
  }
  const groups = [];
  const newGroups = [];
  for (const [k, inp] of inputs) {
    const g = batches.get(k);
    if (!g) { newGroups.push({ name: inp.name, unit: inp.unit, inputQuantity: inp.quantity }); continue; }
    const delta = Math.round((inp.quantity - g.quantity) * 1e6) / 1e6;
    groups.push({ name: inp.name, unit: inp.unit, inputQuantity: inp.quantity, currentQuantity: g.quantity, delta, status: delta === 0 ? 'same' : delta > 0 ? 'more' : 'less', batches: g.items });
  }
  const unmentioned = [];
  for (const [k, g] of batches) {
    if (!inputs.has(k)) unmentioned.push({ name: g.name, unit: g.unit, quantity: g.quantity, batches: g.items });
  }
  const counts = { same: 0, more: 0, less: 0 };
  for (const g of groups) counts[g.status]++;
  return {
    summary: { inputs: inputs.size, matched: groups.length, ...counts, new: newGroups.length, unmentioned: unmentioned.length },
    groups, newGroups, unmentioned,
    note: '仅做比对，确认后才修改库存；已自动应用家庭别名规则。',
  };
}
function listAliases(home) {
  return Object.entries(home.aliases || {})
    .map(([from, v]) => ({ from, to: v.to, updatedAt: v.updatedAt || 0 }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}
function clone(v) {
  return JSON.parse(JSON.stringify(v));
}
function getVisionSample(kind) {
  if (kind === 'single') return clone(DEMO_VISION_SAMPLES.single);
  if (kind === 'receipt' || kind === 'receipt-lines') return clone(DEMO_VISION_SAMPLES.receipt);
  if (kind === 'video') return clone(DEMO_VISION_SAMPLES.video);
  return clone(DEMO_VISION_SAMPLES.photo);
}

async function handle(action, data = {}, key) {
  const now = Date.now();
  if (action === 'vision.status') {
    return {
      ready: true,
      consentVersion: CONSENT,
      countingReady: true,
      countConsentVersion: COUNT_CONSENT,
      videoConsentVersion: VIDEO_CONSENT,
      receiptOcrReady: true,
      demo: true,
    };
  }
  if (action === 'vision.recognize') {
    const kind = data && data.kind ? data.kind : 'photo';
    const sample = getVisionSample(kind);
    if (kind === 'receipt-lines') {
      return { lines: sample.lines, receiptEngine: 'demo-ocr' };
    }
    if (kind === 'video') {
      const frames = Array.isArray(data && data.images) && data.images.length ? data.images.length : sample.frames;
      return { kind: 'video', frames, candidates: sample.candidates, countingStatus: sample.countingStatus };
    }
    if (kind === 'single') {
      return { kind: 'single', candidates: sample.candidates, countingStatus: sample.countingStatus };
    }
    return { candidates: sample.candidates, countingStatus: sample.countingStatus };
  }
  if (typeof action === 'string' && action.startsWith('media.')) {
    if (action === 'media.list') return { items: [] };
    throw fail('MEDIA_SETUP', '本地演示模式下暂不上传云端附件，可直接使用识别与入库演示。');
  }

  const state = loadState();
  const user = state.user;
  let home = user.homeId && state.home && state.home.id === user.homeId ? state.home : null;
  const needHome = () => check(home, 'NO_HOME', '请先创建或加入家庭');
  const needOwner = () => { needHome(); check(home.ownerId === user.id, 'FORBIDDEN', '只有家庭创建者可以执行此操作'); };

  if (key && state.receipts && state.receipts[key]) {
    const prior = state.receipts[key];
    const fp = JSON.stringify({ action, data });
    check(prior.fp === fp, 'KEY_CONFLICT', '此操作编号已提交不同内容，请核对后再操作');
    return clone(prior.result);
  }

  const record = (item, kind, amount) => {
    home.events.unshift({
      id: makeId('ev'), itemId: item.id, name: item.name, kind,
      quantity: amount, unit: item.unit, actorId: user.id, actor: user.name, createdAt: now,
    });
    home.events = home.events.slice(0, 200);
    recordStats(home, item, kind, amount, now);
  };

  let out;
  let mutated = false;
  switch (action) {
    case 'login':
    case 'session':
      out = { user: publicUser(user), home: home ? publicHome(home, user.id) : null };
      break;
    case 'snapshot': {
      needHome();
      const today = dayKey(now);
      if (Number.isInteger(data.sinceRevision) && data.sinceRevision === home.revision && (!data.sinceDay || data.sinceDay === today)) {
        out = { unchanged: true, revision: home.revision, day: today, user: publicUser(user), home: publicHome(home, user.id) };
      } else {
        out = fullSnapshot(home, user, now);
      }
      break;
    }
    case 'report.summary':
      needHome();
      out = summarize(home, data, now);
      break;
    case 'recipe.list':
      needHome();
      out = matchRecipes(home, data, now);
      break;
    case 'todo.list':
      needHome();
      out = todoList(home, now);
      break;
    case 'inventory.reconcile': {
      needHome();
      check(Array.isArray(data.items) && data.items.length >= 1 && data.items.length <= 50, 'INVALID', '请提交 1 至 50 项盘点结果');
      const entries = data.items.map(x => ({ name: text(x.name), unit: text(x.unit, 12), quantity: qty(x.quantity, true) }));
      out = reconcile(home, entries, now);
      break;
    }
    case 'reminder.status': {
      const r = user.reminder || {};
      const pending = r.state === 'pending' && r.expiresAt > now && (!r.homeId || r.homeId === user.homeId);
      out = {
        ready: true,
        demo: true,
        templateId: DEMO_REMINDER_TEMPLATE_ID,
        pending,
        expiresAt: pending ? r.expiresAt : 0,
        lastResult: r.result || '',
        lastAt: r.finishedAt || 0,
        lastMessage: r.lastMessage || null,
        note: '本地演示模式支持完整模拟订阅与触发预览（不向真实微信服务器发送通知）。',
      };
      break;
    }
    case 'reminder.subscribe': {
      needHome();
      check(data && data.accepted === true && data.templateId === DEMO_REMINDER_TEMPLATE_ID, 'INVALID', '请先确认本次提醒订阅授权');
      const prevMsg = user.reminder && user.reminder.lastMessage ? user.reminder.lastMessage : null;
      const expiresAt = now + 7 * DAY_MS;
      user.reminder = {
        state: 'pending',
        templateId: DEMO_REMINDER_TEMPLATE_ID,
        homeId: home.id,
        expiresAt,
        result: '',
        finishedAt: 0,
        lastMessage: prevMsg,
      };
      mutated = true;
      out = {
        ready: true,
        demo: true,
        templateId: DEMO_REMINDER_TEMPLATE_ID,
        pending: true,
        expiresAt,
        lastResult: '',
        lastAt: 0,
        lastMessage: prevMsg,
      };
      break;
    }
    case 'reminder.cancel': {
      const prevMsg = user.reminder && user.reminder.lastMessage ? user.reminder.lastMessage : null;
      user.reminder = { state: 'off', result: 'cancelled', finishedAt: now, lastMessage: prevMsg };
      mutated = true;
      out = { ok: true };
      break;
    }
    case 'account.export':
      needHome();
      out = {
        schemaVersion: '1.0',
        exportedAt: new Date(now).toISOString(),
        user: { id: user.id, name: user.name },
        home: { id: home.id, name: home.name, ownerId: home.ownerId, members: home.members.map(m => ({ id: m.id, name: m.name })) },
        items: home.items,
        shopping: home.shopping,
        events: home.events,
        stats: home.stats,
        aliases: listAliases(home),
      };
      break;
    case 'alias.list':
      needHome();
      out = { items: listAliases(home), limit: 50 };
      break;
    case 'alias.set': {
      needHome();
      const from = text(data.from);
      const to = text(data.to);
      check(from !== to, 'INVALID', '别名不能指向自身');
      const map = home.aliases || (home.aliases = {});
      let cur = to;
      const seen = new Set([from]);
      for (let i = 0; i < 6; i++) {
        check(!seen.has(cur), 'INVALID', '别名不能形成循环');
        seen.add(cur);
        if (!map[cur]) break;
        cur = map[cur].to;
      }
      map[from] = { to: cur, updatedAt: now };
      home.revision++;
      mutated = true;
      out = { from, to: cur };
      break;
    }
    case 'alias.remove':
      needHome();
      if (home.aliases) delete home.aliases[text(data.from)];
      home.revision++;
      mutated = true;
      out = { ok: true };
      break;
    case 'profile.update':
      user.name = text(data.name, 24);
      if (home) {
        const me = home.members.find(m => m.id === user.id);
        if (me) me.name = user.name;
        home.revision++;
      }
      mutated = true;
      out = { user: publicUser(user) };
      break;
    case 'home.create':
      check(!home, 'ALREADY_HOME', '你已经加入家庭，请先退出当前家庭');
      home = {
        id: makeId('home'), name: text(data.name, 30), ownerId: user.id,
        members: [{ id: user.id, name: user.name }],
        invite: 'DEMO' + Math.random().toString(36).slice(2, 8).toUpperCase(),
        inviteExpires: now + 7 * DAY_MS,
        items: [], shopping: [], events: [], aliases: {}, stats: { days: {} }, revision: 1, createdAt: now,
      };
      state.home = home;
      user.homeId = home.id;
      mutated = true;
      out = { homeId: home.id };
      break;
    case 'home.join': {
      check(!home, 'ALREADY_HOME', '请先退出当前家庭');
      const code = text(data.invite, 40).toUpperCase();
      check(code === 'DEMO8866XM' || (state.home && state.home.invite === code), 'INVALID_INVITE', '演示模式可输入邀请码 DEMO8866XM 加入示范厨房');
      const seeded = buildSeed(now);
      state.home = seeded.home;
      user.homeId = seeded.home.id;
      mutated = true;
      out = { homeId: seeded.home.id };
      break;
    }
    case 'home.rotate':
      needOwner();
      home.invite = 'DEMO' + Math.random().toString(36).slice(2, 8).toUpperCase();
      home.inviteExpires = now + 7 * DAY_MS;
      home.revision++;
      mutated = true;
      out = { invite: home.invite, expiresAt: home.inviteExpires };
      break;
    case 'home.transfer':
      needOwner();
      check(data.memberId !== user.id && home.members.some(m => m.id === data.memberId), 'INVALID', '请选择其他家庭成员');
      home.ownerId = data.memberId;
      home.revision++;
      mutated = true;
      out = { ok: true };
      break;
    case 'home.removeMember':
      needOwner();
      check(data.memberId !== user.id && home.members.some(m => m.id === data.memberId), 'INVALID', '请选择其他家庭成员');
      home.members = home.members.filter(m => m.id !== data.memberId);
      home.events = home.events.map(e => e.actorId === data.memberId ? { ...e, actorId: '', actor: '已离开成员' } : e);
      home.invite = 'DEMO' + Math.random().toString(36).slice(2, 8).toUpperCase();
      home.revision++;
      mutated = true;
      out = { ok: true };
      break;
    case 'home.leave':
      needHome();
      check(home.ownerId !== user.id || home.members.length === 1, 'TRANSFER_REQUIRED', '请先转让家庭管理权，再退出家庭');
      if (home.members.length === 1) state.home = null;
      else home.members = home.members.filter(m => m.id !== user.id);
      user.homeId = '';
      mutated = true;
      out = { ok: true };
      break;
    case 'account.delete':
      disable();
      return { ok: true };
    case 'item.get': {
      needHome();
      const item = home.items.find(i => i.id === data.id);
      check(item, 'NOT_FOUND', '食材不存在或已移除');
      out = { item: { ...item, band: band(item.expiry, now) }, events: home.events.filter(e => e.itemId === item.id) };
      break;
    }
    case 'item.add': {
      needHome();
      check(Array.isArray(data.items) && data.items.length >= 1 && data.items.length <= 20, 'INVALID', '每次可添加 1 至 20 项食材');
      check(home.items.length + data.items.length <= 300, 'LIMIT', '最多保存 300 批在库食材');
      const ids = [];
      for (const raw of data.items) {
        const base = fields(raw);
        if (!base.openedAt) delete base.openedAt;
        const resolved = raw.preserveName === true
          ? { name: base.name, aliasOf: '' }
          : resolveAlias(home, base.name);
        const item = {
          ...base,
          name: resolved.name,
          ...(resolved.aliasOf ? { aliasOf: resolved.aliasOf } : {}),
          quantity: qty(raw.quantity),
          id: makeId('it'),
          version: 1,
          createdAt: now,
        };
        applyEstimate(item, now);
        home.items.push(item);
        record(item, '入库', item.quantity);
        ids.push(item.id);
      }
      home.revision++;
      mutated = true;
      out = { ids };
      break;
    }
    case 'item.update':
    case 'item.change': {
      needHome();
      const item = home.items.find(i => i.id === data.id);
      check(item, 'NOT_FOUND', '食材不存在或已消耗完');
      if (item.version !== data.version) {
        if (action === 'item.update' && Number.isInteger(data.version) && data.base && typeof data.base === 'object') {
          const incoming = fields(data);
          const base = fields(data.base);
          const normVal = (obj, k) => (k === 'openedAt' ? (obj[k] || '') : obj[k]);
          const changed = [];
          const conflicts = [];
          for (const k of EDITABLE_FIELDS) {
            if (k === 'openedAt' && incoming.openedAt === undefined && base.openedAt === undefined) continue;
            const incV = normVal(incoming, k);
            const baseV = normVal(base, k);
            const curV = normVal(item, k);
            if (incV === baseV) continue;
            if (curV !== baseV && curV !== incV) conflicts.push(k);
            else changed.push(k);
          }
          if (!conflicts.length) {
            for (const k of changed) {
              const incV = normVal(incoming, k);
              if (k === 'openedAt' && !incV) delete item.openedAt;
              else item[k] = incV;
            }
            if (changed.includes('expiry') || changed.includes('source')) applyEstimate(item, now);
            record(item, '修改资料', 0);
            item.version++;
            home.revision++;
            mutated = true;
            out = { ok: true, merged: true, mergedFields: changed };
            break;
          }
          throw fail('CONFLICT', '食材资料已被更新，请核对最新内容后再试', {
            latest: { ...item, band: band(item.expiry, now) },
            conflictFields: conflicts,
          });
        }
        throw fail('CONFLICT', '库存已更新，请核对最新数量后再试', {
          latest: { ...item, band: band(item.expiry, now) },
        });
      }
      if (action === 'item.update') {
        Object.assign(item, fields(data));
        if (!item.openedAt) delete item.openedAt;
        applyEstimate(item, now);
        record(item, '修改资料', 0);
      } else {
        check(['消耗', '丢弃', '盘点'].includes(data.kind), 'INVALID', '操作不正确');
        const n = qty(data.quantity, data.kind === '盘点');
        check(data.kind === '盘点' || n <= item.quantity, 'INVALID', '数量超过当前库存');
        const next = data.kind === '盘点' ? n : Math.round((item.quantity - n) * 1e6) / 1e6;
        record(item, data.kind, data.kind === '盘点' ? Math.round((next - item.quantity) * 1e6) / 1e6 : n);
        item.quantity = next;
      }
      item.version++;
      home.items = home.items.filter(i => i.quantity > 0);
      home.revision++;
      mutated = true;
      out = { ok: true };
      break;
    }
    case 'shopping.add': {
      needHome();
      const name = text(data.name);
      if (home.shopping.some(i => !i.done && i.name === name)) {
        out = { ok: true, duplicate: true };
        break;
      }
      check(home.shopping.length < 100, 'LIMIT', '采购清单已满');
      home.shopping.unshift({ id: makeId('sh'), name, done: false, version: 1, createdAt: now });
      home.revision++;
      mutated = true;
      out = { ok: true };
      break;
    }
    case 'shopping.set':
    case 'shopping.remove': {
      needHome();
      const row = home.shopping.find(i => i.id === data.id);
      check(row, 'NOT_FOUND', '采购项已移除');
      if (row.version !== data.version) {
        throw fail('CONFLICT', '采购清单已更新，已刷新最新状态', { latest: { id: row.id, name: row.name, done: row.done, version: row.version } });
      }
      if (action === 'shopping.remove') home.shopping = home.shopping.filter(i => i.id !== row.id);
      else { check(typeof data.done === 'boolean', 'INVALID', '采购状态不正确'); row.done = data.done; row.version++; }
      home.revision++;
      mutated = true;
      out = { ok: true };
      break;
    }
    default:
      throw fail('NOT_FOUND', '接口不存在');
  }

  if (mutated) {
    if (key) {
      if (!state.receipts) state.receipts = {};
      state.receipts[key] = { fp: JSON.stringify({ action, data }), result: clone(out) };
      const keys = Object.keys(state.receipts);
      if (keys.length > 60) {
        for (const old of keys.slice(0, keys.length - 60)) delete state.receipts[old];
      }
    }
    saveState(state);
  }
  return clone(out);
}

function triggerReminder(nowMs = Date.now()) {
  const state = loadState();
  const user = state.user;
  const home = user && user.homeId && state.home && state.home.id === user.homeId ? state.home : null;
  const r = (user && user.reminder) || {};
  if (!home || r.state !== 'pending' || !(r.expiresAt > nowMs)) {
    return { dispatched: false, reason: 'NOT_SUBSCRIBED', message: '当前尚未登记待发送的提醒，请先点击订阅。' };
  }
  const foods = (home.items || [])
    .filter(i => i.quantity > 0 && ['urgent', 'soon'].includes(band(i.expiry, nowMs)))
    .sort((a, b) => String(a.expiry || '').localeCompare(String(b.expiry || '')));
  if (!foods.length) {
    return {
      dispatched: false,
      reason: 'NO_EXPIRING',
      message: '当前冰箱里没有今天或 3 天内到期的食材，按静默规则本次不会发送打扰通知。',
    };
  }
  const today = dayKey(nowMs);
  const days = Math.max(0, Math.round((Date.parse(foods[0].expiry + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / DAY_MS));
  const payload = {
    title: '冰箱临期食材',
    expiry: foods[0].expiry,
    batches: foods.length,
    days,
    note: '数量按临期批次计，请及时查看',
    sentAt: nowMs,
    sampleNames: foods.slice(0, 3).map(f => f.name),
  };
  user.reminder = {
    state: 'off',
    result: 'sent',
    finishedAt: nowMs,
    lastSentDay: today,
    lastMessage: payload,
  };
  saveState(state);
  return { dispatched: true, message: payload };
}

module.exports = {
  DEMO_FLAG_KEY,
  DEMO_STATE_KEY,
  DEMO_UID,
  DEMO_REMINDER_TEMPLATE_ID,
  isEnabled,
  enable,
  reset,
  disable,
  handle,
  getVisionSample,
  triggerReminder,
  buildSeed,
};
