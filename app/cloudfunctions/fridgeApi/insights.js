'use strict';
// Pure business helpers for reports, recipes and daily todos.
// They never touch the database: service.js loads the home document and persists it.

const DAY = 86400000;
const ZONE = 8 * 3600000; // Asia/Shanghai, fixed offset (no DST)
const MAX_STATS_DAYS = 60;
const BUCKETS = ['in', 'consume', 'discard', 'adjust'];
const WRITE_KINDS = { '入库': 'in', '消耗': 'consume', '丢弃': 'discard', '盘点': 'adjust' };
const LOCATIONS = ['冷藏', '冷冻', '常温'];

const round = value => Math.round(value * 1e6) / 1e6;
const dayKey = ms => new Date(ms + ZONE).toISOString().slice(0, 10);

function band(expiry, now) {
  if (!expiry) return 'unknown';
  const days = (Date.parse(expiry + 'T23:59:59+08:00') - now) / 86400000;
  return days < 0 ? 'expired' : days <= 1 ? 'urgent' : days <= 3 ? 'soon' : days <= 7 ? 'week' : 'fresh';
}

function emptyBucket() { return { count: 0, units: {} }; }
function emptyTotals() {
  return { in: emptyBucket(), consume: emptyBucket(), discard: emptyBucket(), adjust: emptyBucket(), nearExpiryConsumed: emptyBucket() };
}
function addUnits(target, units, factor = 1) {
  for (const [unit, value] of Object.entries(units || {})) target[unit] = round((target[unit] || 0) + value * factor);
}
function addBucket(target, source) {
  target.count += source.count;
  addUnits(target.units, source.units);
}
function bucketOf(entry, name) {
  if (!entry[name]) entry[name] = emptyBucket();
  return entry[name];
}

// Accumulates one operation into home.stats. Called from service.record() inside the transaction.
function recordStats(home, item, kind, amount, now) {
  const key = WRITE_KINDS[kind];
  if (!key) return; // edits such as '修改资料' do not change stock
  const quantity = Number(amount);
  if (!Number.isFinite(quantity)) return;
  if (!home.stats || typeof home.stats !== 'object') home.stats = { since: now, days: {} };
  if (!home.stats.days || typeof home.stats.days !== 'object') home.stats.days = {};
  const day = dayKey(now);
  if (!home.stats.days[day]) home.stats.days[day] = {};
  const entry = home.stats.days[day];
  const bucket = bucketOf(entry, key);
  bucket.count += 1;
  addUnits(bucket.units, { [item.unit]: quantity });
  // "临期消耗" means the batch was already in today/3-day window when consumed.
  if (kind === '消耗' && ['urgent', 'soon'].includes(band(item.expiry, now))) {
    const near = bucketOf(entry, 'nearExpiryConsumed');
    near.count += 1;
    addUnits(near.units, { [item.unit]: quantity });
  }
  // Bound the document: keep a rolling window of daily stats.
  const cutoff = dayKey(now - MAX_STATS_DAYS * DAY);
  for (const key of Object.keys(home.stats.days)) if (key < cutoff) delete home.stats.days[key];
}

function normalizeDays(value) {
  return Number.isInteger(value) && [7, 30].includes(value) ? value : 7;
}

