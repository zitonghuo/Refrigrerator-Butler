const { formatTime } = require('./food-units');

const BJ_OFFSET = 8 * 3600000;
const AVATAR_TONES = ['teal', 'apricot', 'sage', 'oat'];

// Curated home-cooking dishes aligned with HowToCook & Demo recipes so tapping
// the home meal banner leads to real matching dishes on pages/recipes/recipes.
const HOME_MEAL_CATALOG = [
  { name: '西红柿炒鸡蛋', minutes: 12, main: [['番茄', '西红柿'], ['鸡蛋']] },
  { name: '清炒菠菜', minutes: 8, main: [['菠菜'], ['大蒜', '蒜头', '蒜']] },
  { name: '土豆炖牛腩', minutes: 45, main: [['牛腩', '牛肉'], ['土豆', '马铃薯']] },
  { name: '青椒炒肉丝', minutes: 15, main: [['青椒', '辣椒'], ['里脊', '五花肉', '猪肉']] },
  { name: '拍黄瓜', minutes: 5, main: [['黄瓜'], ['大蒜', '蒜头', '蒜']] },
  { name: '香煎三文鱼', minutes: 15, main: [['三文鱼']] },
  { name: '糖醋排骨', minutes: 40, main: [['排骨']] },
  { name: '麻婆豆腐', minutes: 15, main: [['豆腐']] },
  { name: '蒜蓉西兰花', minutes: 10, main: [['西兰花'], ['大蒜', '蒜头', '蒜']] },
  { name: '可乐鸡翅', minutes: 25, main: [['鸡翅'], ['可乐']] },
  { name: '虾仁滑蛋', minutes: 12, main: [['鸡蛋'], ['虾仁', '虾']] },
  { name: '宫保鸡丁', minutes: 22, main: [['鸡胸', '鸡肉'], ['黄瓜'], ['花生']] },
  { name: '洋葱炒牛肉', minutes: 15, main: [['牛肉', '牛腩', '肥牛'], ['洋葱']] },
  { name: '蒜蓉油麦菜', minutes: 8, main: [['油麦菜'], ['大蒜', '蒜头', '蒜']] },
  { name: '酸辣土豆丝', minutes: 12, main: [['土豆', '马铃薯'], ['辣椒', '青椒']] },
  { name: '清炒生菜', minutes: 6, main: [['生菜'], ['大蒜', '蒜头', '蒜']] },
  { name: '香菇滑鸡', minutes: 20, main: [['鸡腿', '鸡胸', '鸡肉'], ['香菇', '蘑菇']] },
];

function getKitchenGreeting(nowMs = Date.now(), stats = {}) {
  const hour = new Date(nowMs + BJ_OFFSET).getUTCHours();
  let period = '你好';
  let mealLabel = '今日';
  let idleTip = '把刚买的食材记进来，随时掌握新鲜度。';

  if (hour >= 5 && hour < 11) {
    period = '早安';
    mealLabel = '早餐';
    idleTip = '清爽的早晨，看看今天先吃哪样最新鲜。';
  } else if (hour >= 11 && hour < 14) {
    period = '午安';
    mealLabel = '午饭';
    idleTip = '午饭时间到，冰箱里的食材都帮你排好队啦。';
  } else if (hour >= 14 && hour < 17) {
    period = '下午好';
    mealLabel = '晚餐';
    idleTip = '提前看看冰箱库存，下班买菜不重复。';
  } else if (hour >= 17 && hour < 22) {
    period = '傍晚好';
    mealLabel = '今晚';
    idleTip = '晚饭烟火气正浓，优先用掉临期食材更省心。';
  } else {
    period = '夜深了';
    mealLabel = '明日';
    idleTip = '夜里整理好库存，明天做饭更从容。';
  }

  const total = Number(stats.total) || 0;
  const expired = Number(stats.expired) || 0;
  const urgent = Number(stats.urgent) || 0;
  const opened = Number(stats.opened) || 0;

  let tip = idleTip;
  if (total === 0) {
    tip = '冰箱空空的，拍张照、扫条码或拍小票即可快速建账。';
  } else if (expired > 0 && urgent > 0) {
    tip = expired + ' 项已过期、' + urgent + ' 项临期，建议先清理再优先安排临期食材。';
  } else if (expired > 0) {
    tip = '有 ' + expired + ' 项已过参考日期，记得打开冰箱检查一下状态。';
  } else if (urgent > 0) {
    tip = '有 ' + urgent + ' 项 3 天内到期' + (opened > 0 ? '（含 ' + opened + ' 项已开封）' : '') + '，' + mealLabel + '顺手安排掉刚好不浪费。';
  } else if (opened > 0) {
    tip = '有 ' + opened + ' 项已开封食材，记得优先吃完保持最佳赏味期。';
  }

  return { period, mealLabel, tip };
}

