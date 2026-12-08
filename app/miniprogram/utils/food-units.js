const units = ['个', 'g', 'kg', '斤', 'mL', 'L', '颗', '根', '棵', '片', '块', '份', '把', '盒', '袋', '瓶', '包'];
function suggestedUnit(name) {
  if (/牛奶|酸奶|豆浆|果汁|酱油|食用油|醋|饮料/.test(name)) return 'mL';
  if (/鸡蛋|鸭蛋|鹅蛋|皮蛋|肉包/.test(name)) return '个';
  if (/肉|牛排|排骨|里脊|五花|牛腩|鸡胸|鸡腿|鸡翅|火腿|培根|鱼|虾|蘑菇|大米|面粉/.test(name)) return 'g';
  if (/菠菜|香菜|韭菜|小葱/.test(name)) return '把';
  if (/黄瓜|胡萝卜|玉米|大葱/.test(name)) return '根';
  return '个';
}
function prepareFood(food) {
  if (food.quantity && food.unit) return { ...food, unitChosen: true };
  return { ...food, unit: suggestedUnit(food.name), unitChosen: false };
}

function assessFood(food, options = {}) {
  const allowZero = options.allowZero === true;
  const name = typeof food?.name === 'string' ? food.name.trim() : '';
  const unit = typeof food?.unit === 'string' ? food.unit.trim() : '';
  const rawQty = food?.quantity === '' || food?.quantity == null ? '' : String(food.quantity).trim();
  const numQty = Number(rawQty);
  const missingName = !name;
  const missingQty = rawQty === '' || !Number.isFinite(numQty) || (allowZero ? numQty < 0 : numQty <= 0);
  const missingUnit = !unit;
  const missingDate = !((food?.expiry || '').trim()) && food?.source !== 'estimate';

  const hasConflict = Boolean((Array.isArray(food?.conflictIds) && food.conflictIds.length) || Number(food?.conflictCount) > 0);
  const hasAlternative = Boolean(Array.isArray(food?.alternatives) && food.alternatives.length);
  const shortReceipt = Boolean(food?.receiptLine && name.length === 1);
  const uncounted = Boolean(food?.countNote && /未获得可核对|计数暂不可用/.test(food.countNote));

  const isMissing = missingName || missingQty || missingUnit;
  const isUncertain = hasConflict || hasAlternative || shortReceipt || uncounted;
  const reasons = [];
  if (missingName) reasons.push('缺名称');
  if (missingQty) reasons.push('待填数量');
  if (missingUnit) reasons.push('缺单位');
  if (hasConflict) reasons.push('归属争议');
  else if (hasAlternative) reasons.push('有备选名');
  if (shortReceipt) reasons.push('疑似漏字');
  if (uncounted && !missingQty) reasons.push('无检测框');

  const reviewState = isMissing ? 'missing' : isUncertain ? 'uncertain' : 'ready';
  const stateBadge = reviewState === 'missing'
    ? (missingQty && !missingName && !missingUnit ? '待补数量' : '信息未填')
    : reviewState === 'uncertain'
      ? (hasConflict ? '归属争议' : shortReceipt ? '疑似漏字' : hasAlternative ? '请核对名称' : '请核对数量')
      : '已就绪';

  return {
    missingName,
    missingQty,
    missingUnit,
    missingDate,
    hasConflict,
    hasAlternative,
    shortReceipt,
    uncounted,
    isMissing,
    isUncertain,
    needsAttention: isMissing || isUncertain,
    reviewState,
    stateBadge,
    reasons,
  };
}

function summarizeFoods(foods, options = {}) {
  const list = Array.isArray(foods) ? foods : [];
  let missing = 0;
  let uncertain = 0;
  let ready = 0;
  let noDate = 0;
  const decorated = list.map((row, idx) => {
    const _ui = assessFood(row, options);
    if (_ui.reviewState === 'missing') missing++;
    else if (_ui.reviewState === 'uncertain') uncertain++;
    else ready++;
    if (_ui.missingDate) noDate++;
    return { ...row, _ui, _origIndex: idx };
  });
  return {
    foods: decorated,
    summary: { total: list.length, missing, uncertain, ready, attention: missing + uncertain, noDate },
  };
}

