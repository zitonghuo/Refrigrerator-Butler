const units = ['个', 'g', 'kg', '斤', 'mL', 'L', '颗', '根', '棵', '片', '块', '份', '把', '盒', '袋', '瓶', '包', '罐', '听', '串', '条'];
function suggestedUnit(name) {
  if (/牛奶|酸奶|豆浆|果汁|酱油|食用油|醋|饮料/.test(name)) return 'mL';
  if (/鸡蛋|鸭蛋|鹅蛋|皮蛋|肉包/.test(name)) return '个';
  if (/肉|牛排|排骨|里脊|五花|牛腩|鸡胸|鸡腿|鸡翅|火腿|培根|鱼|虾|蘑菇|大米|面粉/.test(name)) return 'g';
  if (/菠菜|香菜|韭菜|小葱/.test(name)) return '把';
  if (/黄瓜|胡萝卜|玉米|大葱/.test(name)) return '根';
  return '个';
}
const PANTRY_RE = /^盐$|大米|丝苗米|香米|东北米|籼米|粳米|小米|糯米(?!饭)|糙米|黑米|面粉|糯米粉|粘米粉|淀粉|挂面|方便面|泡面|酸菜面|意面|意大利面|食用油|花生油|橄榄油|菜籽油|调和油|香油|芝麻油|酱油|生抽|老抽|豉油|鱼露|陈醋|米醋|白醋|香醋|料酒|白糖|冰糖|红糖|食盐|海盐|食用盐|细盐|加碘盐|蜂蜜|味精|鸡精|胡椒粉|花椒|八角|桂皮|干辣椒|牛肉干|猪肉脯|肉松|奶粉|干货|干香菇|干木耳|干腐竹|腐竹|粉丝|粉条|紫菜|绿豆(?!芽|沙|糕)|红豆(?!沙|糕|包)|黄豆(?!芽|酱|浆)|红枣|枸杞|桂圆干|葡萄干|坚果|核桃|杏仁|花生(?!酱)|瓜子|腰果|茶叶|咖啡|饼干|薯片|巧克力|糖果|罐头|午餐肉|豆豉鲮鱼|纯牛奶|常温奶|灭菌乳|矿泉水|纯净水|农夫山泉|怡宝|百岁山|吐司|全麦面包|切片面包|土豆|马铃薯|洋芋|红薯|地瓜|番薯|紫薯|洋葱|大蒜|蒜头|生姜|老姜/;
const CHILLED_RE = /冰鲜|冷鲜|鲜肉|卤|熟食|烧鸡|烤鸭|火腿|培根|烤肠|香肠/;
const FROZEN_RE = /速冻|冷冻|水饺|饺子|汤圆|馄饨|抄手|云吞|手抓饼|冰淇淋|冰激凌|雪糕|冷饮|冰棒|虾仁|虾滑|八爪鱼|鱿鱼|章鱼|鱼丸|贡丸|牛肉丸|肉丸|鱼豆腐|蟹棒|蟹柳|牛排|牛腩|牛腱|牛肉卷|羊排|羊肉卷|肥牛|排骨|五花肉|梅花肉|里脊|肉馅|鸡胸|鸡腿|鸡翅|鸡爪|鸭腿|鸭翅|鱼块|鳕鱼|冻虾|冻肉|冻玉米/;