// Weekly/monthly report. Uses pre-aggregated stats when available, otherwise the
// last 200 events (best effort, marked partial) so old homes still get a number.
function summarize(home, data, now) {
  const days = normalizeDays(data && data.days);
  const from = dayKey(now - (days - 1) * DAY);
  const start = Date.parse(from + "T00:00:00+08:00");
  const to = dayKey(now);
  const totals = emptyTotals();
  const byDay = [];
  const stats = home.stats && home.stats.days && typeof home.stats.days === 'object' ? home.stats.days : null;

  if (stats) {
    for (const date of Object.keys(stats).sort()) {
      if (date < from || date > to) continue;
      const entry = stats[date] || {};
      const row = { date };
      let used = false;
      for (const bucket of [...BUCKETS, 'nearExpiryConsumed']) {
        const value = entry[bucket];
        if (!value) continue;
        row[bucket] = { count: value.count, units: { ...value.units } };
        addBucket(totals[bucket], value);
        used = true;
      }
      if (used) byDay.push(row);
    }
    return {
      days, from, to,
      source: 'stats',
      partial: Boolean(home.stats.since && home.stats.since > start),
      totals, byDay,
      amount: null,
      amountReason: '未记录价格，无法计算金额',
      note: '数量按单位分别统计，不跨单位换算；临期消耗指消耗时批次处于今天到期或 3 天内。'
    };
  }

  // Fallback: derive from the retained events (max 200) for homes that predate stats.
  const byDate = new Map();
  for (const event of home.events || []) {
    if (!event || typeof event.createdAt !== 'number' || event.createdAt < start || event.createdAt > now) continue;
    const bucket = WRITE_KINDS[event.kind];
    if (!bucket) continue;
    const date = dayKey(event.createdAt);
    if (!byDate.has(date)) byDate.set(date, {});
    const entry = byDate.get(date);
    const target = bucketOf(entry, bucket);
    target.count += 1;
    addUnits(target.units, { [event.unit]: Number(event.quantity) || 0 });
  }
  for (const date of [...byDate.keys()].sort()) {
    const entry = byDate.get(date);
    const row = { date };
    for (const bucket of BUCKETS) if (entry[bucket]) { row[bucket] = { count: entry[bucket].count, units: { ...entry[bucket].units } }; addBucket(totals[bucket], entry[bucket]); }
    byDay.push(row);
  }
  totals.nearExpiryConsumed = null;
  return {
    days, from, to,
    source: 'events',
    partial: true,
    totals, byDay,
    amount: null,
    amountReason: '未记录价格，无法计算金额',
    note: '该家庭尚未启用按日统计，本次仅按最近保留的 200 条操作估算；临期消耗无法还原。'
  };
}

const RECIPES = require('./recipes.json');

function nameHit(item, terms) {
  const names = [item.name, ...(item.names || [])].filter(Boolean).map(value => String(value).toLowerCase());
  return terms.some(term => {
    const target = String(term).toLowerCase();
    if (!target) return false;
    return names.some(name => target.length === 1 ? name === target : name.includes(target) || target.includes(name));
  });
}

function matchRecipes(recipes, items, options = {}) {
  const now = options.now || Date.now();
  const exclude = (options.exclude || []).map(value => String(value).trim()).filter(Boolean).slice(0, 10);
  const available = (items || []).filter(item => item.quantity > 0 && band(item.expiry, now) !== 'expired');
  const disliked = value => exclude.some(term => value === term || value.includes(term) || term.includes(value));
  const list = [];
  for (const recipe of recipes) {
    const main = recipe.main || [];
    if (!main.length) continue;
    if (main.some(need => (need.terms || [need.name]).some(disliked))) continue;
    const matched = [];
    const missing = [];
    for (const need of main) {
      const terms = need.terms && need.terms.length ? need.terms : [need.name];
      const item = available.find(candidate => nameHit(candidate, terms));
      if (!item) { missing.push(need.name); continue; }
      const state = band(item.expiry, now);
      matched.push({
        need: need.name, itemId: item.id, name: item.name,
        quantity: item.quantity, unit: item.unit, version: item.version, band: state,
        expiring: state === 'urgent' || state === 'soon'
      });
    }
    list.push({
      id: recipe.id, name: recipe.name, category: recipe.category,
      minutes: recipe.minutes, servings: recipe.servings,
      calories: recipe.calories, difficulty: recipe.difficulty,
      matched, missing, coverage: Math.round((matched.length / main.length) * 100) / 100,
      expiring: matched.filter(entry => entry.expiring).length,
      steps: recipe.steps, source: recipe.source, sourceUrl: recipe.sourceUrl
    });
  }
  list.sort((a, b) => a.missing.length - b.missing.length || b.matched.length - a.matched.length ||
    b.coverage - a.coverage || b.expiring - a.expiring || a.minutes - b.minutes || a.name.localeCompare(b.name, 'zh'));
  const ready = list.filter(entry => entry.missing.length === 0);
  // "Almost" must actually use something from the fridge; a 0/1 match is not almost.
  const almost = list.filter(entry => entry.missing.length === 1 && entry.matched.length > 0);
  const inspiration = list.filter(entry => entry.missing.length >= 2 || (entry.missing.length === 1 && entry.matched.length === 0)).slice(0, 20);
  return {
    ready,
    almost,
    inspiration,
    recipes: list,
    stats: { ready: ready.length, almost: almost.length, total: list.length },
    note: '来自 HowToCook 的真实菜谱库，按库存匹配，不生成新菜名；已排除过期批次，份量仅作参考。'
  };
}