function sortFoodsForReview(foods) {
  const rank = { missing: 0, uncertain: 1, ready: 2 };
  return [...(Array.isArray(foods) ? foods : [])]
    .map((item, idx) => ({ item, idx, r: rank[assessFood(item).reviewState] ?? 2 }))
    .sort((a, b) => a.r - b.r || a.idx - b.idx)
    .map(entry => entry.item);
}

function addDaysIso(days, nowMs = Date.now()) {
  const bj = new Date(nowMs + 8 * 3600000);
  bj.setUTCDate(bj.getUTCDate() + Number(days || 0));
  return bj.toISOString().slice(0, 10);
}

function unitStep(unit) {
  const u = typeof unit === 'string' ? unit.trim() : '';
  if (/^(?:g|mL|克|毫升)$/i.test(u)) return 50;
  if (/^(?:kg|斤|L|千克|公斤|升)$/i.test(u)) return 0.5;
  return 1;
}

function stepQuantity(current, delta, min = 1, unit = '') {
  const dir = Number(delta) < 0 ? -1 : 1;
  const step = unit ? unitStep(unit) : Math.abs(Number(delta) || 1);
  const floor = min === 0 ? 0 : (step < 1 ? step : step >= 10 ? Math.min(10, step) : min);
  const raw = current === '' || current == null ? '' : String(current).trim();
  const parsed = Number(raw);
  if (raw === '' || !Number.isFinite(parsed)) {
    return dir > 0 ? String(Math.max(floor, step)) : String(floor);
  }
  const next = Math.round((parsed + dir * step) * 1e6) / 1e6;
  return String(Math.max(floor, next));
}

function eventTone(kind) {
  if (kind === '入库') return 'ok';
  if (kind === '消耗') return 'fresh';
  if (kind === '丢弃') return 'missing';
  if (kind === '盘点') return 'week';
  return '';
}

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

function toTimestamp(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string' && value.trim()) return Date.parse(value);
  return NaN;
}

// Consistent Beijing-time (UTC+8) formatting across iOS, Android, and DevTools.
function formatTime(value, nowMs = Date.now()) {
  const ms = toTimestamp(value);
  if (!Number.isFinite(ms)) return '';
  const diff = nowMs - ms;
  if (diff >= 0 && diff < 60000) return '刚刚';
  if (diff >= 0 && diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
  const offset = 8 * 3600000;
  const target = new Date(ms + offset);
  const now = new Date(nowMs + offset);
  const targetDay = target.toISOString().slice(0, 10);
  const nowDay = now.toISOString().slice(0, 10);
  const yestDay = new Date(nowMs + offset - 86400000).toISOString().slice(0, 10);
  const hm = pad2(target.getUTCHours()) + ':' + pad2(target.getUTCMinutes());
  if (targetDay === nowDay) return '今天 ' + hm;
  if (targetDay === yestDay) return '昨天 ' + hm;
  if (target.getUTCFullYear() === now.getUTCFullYear()) {
    return pad2(target.getUTCMonth() + 1) + '-' + pad2(target.getUTCDate()) + ' ' + hm;
  }
  return targetDay + ' ' + hm;
}

function formatClock(value, nowMs = Date.now()) {
  const ms = toTimestamp(value);
  if (!Number.isFinite(ms)) return '';
  const offset = 8 * 3600000;
  const target = new Date(ms + offset);
  const now = new Date(nowMs + offset);
  const hm = pad2(target.getUTCHours()) + ':' + pad2(target.getUTCMinutes());
  if (target.toISOString().slice(0, 10) === now.toISOString().slice(0, 10)) return hm;
  return pad2(target.getUTCMonth() + 1) + '-' + pad2(target.getUTCDate()) + ' ' + hm;
}

module.exports = { units, suggestedUnit, prepareFood, assessFood, summarizeFoods, sortFoodsForReview, addDaysIso, unitStep, stepQuantity, eventTone, formatTime, formatClock };