function suggestedLocation(name) {
  const n = typeof name === 'string' ? name.trim() : '';
  if (!n) return '冷藏';
  if (PANTRY_RE.test(n)) return '常温';
  if (CHILLED_RE.test(n)) return '冷藏';
  if (FROZEN_RE.test(n)) return '冷冻';
  return '冷藏';
}
function prepareFood(food) {
  if (food && (food.receiptLine || food.preserveName || (food.unitChosen && food.unit))) {
    return {
      ...food,
      location: food.location || '冷藏',
      unit: food.unit || '个',
      unitChosen: true,
    };
  }
  const location = food.location || suggestedLocation(food.name || '');
  if (food.quantity && food.unit) return { ...food, location, unitChosen: true };
  return { ...food, location, unit: suggestedUnit(food.name || ''), unitChosen: false };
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
    qtyPresets: quickQtyPresets(unit),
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

function quickQtyPresets(unit) {
  const u = typeof unit === 'string' ? unit.trim() : '';
  if (/^(?:g|克)$/i.test(u)) return ['200', '300', '500', '1000'];
  if (/^(?:mL|毫升)$/i.test(u)) return ['250', '500', '1000'];
  if (/^(?:kg|斤|L|千克|公斤|升)$/i.test(u)) return ['0.5', '1', '2'];
  return ['1', '2', '3', '5'];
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

// Post-opening shelf-life guidance: once a sealed package is opened, real-life
// freshness windows shrink dramatically (and many pantry items should move to chilled).
const OPENED_SHELF_RULES = [
  { rule: '鲜奶/植物奶', test: /鲜奶|巴氏奶|纯牛奶|常温奶|灭菌乳|牛奶|牛乳|豆浆|豆奶|燕麦奶|椰奶/, days: 3, location: '冷藏', reason: '奶类开封后易滋生细菌，建议冷藏并在 3 天内饮完。' },
  { rule: '酸奶/奶油', test: /酸奶|乳酸菌|养乐多|奶油|淡奶油|炼乳/, days: 3, location: '冷藏', reason: '酸奶与奶油开封后建议密封冷藏，3 天内吃完。' },
  { rule: '开封饮品', test: /鲜榨|果汁|橙汁|柠檬茶|冻柠茶|奶茶|茶饮|凉茶|咖啡|冷萃|气泡水|可乐|雪碧|苏打水|椰子水|饮料/, days: 2, location: '冷藏', reason: '饮品开封后风味流失快，建议冷藏并在 2 天内饮完。' },
  { rule: '熟食/罐头', test: /熟食|卤|烧鸡|烤鸭|火腿|培根|午餐肉|烤肠|香肠|罐头|豆豉鲮鱼/, days: 3, location: '冷藏', reason: '熟食、肉肠与罐头开封后建议密封冷藏，3 天内食用。' },
  { rule: '豆制品', test: /豆腐花|豆腐|豆干|豆皮|千张|百叶|素鸡|豆泡/, days: 2, location: '冷藏', reason: '豆制品开封后易变质，建议冷藏并在 2 天内吃完。' },
  { rule: '烘焙主食', test: /吐司|面包|蛋糕|糕点|蛋挞|泡芙|布丁|馒头|包子/, days: 2, location: '', reason: '烘焙与主食开封后易受潮老化，建议密封并在 2 天内吃完。' },
  { rule: '酱料/蚝油', test: /蚝油|海鲜酱|番茄酱|沙拉酱|芝麻酱|花生酱|豆瓣酱|甜面酱|腐乳|老干妈|辣椒酱|蒜蓉酱|黄豆酱|果酱/, days: 30, location: '冷藏', reason: '蚝油与酱料开封后在常温易发霉，建议转冷藏并 30 天内用完。' },
  { rule: '酿造调味', test: /酱油|生抽|老抽|豉油|鱼露|料酒|醋/, days: 60, location: '冷藏', reason: '酿造调味品开封后建议拧紧避光或冷藏，约 60 天内风味更佳。' },
  { rule: '奶酪/黄油', test: /奶酪|芝士|干酪|马苏里拉|黄油/, days: 14, location: '冷藏', reason: '奶酪黄油开封后建议密封冷藏，14 天内食用。' },
  { rule: '腌渍小菜', test: /泡菜|酸菜|榨菜|咸菜|梅干菜|萝卜干|橄榄菜|腌黄瓜|咸鸭蛋|皮蛋/, days: 7, location: '冷藏', reason: '腌渍小菜开封后建议冷藏并在 7 天内吃完。' },
  { rule: '速冻食品', test: /速冻|冷冻|水饺|饺子|汤圆|馄饨|手抓饼|丸子|虾仁|牛排|肥牛/, days: 14, location: '冷冻', reason: '速冻品开袋后易风干串味，建议扎紧袋口冷冻 14 天内吃完。' },
  { rule: '零食/干货', test: /饼干|薯片|坚果|核桃|杏仁|花生|瓜子|腰果|牛肉干|猪肉脯|肉松|奶粉|干货|咖啡粉|茶叶/, days: 14, location: '常温', reason: '干货零食开封后易受潮，建议密封并在 14 天内吃完。' },
  { rule: '食用油', test: /食用油|花生油|橄榄油|菜籽油|调和油|香油|芝麻油/, days: 60, location: '常温', reason: '食用油开封后易氧化，建议避光拧紧并在 60 天内用完。' },
];

function openedShelfSuggestion(name, currentLocation = '冷藏', currentExpiry = '', nowMs = Date.now()) {
  const n = typeof name === 'string' ? name.trim() : '';
  const curLoc = ['冷藏', '冷冻', '常温'].includes(currentLocation) ? currentLocation : '冷藏';
  const hit = OPENED_SHELF_RULES.find(r => r.test.test(n));
  let ruleName = hit ? hit.rule : '一般开封食材';
  let days = hit ? hit.days : (curLoc === '冷冻' ? 14 : curLoc === '常温' ? 5 : 3);
  let targetLocation = hit ? (hit.location || curLoc) : (curLoc === '冷冻' ? '冷冻' : '冷藏');
  let reason = hit
    ? hit.reason
    : (curLoc === '冷冻' ? '开袋冷冻食材易串味风干，建议封口并在 14 天内吃完。' : '食材开封后新鲜期缩短，建议冷藏并在 ' + days + ' 天内尽快吃完。');

  const todayIso = addDaysIso(0, nowMs);
  const candidateExpiry = addDaysIso(days, nowMs);
  const hasValidExpiry = typeof currentExpiry === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(currentExpiry);
  // Never extend expiry past the original printed/saved date.
  const keepOriginalEarlier = hasValidExpiry && currentExpiry <= candidateExpiry;
  const suggestedExpiry = keepOriginalEarlier ? currentExpiry : candidateExpiry;
  const shortened = !hasValidExpiry || candidateExpiry < currentExpiry;
  const suggestMoveToChilled = curLoc === '常温' && targetLocation === '冷藏';

  return {
    todayIso,
    ruleName,
    days,
    reason,
    targetLocation,
    suggestMoveToChilled,
    candidateExpiry,
    suggestedExpiry,
    shortened,
    keepOriginalEarlier,
  };
}

function formatOpenedDays(openedAt, nowMs = Date.now()) {
  if (typeof openedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(openedAt)) return '';
  const todayIso = addDaysIso(0, nowMs);
  const diff = Math.round((Date.parse(todayIso + 'T00:00:00Z') - Date.parse(openedAt + 'T00:00:00Z')) / 86400000);
  if (!Number.isFinite(diff) || diff <= 0) return '今天开封';
  if (diff === 1) return '昨天开封';
  return '已开封 ' + diff + ' 天';
}

module.exports = { units, suggestedUnit, suggestedLocation, prepareFood, assessFood, summarizeFoods, sortFoodsForReview, addDaysIso, quickQtyPresets, unitStep, stepQuantity, eventTone, formatTime, formatClock, openedShelfSuggestion, formatOpenedDays };
