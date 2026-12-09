const { addDaysIso } = require('./food-units');

const BOOK_PREFIX = 'barcode-book-v1-';
const MAX_SAVED_BARCODES = 200;
const VALID_LOCATIONS = ['冷藏', '冷冻', '常温'];

// Common Chinese supermarket packaged food EAN-13 catalog (offline, zero API).
// Household-remembered entries always take precedence over this built-in fallback.
const BUILTIN_BARCODES = {
  '6907992512570': { name: '伊利纯牛奶250mL', unit: '盒', location: '常温', shelfDays: 180 },
  '6901285991219': { name: '蒙牛纯牛奶250mL', unit: '盒', location: '常温', shelfDays: 180 },
  '6907992101286': { name: '伊利金典纯牛奶250mL', unit: '盒', location: '常温', shelfDays: 180 },
  '6901285991424': { name: '蒙牛特仑苏纯牛奶250mL', unit: '盒', location: '常温', shelfDays: 180 },
  '6902083881405': { name: '光明优倍鲜牛奶950mL', unit: '盒', location: '冷藏', shelfDays: 7 },
  '6907992512884': { name: '伊利安慕希酸奶205g', unit: '盒', location: '常温', shelfDays: 150 },
  '6920586200017': { name: '养乐多活性乳酸菌100mL', unit: '瓶', location: '冷藏', shelfDays: 30 },
  '6902538004045': { name: '旺仔牛奶245mL', unit: '罐', location: '常温', shelfDays: 270 },
  '6921168509256': { name: '农夫山泉饮用天然水550mL', unit: '瓶', location: '常温', shelfDays: 365 },
  '6928804011142': { name: '可口可乐330mL', unit: '罐', location: '常温', shelfDays: 365 },
  '6925303721367': { name: '统一阿萨姆奶茶500mL', unit: '瓶', location: '常温', shelfDays: 270 },
  '4891028164207': { name: '维他柠檬茶250mL', unit: '盒', location: '常温', shelfDays: 365 },
  '6956367335552': { name: '王老吉凉茶310mL', unit: '罐', location: '常温', shelfDays: 365 },
  '6970292490018': { name: '元气森林白桃气泡水480mL', unit: '瓶', location: '常温', shelfDays: 270 },
  '6921168593910': { name: '东方树叶茉莉花茶500mL', unit: '瓶', location: '常温', shelfDays: 270 },
  '6902265310018': { name: '海天金标生抽500mL', unit: '瓶', location: '常温', shelfDays: 365 },
  '6902265210011': { name: '海天草菇老抽500mL', unit: '瓶', location: '常温', shelfDays: 365 },
  '6902265510012': { name: '海天上等蚝油520g', unit: '瓶', location: '冷藏', shelfDays: 180 },
  '6901988100024': { name: '李锦记蒸鱼豉油410mL', unit: '瓶', location: '常温', shelfDays: 365 },
  '6901059001014': { name: '恒顺香醋500mL', unit: '瓶', location: '常温', shelfDays: 365 },
  '6921804700756': { name: '老干妈风味豆豉280g', unit: '瓶', location: '冷藏', shelfDays: 180 },
  '6902890210015': { name: '金龙鱼食用调和油1.8L', unit: '瓶', location: '常温', shelfDays: 365 },
  '6920459905018': { name: '康师傅红烧牛肉面', unit: '包', location: '常温', shelfDays: 180 },
  '6925303730017': { name: '统一老坛酸菜牛肉面', unit: '包', location: '常温', shelfDays: 180 },
  '6901668001019': { name: '三全猪肉白菜水饺500g', unit: '袋', location: '冷冻', shelfDays: 180 },
  '6920238081018': { name: '湾仔码头鲜美玉米蔬菜猪肉水饺720g', unit: '袋', location: '冷冻', shelfDays: 180 },
  '6901236341582': { name: '双汇王中王火腿肠', unit: '袋', location: '常温', shelfDays: 90 },
  '6901668052011': { name: '三全黑芝麻汤圆400g', unit: '袋', location: '冷冻', shelfDays: 180 },
  '6901028180016': { name: '桃李醇熟切片面包', unit: '袋', location: '常温', shelfDays: 5 },
  '6901668009121': { name: '奥利奥原味夹心饼干', unit: '盒', location: '常温', shelfDays: 180 },
};