function recipeList(home, data, now = Date.now()) {
  const servings = Number.isInteger(data && data.servings) && data.servings > 0 && data.servings <= 10 ? data.servings : 2;
  const items = (home.items || []).map(item => ({ ...item, names: [item.name, resolveAlias(home, item.name).name] }));
  const exclude = Array.isArray(data && data.exclude) ? data.exclude.filter(value => typeof value === 'string') : [];
  return { servings, ...matchRecipes(RECIPES, items, { now, exclude }) };
}

function todoList(home, now) {
  const groups = { expired: [], urgent: [], soon: [] };
  for (const item of home.items || []) {
    if (!(item.quantity > 0) || !item.expiry) continue;
    const state = band(item.expiry, now);
    if (!groups[state]) continue;
    groups[state].push({
      id: item.id, name: item.name, quantity: item.quantity, unit: item.unit,
      location: LOCATIONS.includes(item.location) ? item.location : '冷藏',
      expiry: item.expiry, source: item.source || 'manual',
      ...(item.openedAt ? { openedAt: item.openedAt } : {}),
      version: item.version, band: state
    });
  }
  for (const list of Object.values(groups)) list.sort((a, b) => a.expiry.localeCompare(b.expiry));
  const shopping = (home.shopping || []).filter(item => !item.done).map(item => ({ id: item.id, name: item.name }));
  return {
    date: dayKey(now),
    counts: { expired: groups.expired.length, urgent: groups.urgent.length, soon: groups.soon.length, shopping: shopping.length },
    expired: groups.expired,
    urgent: groups.urgent,
    soon: groups.soon,
    shopping,
    note: '这是应用内待办，不是微信订阅消息；不会推送手机通知。'
  };
}