function computeFreshness(items) {
  const active = (Array.isArray(items) ? items : []).filter(i => i && Number(i.quantity) > 0);
  const total = active.length;
  const chilled = active.filter(i => i.location === '冷藏').length;
  const frozen = active.filter(i => i.location === '冷冻').length;
  const pantry = active.filter(i => i.location === '常温').length;

  if (!total) {
    return {
      total: 0,
      score: null,
      label: '空空如也',
      tone: 'neutral',
      chilled: 0,
      frozen: 0,
      pantry: 0,
      chilledPct: 0,
      frozenPct: 0,
      pantryPct: 0,
    };
  }

  const weights = { fresh: 100, week: 100, unknown: 95, soon: 72, urgent: 45, expired: 0 };
  let sum = 0;
  for (const item of active) {
    sum += weights[item.band] !== undefined ? weights[item.band] : 95;
  }
  const score = Math.round(sum / total);
  const label = score >= 85 ? '鲜度 ' + score + '%' : score >= 65 ? '及时吃 · ' + score + '%' : '待整理 · ' + score + '%';
  const tone = score >= 85 ? 'ok' : score >= 65 ? 'warn' : 'danger';

  const rawPct = n => (n > 0 ? Math.max(8, Math.round((n / total) * 100)) : 0);
  const c = rawPct(chilled);
  const f = rawPct(frozen);
  const p = rawPct(pantry);
  const pctSum = c + f + p || 1;
  return {
    total,
    score,
    label,
    tone,
    chilled,
    frozen,
    pantry,
    chilledPct: c ? Math.round((c / pctSum) * 100) : 0,
    frozenPct: f ? Math.round((f / pctSum) * 100) : 0,
    pantryPct: p ? Math.round((p / pctSum) * 100) : 0,
  };
}

function pickMealHint(items, nowMs = Date.now()) {
  const active = (Array.isArray(items) ? items : []).filter(
    i => i && Number(i.quantity) > 0 && i.band !== 'expired'
  );
  if (!active.length) return null;

  const { mealLabel } = getKitchenGreeting(nowMs, { total: active.length });
  const findHit = terms => {
    let best = null;
    for (const item of active) {
      const name = String(item.name || '').toLowerCase();
      if (!name) continue;
      const ok = terms.some(t => {
        const key = t.toLowerCase();
        return key.length === 1 ? name === key : name.includes(key) || key.includes(name);
      });
      if (!ok) continue;
      const isExp = item.band === 'urgent' || item.band === 'soon';
      if (!best || (isExp && !best.expiring)) {
        best = { name: item.name, expiring: isExp };
      }
    }
    return best;
  };

  let bestDish = null;
  for (const dish of HOME_MEAL_CATALOG) {
    const matched = [];
    const missing = [];
    for (const terms of dish.main) {
      const hit = findHit(terms);
      if (hit) matched.push(hit);
      else missing.push(terms[0]);
    }
    if (!matched.length || missing.length > 1) continue;
    const expiringNames = matched.filter(m => m.expiring).map(m => m.name);
    const candidate = {
      name: dish.name,
      minutes: dish.minutes,
      matchedNames: matched.map(m => m.name),
      missingNames: missing,
      expiringNames,
      missingCount: missing.length,
      expiringCount: expiringNames.length,
    };
    if (!bestDish) {
      bestDish = candidate;
      continue;
    }
    const better =
      candidate.missingCount < bestDish.missingCount ||
      (candidate.missingCount === bestDish.missingCount && candidate.expiringCount > bestDish.expiringCount) ||
      (candidate.missingCount === bestDish.missingCount && candidate.expiringCount === bestDish.expiringCount && candidate.matchedNames.length > bestDish.matchedNames.length) ||
      (candidate.missingCount === bestDish.missingCount && candidate.expiringCount === bestDish.expiringCount && candidate.matchedNames.length === bestDish.matchedNames.length && candidate.minutes < bestDish.minutes);
    if (better) bestDish = candidate;
  }

  if (!bestDish) return null;

  if (bestDish.missingCount === 0 && bestDish.expiringCount > 0) {
    return {
      name: bestDish.name,
      minutes: bestDish.minutes,
      badge: '优先清临期',
      tone: 'warn',
      headline: mealLabel + '试试「' + bestDish.name + '」',
      detail: '先消化临期的 ' + bestDish.expiringNames.join('、') + ' · 约 ' + bestDish.minutes + ' 分钟',
    };
  }
  if (bestDish.missingCount === 0) {
    return {
      name: bestDish.name,
      minutes: bestDish.minutes,
      badge: '现在就能做',
      tone: 'ok',
      headline: mealLabel + '试试「' + bestDish.name + '」',
      detail: '已有 ' + bestDish.matchedNames.join('、') + ' · 约 ' + bestDish.minutes + ' 分钟',
    };
  }
  return {
    name: bestDish.name,
    minutes: bestDish.minutes,
    badge: '差 1 样可做',
    tone: 'warn',
    headline: '补点' + bestDish.missingNames[0] + '就能做「' + bestDish.name + '」',
    detail: '已有 ' + bestDish.matchedNames.join('、') + ' · 约 ' + bestDish.minutes + ' 分钟',
  };
}