const DEMO_BARCODES = [
  { code: '6907992512570', label: '伊利纯牛奶250mL（内置品库）' },
  { code: '6902265310018', label: '海天金标生抽500mL（内置品库）' },
  { code: '6901668001019', label: '三全猪肉白菜水饺500g（内置品库）' },
  { code: '6939999000123', label: '新条码 6939999000123（体验首次录入自动记忆）' },
];

function normalizeBarcode(raw) {
  if (raw == null) return '';
  const cleaned = String(raw).trim().replace(/[\s-]+/g, '');
  return /^\d{8,14}$/.test(cleaned) ? cleaned : '';
}

function storageKey(homeId) {
  const safe = typeof homeId === 'string' && homeId.trim() ? homeId.trim() : 'default';
  return BOOK_PREFIX + safe;
}

function loadBook(homeId) {
  try {
    if (typeof wx === 'undefined' || typeof wx.getStorageSync !== 'function') return {};
    const raw = wx.getStorageSync(storageKey(homeId));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function saveBook(homeId, book) {
  try {
    if (typeof wx === 'undefined' || typeof wx.setStorageSync !== 'function') return;
    const entries = Object.entries(book || {})
      .filter(([code, v]) => normalizeBarcode(code) && v && typeof v.name === 'string' && v.name.trim())
      .sort((a, b) => (Number(b[1].updatedAt) || 0) - (Number(a[1].updatedAt) || 0))
      .slice(0, MAX_SAVED_BARCODES);
    wx.setStorageSync(storageKey(homeId), Object.fromEntries(entries));
  } catch { /* ignore storage quota failures */ }
}

function clearBook(homeId) {
  try {
    if (typeof wx !== 'undefined' && typeof wx.removeStorageSync === 'function') {
      wx.removeStorageSync(storageKey(homeId));
    }
  } catch { /* ignore */ }
}

function computeShelfDays(expiry, nowMs = Date.now()) {
  if (typeof expiry !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) return 0;
  const todayIso = new Date(nowMs + 8 * 3600000).toISOString().slice(0, 10);
  const diffMs = Date.parse(expiry + 'T00:00:00Z') - Date.parse(todayIso + 'T00:00:00Z');
  if (!Number.isFinite(diffMs)) return 0;
  const days = Math.round(diffMs / 86400000);
  return days >= 1 && days <= 730 ? days : 0;
}

function lookupBarcode(rawCode, homeId) {
  const code = normalizeBarcode(rawCode);
  if (!code) return null;
  const book = loadBook(homeId);
  const remembered = book[code];
  if (remembered && typeof remembered.name === 'string' && remembered.name.trim()) {
    return {
      code,
      name: remembered.name.trim().slice(0, 80),
      unit: typeof remembered.unit === 'string' && remembered.unit.trim() ? remembered.unit.trim().slice(0, 12) : '个',
      location: VALID_LOCATIONS.includes(remembered.location) ? remembered.location : '冷藏',
      shelfDays: Number.isInteger(remembered.shelfDays) && remembered.shelfDays > 0 ? remembered.shelfDays : 0,
      origin: 'memory',
      originLabel: '家庭条码记忆',
    };
  }
  const builtin = BUILTIN_BARCODES[code];
  if (builtin) {
    return {
      code,
      name: builtin.name,
      unit: builtin.unit,
      location: builtin.location,
      shelfDays: builtin.shelfDays || 0,
      origin: 'builtin',
      originLabel: '内置常见品库',
    };
  }
  return {
    code,
    name: '',
    unit: '个',
    location: '冷藏',
    shelfDays: 0,
    origin: 'new',
    originLabel: '首次扫码',
  };
}

function rememberBarcode(homeId, entry, nowMs = Date.now()) {
  const code = normalizeBarcode(entry && entry.code);
  const name = typeof entry?.name === 'string' ? entry.name.trim().slice(0, 80) : '';
  if (!code || !name) return null;
  const unit = typeof entry?.unit === 'string' && entry.unit.trim() ? entry.unit.trim().slice(0, 12) : '个';
  const location = VALID_LOCATIONS.includes(entry?.location) ? entry.location : '冷藏';
  const book = loadBook(homeId);
  const prev = book[code];
  let shelfDays = Number.isInteger(entry?.shelfDays) && entry.shelfDays >= 1 && entry.shelfDays <= 730
    ? entry.shelfDays
    : computeShelfDays(entry?.expiry || '', nowMs);
  if (!shelfDays && prev && Number.isInteger(prev.shelfDays) && prev.shelfDays > 0) {
    shelfDays = prev.shelfDays;
  }
  const record = { name, unit, location, shelfDays, updatedAt: nowMs };
  book[code] = record;
  saveBook(homeId, book);
  return { code, ...record };
}

function buildBarcodeRow(match, nowMs = Date.now()) {
  if (!match || !match.code) return null;
  if (match.origin === 'memory' || match.origin === 'builtin') {
    const expiry = match.shelfDays > 0 ? addDaysIso(match.shelfDays, nowMs) : '';
    return {
      name: match.name,
      quantity: 1,
      unit: match.unit || '个',
      unitChosen: true,
      preserveName: true,
      location: VALID_LOCATIONS.includes(match.location) ? match.location : '冷藏',
      expiry,
      source: expiry ? 'estimate' : 'manual',
      barcode: match.code,
      barcodeOrigin: match.origin,
      barcodeHint: '条码 ' + match.code + ' · 来自' + match.originLabel + (match.shelfDays > 0 ? '（参考 ' + match.shelfDays + ' 天）' : ''),
    };
  }
  return {
    name: '',
    quantity: 1,
    unit: '个',
    unitChosen: false,
    preserveName: true,
    location: '冷藏',
    expiry: '',
    source: 'manual',
    barcode: match.code,
    barcodeOrigin: 'new',
    barcodeHint: '新条码 ' + match.code + ' · 本次入库后将自动记住品名与规格',
  };
}

function applyBarcodeToList(list, match, nowMs = Date.now()) {
  const rows = Array.isArray(list) ? list.slice() : [];
  if (!match || !match.code) return { list: rows, action: 'invalid', index: -1 };
  const existingIdx = rows.findIndex(r => r && r.barcode === match.code);
  if (existingIdx >= 0) {
    const cur = Number(rows[existingIdx].quantity);
    const nextQty = Number.isFinite(cur) && cur > 0 ? Math.round((cur + 1) * 1000) / 1000 : 1;
    rows[existingIdx] = { ...rows[existingIdx], quantity: nextQty };
    return { list: rows, action: 'incremented', index: existingIdx };
  }
  const nextRow = buildBarcodeRow(match, nowMs);
  const blankIdx = rows.findIndex(r => r && !(r.name || '').trim() && !r.barcode && !r.mediaId);
  if (blankIdx >= 0) {
    rows[blankIdx] = nextRow;
    return { list: rows, action: 'filled', index: blankIdx };
  }
  if (rows.length >= 20) return { list: rows, action: 'full', index: -1 };
  rows.push(nextRow);
  return { list: rows, action: 'appended', index: rows.length - 1 };
}

module.exports = {
  BOOK_PREFIX,
  BUILTIN_BARCODES,
  DEMO_BARCODES,
  normalizeBarcode,
  storageKey,
  loadBook,
  clearBook,
  computeShelfDays,
  lookupBarcode,
  rememberBarcode,
  buildBarcodeRow,
  applyBarcodeToList,
};