const ALIAS_LIMIT = 50;
const DEFAULT_SHELF_DAYS = { 冷藏: 7, 冷冻: 60, 常温: 3 };
const SHELF_LIFE = [
  // Processed / shelf-stable / seasoned items come first so names like 牛肉干, 鱼豆腐,
  // 蒜蓉酱, 干香菇, 卤蛋, 咸鸭蛋 do not get misclassified as raw fresh ingredients.
  { rule: '罐头', test: /罐头|午餐肉|豆豉鲮鱼/, 冷藏: 180, 冷冻: 180, 常温: 180 },
  { rule: '速冻食品', test: /速冻/, 冷藏: 3, 冷冻: 180, 常温: 1 },
  { rule: '调味品', test: /酱油|生抽|老抽|陈醋|米醋|白醋|香醋|料酒|蚝油|鱼露|香油|芝麻油|花椒油|辣椒油|食用油|橄榄油|调和油|花生油|菜籽油|豆瓣酱|甜面酱|番茄酱|沙拉酱|芝麻酱|花生酱|蒜蓉酱|黄豆酱|海鲜酱|辣椒酱|老干妈|腐乳|味精|鸡精|食盐|白糖|冰糖|红糖|蜂蜜|胡椒粉|孜然|五香粉|十三香|咖喱|火锅底料|果酱/, 冷藏: 90, 冷冻: 180, 常温: 90 },
  { rule: '干货', test: /奶粉|牛肉干|猪肉脯|肉松|鱼干|鱿鱼丝|虾皮|虾米|海米|干贝|瑶柱|紫菜|干海带|干木耳|干银耳|干香菇|干腐竹|粉丝|粉条|干面条|挂面|意大利面|意面|方便面|泡面|红枣|灰枣|枸杞|桂圆干|葡萄干|芒果干|果干|坚果|核桃|杏仁|巴旦木|花生米|瓜子|腰果|开心果|八角|桂皮|香叶|花椒|干辣椒|茶叶|咖啡豆|咖啡粉|饼干|薯片|巧克力|糖果|桃酥/, 冷藏: 180, 冷冻: 180, 常温: 90 },
  { rule: '粮谷', test: /大米|小米|糯米|糙米|黑米|紫米|薏米|面粉|淀粉|生粉|玉米面|燕麦|麦片|黄豆(?!芽|酱|浆)|绿豆(?!芽|糕|沙|汤)|红豆(?!糕|沙|汤|包)|黑豆(?!芽|浆)|杂粮|藜麦|西米/, 冷藏: 180, 冷冻: 180, 常温: 120 },
  { rule: '腌渍', test: /泡菜|酸菜|榨菜|咸菜|梅干菜|萝卜干|橄榄菜|酸豆角|酸萝卜|雪菜|腌黄瓜|酸黄瓜|咸鸭蛋|咸蛋|皮蛋|松花蛋/, 冷藏: 30, 冷冻: 60, 常温: 14 },
  { rule: '熟食', test: /熟食|卤味|卤肉|卤蛋|卤鸡|卤鸭|烧鸡|烤鸭|盐水鸭|白切鸡|叉烧|剩菜|剩饭|便当|盒饭|凉菜|沙拉|三明治|汉堡|寿司|关东煮/, 冷藏: 2, 冷冻: 30, 常温: 1 },
  { rule: '加工丸肠', test: /鱼豆腐|鱼丸|虾滑|虾丸|贡丸|牛肉丸|肉丸|蟹棒|蟹柳|火腿肠|火腿|培根|腊肉|腊肠|香肠|烤肠|热狗|肉肠/, 冷藏: 7, 冷冻: 120, 常温: 3 },
  { rule: '主食', test: /吐司|面包|蛋糕|糕点|甜品|布丁|蛋挞|泡芙|馒头|花卷|包子|饺子|水饺|馄饨|抄手|云吞|烧麦|汤圆|元宵|年糕|糍粑|米饭|炒饭|饭团|面条|鲜面|拉面|乌冬面|河粉|米粉|米线|凉皮|宽粉|手抓饼|煎饼|春卷|披萨|油条|锅贴|烧饼|月饼|粽子/, 冷藏: 3, 冷冻: 30, 常温: 2 },
  { rule: '鲜饮果汁', test: /鲜榨|果汁|橙汁|苹果汁|葡萄汁|芒果汁|西瓜汁|柠檬水|柠檬茶|奶茶|椰子水|冷萃|拿铁|美式|咖啡/, 冷藏: 5, 冷冻: 30, 常温: 1 },
  { rule: '常温奶', test: /常温奶|灭菌乳|纯牛奶/, 冷藏: 14, 冷冻: 30, 常温: 30 },
  { rule: '瓶装饮品', test: /可乐|雪碧|芬达|苏打水|气泡水|矿泉水|纯净水|汽水|啤酒|红酒|白酒|黄酒|米酒|清酒|茶饮|冰红茶|乌龙茶|绿茶|凉茶|王老吉|运动饮料|电解质水|饮料|椰汁|椰奶|杏仁露|核桃露/, 冷藏: 60, 冷冻: 60, 常温: 60 },
  // Fresh produce precedes seafood/meat so 蟹味菇, 牛油果, 羊角蜜, 鸭梨, 牛蒡, 鱼腥草 match here.
  { rule: '浆果', test: /草莓|蓝莓|树莓|黑莓|桑葚|樱桃|车厘子|杨梅|覆盆子/, 冷藏: 3, 冷冻: 30, 常温: 2 },
  { rule: '水果', test: /香蕉|葡萄|提子|猕猴桃|奇异果|西瓜|哈密瓜|甜瓜|香瓜|羊角蜜|桃|杏|李子|布林|青梅|西梅|芒果|菠萝|凤梨|木瓜|牛油果|鳄梨|火龙果|荔枝|龙眼|桂圆|榴莲|山竹|柿子|百香果|无花果|枇杷|莲雾|番石榴|芭乐|杨桃|释迦/, 冷藏: 5, 冷冻: 60, 常温: 3 },
  { rule: '耐储水果', test: /苹果|鸭梨|雪梨|香梨|梨|橙|橘|桔|柑|柚|柠檬|青柠|石榴|椰子|甘蔗|冬枣|鲜枣|山楂|金桔/, 冷藏: 14, 冷冻: 60, 常温: 7 },
  { rule: '叶菜', test: /菠菜|生菜|油菜|油麦菜|小白菜|青菜|上海青|菜心|芥蓝|芥菜|茼蒿|香菜|韭菜|芹菜|西芹|空心菜|通菜|苋菜|木耳菜|豌豆苗|豆苗|鸡毛菜|鱼腥草|小葱|香葱|蒜苗|蒜薹|蒜苔|豆芽|海带|裙带菜/, 冷藏: 3, 冷冻: 30, 常温: 1 },
  { rule: '结球花菜', test: /大白菜|白菜|娃娃菜|卷心菜|包菜|圆白菜|紫甘蓝|甘蓝|西兰花|花椰菜|花菜|菜花|羽衣甘蓝/, 冷藏: 7, 冷冻: 60, 常温: 3 },
  { rule: '瓜茄椒豆', test: /番茄|西红柿|圣女果|小番茄|黄瓜|青瓜|茄子|青椒|甜椒|彩椒|灯笼椒|尖椒|线椒|小米辣|辣椒|西葫芦|丝瓜|苦瓜|秋葵|豆角|四季豆|豇豆|扁豆|荷兰豆|豌豆|毛豆|青豆|玉米|竹笋|芦笋|茭白|莴笋|佛手瓜/, 冷藏: 7, 冷冻: 60, 常温: 3 },
  { rule: '菌菇', test: /蘑菇|香菇|口蘑|金针菇|杏鲍菇|平菇|蟹味菇|白玉菇|海鲜菇|茶树菇|滑子菇|猴头菇|秀珍菇|虫草花|银耳|木耳/, 冷藏: 5, 冷冻: 30, 常温: 2 },
  { rule: '葱姜蒜', test: /大蒜|蒜头|蒜瓣|生姜|老姜|子姜|姜|大葱|京葱|红葱头/, 冷藏: 21, 冷冻: 90, 常温: 14 },
  { rule: '根茎', test: /土豆|马铃薯|洋芋|胡萝卜|萝卜|红薯|地瓜|番薯|紫薯|山药|芋头|莲藕|藕|洋葱|南瓜|冬瓜|甜菜根|牛蒡|荸荠|马蹄|菱角/, 冷藏: 14, 冷冻: 60, 常温: 21 },
  // Dairy, soy, eggs, seafood, raw meat
  { rule: '奶酪黄油', test: /奶酪|芝士|干酪|马苏里拉|黄油/, 冷藏: 30, 冷冻: 90, 常温: 2 },
  { rule: '奶', test: /牛奶|鲜奶|巴氏奶|酸奶|乳酸菌|养乐多|奶油|炼乳|羊奶|豆奶|燕麦奶/, 冷藏: 7, 冷冻: 30, 常温: 1 },
  { rule: '豆制品', test: /豆腐|豆干|豆皮|千张|百叶|素鸡|腐竹|豆泡|豆浆|纳豆/, 冷藏: 3, 冷冻: 30, 常温: 1 },
  { rule: '蛋', test: /鸡蛋|鸭蛋|鹅蛋|鹌鹑蛋|鸽子蛋/, 冷藏: 30, 冷冻: 60, 常温: 14 },
  { rule: '水产', test: /鱼|虾|蟹|贝|花甲|蛤蜊|文蛤|蛏子|生蚝|牡蛎|扇贝|鲍鱼|海参|鱿鱼|墨鱼|章鱼|八爪鱼|海蜇|田螺|泥鳅|黄鳝/, 冷藏: 1, 冷冻: 60, 常温: 1 },
  { rule: '肉类', test: /猪|牛|羊|鸡胸|鸡腿|鸡翅|鸡爪|鸡胗|鸡心|鸡肝|鸡肉|土鸡|乌鸡|整鸡|鸭肉|鸭腿|鸭翅|鸭掌|鸭脖|鸭血|鹅肉|肉|排骨|里脊|五花|梅花肉|牛腩|牛排|牛腱|鹅肝/, 冷藏: 2, 冷冻: 90, 常温: 1 }
];