function avatarToneFor(actor) {
  const s = String(actor || '家');
  let hash = 0;
  for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) % 997;
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

function formatKitchenFeed(events, nowMs = Date.now()) {
  if (!Array.isArray(events) || !events.length) return null;
  const ev = events.find(e => e && e.name && e.kind);
  if (!ev) return null;
  const actor = (ev.actor || '家人').trim() || '家人';
  const initial = actor.slice(0, 1);
  const qtyPart = ev.quantity ? (' ' + Math.abs(Number(ev.quantity)) + (ev.unit ? ' ' + ev.unit : '')) : '';
  let verb = '更新了';
  if (ev.kind === '入库') verb = '补充了';
  else if (ev.kind === '消耗') verb = '消耗了';
  else if (ev.kind === '丢弃') verb = '清理了';
  else if (ev.kind === '盘点') verb = '盘点了';
  else if (ev.kind === '修改资料') verb = '更新了';
  const timeText = typeof formatTime === 'function' ? formatTime(ev.createdAt, nowMs) : '';
  return {
    actor,
    initial,
    avatarTone: avatarToneFor(actor),
    actionText: verb + ' ' + ev.name + (ev.kind === '修改资料' ? ' 资料' : qtyPart),
    timeText,
  };
}

function locClass(location) {
  if (location === '冷冻') return 'frozen';
  if (location === '常温') return 'pantry';
  return 'chilled';
}

function expiryProgress(row, nowMs = Date.now()) {
  if (!row || !row.expiry) {
    return { text: '日期待补', tone: 'warn', pct: 0, barTone: 'unknown', showBar: false, daysLeft: null };
  }
  const suffix = row.source === 'estimate' ? ' · 估算' : '';
  const raw = String(row.expiry).trim();
  const isIso = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  if (isIso) {
    const todayIso = new Date(nowMs + BJ_OFFSET).toISOString().slice(0, 10);
    const diffMs = Date.parse(raw + 'T00:00:00Z') - Date.parse(todayIso + 'T00:00:00Z');
    if (Number.isFinite(diffMs)) {
      const daysLeft = Math.round(diffMs / 86400000);
      if (daysLeft < 0) {
        return { text: '已过期 ' + Math.abs(daysLeft) + ' 天', tone: 'danger', pct: 100, barTone: 'expired', showBar: true, daysLeft };
      }
      if (daysLeft === 0) {
        return { text: '今天到期' + suffix, tone: 'warn', pct: 16, barTone: 'urgent', showBar: true, daysLeft: 0 };
      }
      if (daysLeft <= 3) {
        const pct = daysLeft === 1 ? 26 : daysLeft === 2 ? 36 : 46;
        return { text: '还剩 ' + daysLeft + ' 天' + suffix, tone: 'warn', pct, barTone: 'soon', showBar: true, daysLeft };
      }
      if (daysLeft <= 7) {
        const pct = Math.round(54 + (daysLeft - 3) * 5.5);
        return { text: '还剩 ' + daysLeft + ' 天' + suffix, tone: '', pct, barTone: 'week', showBar: true, daysLeft };
      }
      const pct = daysLeft >= 30 ? 100 : Math.min(98, Math.round(78 + ((daysLeft - 7) / 23) * 20));
      return { text: '还剩 ' + daysLeft + ' 天' + suffix, tone: '', pct, barTone: 'fresh', showBar: true, daysLeft };
    }
  }
  const short = raw.length === 10 ? raw.slice(5) : raw;
  if (row.band === 'expired') return { text: '已过期 (' + short + ')', tone: 'danger', pct: 100, barTone: 'expired', showBar: true, daysLeft: -1 };
  if (row.band === 'urgent') return { text: '今天到期' + suffix, tone: 'warn', pct: 16, barTone: 'urgent', showBar: true, daysLeft: 0 };
  if (row.band === 'soon') return { text: short + ' 到期' + suffix, tone: 'warn', pct: 36, barTone: 'soon', showBar: true, daysLeft: 2 };
  return { text: short + ' 到期' + suffix, tone: '', pct: 86, barTone: 'fresh', showBar: true, daysLeft: 14 };
}

module.exports = {
  getKitchenGreeting,
  computeFreshness,
  pickMealHint,
  formatKitchenFeed,
  locClass,
  expiryProgress,
};