// User-defined, family-scoped aliases. No built-in dictionary and no automatic learning:
// a wrong name is corrected only when the user explicitly configures it.
function aliasMap(home) {
  if (!home.aliases || typeof home.aliases !== 'object' || Array.isArray(home.aliases)) home.aliases = {};
  return home.aliases;
}

function aliasTarget(map, start, from) {
  let target = start;
  const seen = new Set([from]);
  for (let i = 0; i < 5; i++) {
    const entry = map[target];
    if (!entry) break;
    if (seen.has(target)) return null;
    seen.add(target);
    target = entry.to;
  }
  return target === from ? null : target;
}

function setAlias(home, from, to, now) {
  if (from === to) return null;
  const map = aliasMap(home);
  const target = aliasTarget(map, to, from);
  if (!target) return null;
  delete map[from];
  map[from] = { to: target, updatedAt: now };
  const keys = Object.keys(map);
  if (keys.length > ALIAS_LIMIT) {
    keys.sort((a, b) => (map[a].updatedAt || 0) - (map[b].updatedAt || 0));
    for (const key of keys.slice(0, keys.length - ALIAS_LIMIT)) delete map[key];
  }
  return { from, to: target };
}

function listAliases(home) {
  const map = home.aliases && typeof home.aliases === 'object' && !Array.isArray(home.aliases) ? home.aliases : {};
  return Object.entries(map)
    .map(([from, value]) => ({ from, to: value.to, updatedAt: value.updatedAt || 0 }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

function removeAlias(home, from) {
  const map = home.aliases;
  if (!map || typeof map !== 'object' || !map[from]) return false;
  delete map[from];
  return true;
}

function resolveAlias(home, name) {
  const map = home.aliases && typeof home.aliases === 'object' && !Array.isArray(home.aliases) ? home.aliases : {};
  let current = name;
  const seen = new Set([current]);
  for (let i = 0; i < 5; i++) {
    const entry = map[current];
    if (!entry || !entry.to || seen.has(entry.to)) break;
    seen.add(entry.to);
    current = entry.to;
  }
  return current === name ? { name, aliasOf: '' } : { name: current, aliasOf: name };
}

function shelfDays(name, location) {
  const entry = SHELF_LIFE.find(rule => rule.test.test(name));
  const days = (entry && entry[location]) || DEFAULT_SHELF_DAYS[location] || DEFAULT_SHELF_DAYS['冷藏'];
  return { days, rule: entry ? entry.rule : '默认' };
}

function addDays(iso, days) {
  const stamp = new Date(iso + 'T00:00:00Z');
  stamp.setUTCDate(stamp.getUTCDate() + days);
  return stamp.toISOString().slice(0, 10);
}

// Only fills an empty expiry when the user picked "estimate"; an explicit date always wins.
function applyEstimate(item, now) {
  if (!item) return item;
  if (item.source !== 'estimate' || item.expiry) { delete item.estimateBasis; return item; }
  const { days, rule } = shelfDays(item.name, item.location);
  item.expiry = addDays(dayKey(now), days);
  item.estimateBasis = { days, rule, location: item.location };
  return item;
}

// Read-only comparison between a physical count and the current batches.
// It never writes: the client confirms each change through item.change/item.add.
function reconcile(home, entries, now = Date.now()) {
  const keyOf = (name, unit) => name + '\u0000' + unit;
  const inputs = new Map();
  for (const entry of entries) {
    const name = resolveAlias(home, entry.name).name;
    const key = keyOf(name, entry.unit);
    if (!inputs.has(key)) inputs.set(key, { name, unit: entry.unit, quantity: 0 });
    const bucket = inputs.get(key);
    bucket.quantity = Math.round((bucket.quantity + entry.quantity) * 1e6) / 1e6;
  }

  const batches = new Map();
  for (const item of (home.items || []).filter(row => row.quantity > 0)) {
    const name = resolveAlias(home, item.name).name;
    const key = keyOf(name, item.unit);
    if (!batches.has(key)) batches.set(key, { name, unit: item.unit, quantity: 0, items: [] });
    const group = batches.get(key);
    group.quantity = Math.round((group.quantity + item.quantity) * 1e6) / 1e6;
    group.items.push({
      itemId: item.id, name: item.name, quantity: item.quantity, version: item.version,
      location: item.location, expiry: item.expiry, band: band(item.expiry, now)
    });
  }

  const groups = [];
  const newGroups = [];
  for (const [key, input] of inputs) {
    const group = batches.get(key);
    if (!group) { newGroups.push({ name: input.name, unit: input.unit, inputQuantity: input.quantity }); continue; }
    const delta = Math.round((input.quantity - group.quantity) * 1e6) / 1e6;
    groups.push({
      name: input.name, unit: input.unit,
      inputQuantity: input.quantity, currentQuantity: group.quantity, delta,
      status: delta === 0 ? 'same' : delta > 0 ? 'more' : 'less',
      batches: group.items
    });
  }

  const unmentioned = [];
  for (const [key, group] of batches) {
    if (!inputs.has(key)) unmentioned.push({ name: group.name, unit: group.unit, quantity: group.quantity, batches: group.items });
  }
  const counts = { same: 0, more: 0, less: 0 };
  for (const group of groups) counts[group.status]++;
  return {
    summary: {
      inputs: inputs.size, matched: groups.length, new: newGroups.length,
      same: counts.same, more: counts.more, less: counts.less, unmentioned: unmentioned.length
    },
    groups,
    newGroups,
    unmentioned,
    note: '只做比对，不修改库存；确认后用 item.change 盘点，或用 item.add 新增批次。'
  };
}

exports.band = band;
exports.reconcile = reconcile;
exports.dayKey = dayKey;
exports.recordStats = recordStats;
exports.summarize = summarize;
exports.recipeList = recipeList;
exports.matchRecipes = matchRecipes;
exports.todoList = todoList;
exports.setAlias = setAlias;
exports.listAliases = listAliases;
exports.removeAlias = removeAlias;
exports.resolveAlias = resolveAlias;
exports.applyEstimate = applyEstimate;
exports.shelfDays = shelfDays;
exports.RECIPES = RECIPES;
exports.MAX_STATS_DAYS = MAX_STATS_DAYS;
exports.ALIAS_LIMIT = ALIAS_LIMIT;
exports.SHELF_LIFE = SHELF_LIFE;
