const {
  suggestedUnit,
  suggestedLocation,
  addDaysIso,
  openedShelfSuggestion,
} = require('./food-units');

const BJ_OFFSET = 8 * 3600000;

// Food names containing Chinese/Arabic numerals that must never be split as quantities.
// Ordered longest-first so compound terms mask cleanly before shorter prefixes.
const PROTECTED_TERMS = [
  '五谷杂粮蛋', '千禧小番茄', '六个核桃', '四喜丸子', '五常大米', '五香豆干', '五仁月饼',
  '九制陈皮', '十月稻田', '三色藜麦', '千禧番茄', '万字酱油', '三只松鼠', '百事可乐', '百分百',
  '五花肉', '三文鱼', '三黄鸡', '三明治', '四季豆', '四季宝', '八宝粥', '八爪鱼', '九层塔',
  '九肚鱼', '十三香', '千禧果', '百香果', '一品鲜', '二荆条', '二锅头', '七彩椒',
  '七分甜', '千岛酱', '六月鲜', '六必居', '五香粉', '五色豆', '零蔗糖', '0蔗糖', '八分熟', '七分熟',
  '五花', '三全', '三元', '四喜', '五常', '五香', '五谷', '五仁', '七喜', '八角', '八喜',
  '千张', '千层', '千禾', '百叶', '百事', '双汇', '统一', '零度', '0度', '零卡', '0卡', '零糖', '0糖', '零脂', '0脂', '八珍',
];

const UNIT_PATTERN = '(?:千克|公斤|毫升|kg|ml|g|l|斤|两|个|盒|瓶|袋|包|罐|听|箱|提|板|杯|碗|盘|串|排|组|联|卷|颗|棵|根|条|把|束|扎|块|片|份|只|枚|粒|朵|头|瓣|支|桶|打|对|双|升|克)';
const SPEC_UNIT_RE = /(?:千克|公斤|毫升|kg|ml|g|l|升|克)$/i;
const CONTAINER_UNIT_RE = /(?:盒|瓶|袋|包|罐|听|箱|提|板|杯|桶|支|排|组|联)$/;
const NUM_PATTERN = '(?:\\d+(?:\\.\\d{1,3})?|[零〇一二两三四五六七八九十百千半]+(?:点[零〇一二三四五六七八九]+)?)';

const NOISE_ONLY_RE = /^(?:你好|您好|谢谢|谢谢啦|谢谢了|感谢|好的|好吧|没事|不用|不用了|不要|不要了|没有|没有了|没了|算了|取消|清空|测试|喂|嗯+|呃+|啊+|哦+|哈+|今天|昨天|明天|天气|今天天气真好|冰箱|超市|菜市场|东西|食材|菜|食物|吃什么|晚饭|午饭|早饭|这个|那个|一些|一点|什么|一下|完了|好了|搞定|完毕|就这样|就这些|差不多|买了|买东西|记一下|录一下|帮我记一下)+$/;
const CHATTER_CLAUSE_RE = /(?:帮我看看|帮我看|帮我想|我想想|看看冰箱|有什么菜|还有什么|有什么|吃什么|吃啥|做什么|做啥|怎么吃|怎么办|天气真好|天气不错|算了|不用了|不要了|清空吧|取消吧|就这些|就这样|谢谢|感谢|没了|没有了|晚上吃|中午吃|早上吃|你好|您好|早上好|晚上好|再见|拜拜)/;

const DEMO_VOICE_SAMPLES = [
  {
    label: '超市满载',
    text: '刚刚买了两盒纯牛奶，500克牛腩放冷冻，一瓶海天上等蚝油放常温，还有三个番茄和一把菠菜',
  },
  {
    label: '无标点连读',
    text: '买了两个西红柿三个土豆半斤五花肉一打鸡蛋两袋速冻水饺放冷冻',
  },
  {
    label: '开封 + 到期日',
    text: '刚开封的半盒纯牛奶，一盒酸奶三天后到期，还有两条三文鱼明天到期',
  },
  {
    label: '易混数字食材',
    text: '一罐六个核桃放常温、半斤四季豆、三两八爪鱼、两个百香果和两盒千禧番茄',
  },
];

function spokenDefaultUnit(name, hasExplicitCount) {
  const n = String(name || '').trim();
  if (/牛奶|鲜奶|酸奶|豆奶|燕麦奶|椰奶|豆腐|草莓|蓝莓|车厘子|奶酪|芝士|黄油|冰淇淋|冰激凌/.test(n)) return '盒';
  if (/蚝油|酱油|生抽|老抽|豉油|鱼露|醋|料酒|食用油|花生油|橄榄油|香油|芝麻油|番茄酱|沙拉酱|辣椒酱|老干妈|豆瓣酱|芝麻酱|花生酱|海鲜酱|橙汁|果汁|可乐|雪碧|苏打水|气泡水|矿泉水|纯净水|椰子水|饮料|茶饮|咖啡|七喜/.test(n)) return '瓶';
  if (/罐头|午餐肉|果酱|八宝粥|蜂蜜|炼乳|六个核桃/.test(n)) return '罐';
  if (/吐司|面包|挂面|大米|面粉|速冻|水饺|饺子|汤圆|馄饨|手抓饼|食盐|海盐|^盐$|白糖|冰糖|红糖/.test(n)) return '袋';
  if (/香蕉|黄瓜|胡萝卜|玉米|大葱|山药|苦瓜|丝瓜|火腿肠|烤肠|香肠/.test(n)) return '根';
  if (/菠菜|香菜|韭菜|小葱|芹菜|油菜|空心菜/.test(n)) return '把';
  if (/三文鱼|带鱼|鲈鱼|黄鱼|鲫鱼/.test(n)) return '条';
  const fallback = typeof suggestedUnit === 'function' ? suggestedUnit(n) : '个';
  if (hasExplicitCount && fallback === 'mL') return '瓶';
  if (hasExplicitCount && fallback === 'g') return '份';
  return fallback || '个';
}

function normalizeUnit(raw) {
  const u = String(raw || '').trim();
  const lower = u.toLowerCase();
  if (lower === '千克' || lower === '公斤' || lower === 'kg') return 'kg';
  if (lower === '克' || lower === 'g') return 'g';
  if (lower === '毫升' || lower === 'ml') return 'mL';
  if (lower === '升' || lower === 'l') return 'L';
  if (u === '枚' || u === '只' || u === '粒') return '个';
  return u || '个';
}

function parseCnInteger(str) {
  if (!str) return NaN;
  const s = String(str).trim().replace(/〇/g, '零').replace(/两/g, '二');
  if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s);
  if (s === '半') return 0.5;

  const digits = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const mults = { 十: 10, 百: 100, 千: 1000 };

  if (s.includes('点')) {
    const [intPart, decPart] = s.split('点');
    const intVal = intPart ? parseCnInteger(intPart) : 0;
    if (!Number.isFinite(intVal) || !decPart) return NaN;
    let decStr = '';
    for (const ch of decPart) {
      if (digits[ch] === undefined) return NaN;
      decStr += String(digits[ch]);
    }
    return Number(intVal + '.' + decStr);
  }

  // Shorthand spoken numbers like "二百五" -> 250, "一千二" -> 1200
  const shortHundred = s.match(/^([一二三四五六七八九])百([一二三四五六七八九])$/);
  if (shortHundred) return digits[shortHundred[1]] * 100 + digits[shortHundred[2]] * 10;
  const shortThousand = s.match(/^([一二三四五六七八九])千([一二三四五六七八九])$/);
  if (shortThousand) return digits[shortThousand[1]] * 1000 + digits[shortThousand[2]] * 100;

  let total = 0;
  let current = 0;
  let seenAny = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (digits[ch] !== undefined) {
      current = digits[ch];
      seenAny = true;
    } else if (mults[ch] !== undefined) {
      const m = mults[ch];
      total += (current === 0 && !seenAny && ch === '十' ? 1 : current === 0 && ch === '十' ? 1 : current) * m;
      current = 0;
      seenAny = true;
    } else {
      return NaN;
    }
  }
  return seenAny ? total + current : NaN;
}

function roundQty(n) {
  return Math.round(n * 1000) / 1000;
}

function parseSpokenNumber(raw) {
  if (raw == null) return NaN;
  const s = String(raw).trim();
  if (!s) return NaN;
  if (/^\d+(?:\.\d{1,3})?$/.test(s)) return roundQty(Number(s));
  const v = parseCnInteger(s);
  return Number.isFinite(v) && v > 0 && v <= 10000 ? roundQty(v) : NaN;
}

function maskProtected(text) {
  const map = [];
  let out = text;
  for (const term of PROTECTED_TERMS) {
    if (!out.includes(term)) continue;
    const token = '__P' + map.length + '__';
    map.push([token, term]);
    out = out.split(term).join(token);
  }
  return { text: out, map };
}

function unmask(text, map) {
  let out = text;
  for (let i = map.length - 1; i >= 0; i--) {
    out = out.split(map[i][0]).join(map[i][1]);
  }
  return out;
}

function resolveCalendarDate(yearStr, monthStr, dayStr, nowMs) {
  const todayIso = addDaysIso(0, nowMs);
  const [curY, curM, curD] = todayIso.split('-').map(Number);
  const m = parseSpokenNumber(monthStr);
  const d = parseSpokenNumber(dayStr);
  if (!Number.isInteger(m) || m < 1 || m > 12 || !Number.isInteger(d) || d < 1 || d > 31) return '';
  let y = yearStr ? Number(yearStr) : curY;
  if (!yearStr && (m < curM || (m === curM && d < curD - 1))) {
    y = curY + 1;
  }
  const iso = y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  const stamp = new Date(iso + 'T00:00:00Z');
  return !Number.isNaN(stamp.getTime()) && stamp.toISOString().slice(0, 10) === iso ? iso : '';
}

function maskExpiries(text, nowMs) {
  const exps = [];
  const put = (expiry, source) => {
    const tok = ' __E' + exps.length + '__ ';
    exps.push({ tok: tok.trim(), expiry, source });
    return tok;
  };
  let out = text;

  // Explicit calendar date: 2026年12月20日到期 / 12月20号过期 / 十二月二十号到期
  out = out.replace(
    /(?:(?:到|在)?\s*)?(?:(20\d{2})\s*年\s*)?(\d{1,2}|十[一二]?|[一二三四五六七八九])\s*月\s*(\d{1,2}|[一二三]?十[一二三四五六七八九]?|[一二三四五六七八九])\s*[号日]\s*(?:到期|过期|前(?:吃完|食用|过期)?|截至)?/g,
    (full, y, m, d) => {
      // Require either explicit year, explicit expiry cue, or 日/号 context (avoid eating plain month words)
      if (!y && !/[号日]|到期|过期|前|截至/.test(full)) return full;
      const iso = resolveCalendarDate(y, m, d, nowMs);
      return iso ? put(iso, 'manual') : full;
    }
  );

  // Next month calendar date: 下个月5号到期 / 下月10日过期
  out = out.replace(
    /(?:(?:到|在)?\s*)?下个?月\s*(\d{1,2}|[一二三]?十[一二三四五六七八九]?|[一二三四五六七八九])\s*[号日]\s*(?:到期|过期|前(?:吃完|食用|过期)?|截至)?/g,
    (full, d) => {
      const todayIso = addDaysIso(0, nowMs);
      const [curY, curM] = todayIso.split('-').map(Number);
      const nextY = curM === 12 ? curY + 1 : curY;
      const nextM = curM === 12 ? 1 : curM + 1;
      const iso = resolveCalendarDate(String(nextY), String(nextM), d, nowMs);
      return iso ? put(iso, 'manual') : full;
    }
  );

  // Relative named days: 今天到期 / 明天过期 / 后天到期 / 大后天到期
  out = out.replace(/(今天|今日|明天|明日|后天|大后天)\s*(?:就)?(?:会)?(?:到期|过期|坏|吃完)/g, (_, kw) => {
    const offset = kw === '今天' || kw === '今日' ? 0 : kw === '明天' || kw === '明日' ? 1 : kw === '后天' ? 2 : 3;
    return put(addDaysIso(offset, nowMs), 'manual');
  });

  // Relative half-unit durations: 半个月后到期 / 保质期半年 / 半周后过期
  out = out.replace(
    /(?:保质期(?:是|有|为)?\s*|还能(?:放|存|保鲜)\s*)?半\s*个?\s*(月|年|周|星期|礼拜)\s*(?:后|内|以后|左右)?\s*(?:到期|过期|保质期|吃完|食用)?/g,
    (full, rawUnit) => {
      const hasCue = /保质期|还能|到期|过期|吃完|食用|后|内|以后/.test(full);
      if (!hasCue) return full;
      const days = rawUnit === '年' ? 180 : rawUnit === '月' ? 15 : 4;
      const source = /保质期/.test(full) ? 'estimate' : 'manual';
      return put(addDaysIso(days, nowMs), source);
    }
  );

  // Relative numeric durations: 三天后到期 / 3天内吃完 / 保质期7天 / 还能放5天 / 一周后到期 / 一个月保质期
  out = out.replace(
    /(?:保质期(?:是|有|为)?\s*|还能(?:放|存|保鲜)\s*)?(\d+|[零〇一二两三四五六七八九十百]+)\s*(?:个)?\s*(天|日|周|星期|礼拜|月|年)\s*(?:后|内|以后|左右)?\s*(?:到期|过期|保质期|吃完|食用)?/g,
    (full, rawNum, rawUnit) => {
      const hasCue = /保质期|还能|到期|过期|吃完|食用|后|内|以后/.test(full);
      if (!hasCue) return full;
      const n = parseSpokenNumber(rawNum);
      if (!Number.isFinite(n) || n <= 0) return full;
      let days = 0;
      if (rawUnit === '天' || rawUnit === '日') days = Math.round(n);
      else if (rawUnit === '周' || rawUnit === '星期' || rawUnit === '礼拜') days = Math.round(n * 7);
      else if (rawUnit === '月') days = Math.round(n * 30);
      else if (rawUnit === '年') days = Math.round(n * 365);
      if (days <= 0 || days > 730) return full;
      const source = /保质期/.test(full) ? 'estimate' : 'manual';
      return put(addDaysIso(days, nowMs), source);
    }
  );

  return { text: out, exps };
}

function stripLeadingFraming(text) {
  let out = text.trim();
  const discourseRe = /^(?:(?:嗯+|呃+|啊+|哦+|哈+|那个|就是|对了|另外|此外|顺便|还有|以及|然后|接着|而且|再就是)\s*)+/;
  const leadRe = /^(?:(?:帮我|请帮我|麻烦|我想|我要|记一下|记录一下|录一下|录入|入库|添加|加一下|刚才|刚刚|今天|昨天|晚上|中午|早上|上午|下午|(?:在|去|从|到)[\u4e00-\u9fffA-Za-z0-9]{1,8}?(?=(?:刚|刚刚)?(?:买了|买回来|买回|采购了|拿了|带回来|带回|收到))|我|我们|家里|妈妈|爸爸|老公|老婆)\s*)*(?:(?:刚|刚刚)?(?:买了点|买了一些|买了些|买了|买回来|买回|采购了|放进去了|放进了|放入了|放了|存了|加了|拿了|剩了|剩下|还有|家里有|冰箱里有|冰箱里放了|冰箱放了|带回来|带回|收到)|(?:请)?记一下|录一下|添加一下)\s*[:：，,]?\s*/;
  for (let i = 0; i < 4; i++) {
    const next = out.replace(discourseRe, '').replace(leadRe, '').trim();
    if (next === out) break;
    out = next;
  }
  return out;
}

function extractClausePrefixLocation(clause) {
  const m = clause.match(/^(?:放进?|放到|放在)?(?:冰箱)?(冷冻室?|冷冻区|冻层|速冻区|冷藏室?|冷藏区|保鲜层|保鲜区|常温区?|常温|室温|橱柜|外面|桌上)(?:里|里面|中)?(?:还有|放了?|存了?|剩了?|剩下|有|加了?)?\s*[:：，,]?\s*(.+)$/);
  if (!m) return { loc: '', rest: clause };
  const kw = m[1];
  const loc = /冻/.test(kw) ? '冷冻' : /常温|室温|橱柜|外面|桌上/.test(kw) ? '常温' : '冷藏';
  return { loc, rest: m[2].trim() };
}

function stripLocAndExpiry(str) {
  return String(str || '')
    .replace(/__E\d+__/g, '')
    .replace(/(?:放进?|放到|放在|存|入)?(?:冰箱)?(?:冷冻室?|冷冻区|冻层|速冻区|冷藏室?|冷藏区|保鲜层|保鲜区|常温区?|常温|室温|外面|桌上|橱柜)(?:里|里面|中)?/g, '')
    .trim();
}

function isTrailingModifierClause(clause) {
  const s = String(clause || '').trim();
  if (!s || /(?:全都|全部|全|都|这些)/.test(s)) return false;
  const rem = stripLocAndExpiry(s)
    .replace(/(?:刚|刚刚|已经|已)?(?:开封|开了封|拆封|打开|开袋|开瓶|开盒)(?:了)?(?:的)?/g, '')
    .replace(/(?:放进?|放到|放在)冰箱(?:里|里面)?/g, '')
    .replace(/^(?:的|了|吧|啊|呀|呢|哦|哈|\s)+$/g, '')
    .trim();
  return !rem;
}

function extractBatchLocationClause(clause) {
  const m = String(clause || '').trim().match(
    /^(?:这些|它们|上面这些|全都|全部|全|都)(?:是|放进?|放到|放在|存|入)?(?:冰箱)?(冷冻室?|冷冻区|冻层|速冻区|冷藏室?|冷藏区|保鲜层|保鲜区|常温区?|常温|室温|橱柜|外面|桌上)(?:里|里面|中)?(?:的|吧|啊|哦)?$/
  );
  if (!m) return '';
  const kw = m[1];
  return /冻/.test(kw) ? '冷冻' : /常温|室温|橱柜|外面|桌上/.test(kw) ? '常温' : '冷藏';
}

function splitRunOnItems(segment) {
  // Split zero-punctuation ASR streams such as:
  //   "两个西红柿三个土豆五百克__P0__"
  //   "牛腩500克三个番茄"
  //   "一瓶海天金标生抽500mL放常温两盒鲜牛奶"
  const qtyStartRe = new RegExp(
    '(?:(?:刚|刚刚|已经|已)?(?:开封|开了封|拆封|打开)的\\s*)?(?:' +
    '(?:俩|仨)(?=[\\u3400-\\u9fff_])|' +
    '半\\s*' + UNIT_PATTERN + '|' +
    NUM_PATTERN + '\\s*斤\\s*' + NUM_PATTERN + '\\s*两|' +
    NUM_PATTERN + '\\s*(?:斤|公斤|千克|kg|盒|瓶|袋|包|个|根|颗|块)\\s*半|' +
    NUM_PATTERN + '\\s*' + UNIT_PATTERN +
    ')',
    'gi'
  );

  const matches = [];
  let m;
  while ((m = qtyStartRe.exec(segment)) !== null) {
    matches.push({ index: m.index, end: m.index + m[0].length, text: m[0] });
  }
  if (matches.length < 2) return [segment];

  const cuts = [];
  let lastKept = matches[0];
  for (let i = 1; i < matches.length; i++) {
    const cur = matches[i];
    const prev = lastKept;
    const between = segment.slice(prev.end, cur.index).trim();
    const nextStart = i + 1 < matches.length ? matches[i + 1].index : segment.length;
    const afterCurToNext = segment.slice(cur.end, nextStart).trim();
    const afterCurAll = segment.slice(cur.end).trim();

    const prevIsSpec = SPEC_UNIT_RE.test(prev.text);
    const prevIsContainer = CONTAINER_UNIT_RE.test(prev.text);
    const curIsSpec = SPEC_UNIT_RE.test(cur.text);
    const curIsContainer = CONTAINER_UNIT_RE.test(cur.text);

    // Case A: "纯牛奶250mL两盒" -> spec immediately followed by container at end of item
    if (prevIsSpec && curIsContainer && !between && !stripLocAndExpiry(afterCurToNext)) {
      continue;
    }
    // Case B: "一瓶1.5升矿泉水" / "两盒250mL纯牛奶" -> container immediately followed by inline spec
    if (prevIsContainer && curIsSpec && !between) {
      continue;
    }
    // Case C: "一瓶海天金标生抽500mL放常温两盒鲜牛奶" -> inline spec after container-prefixed name with no name of its own
    if (prevIsContainer && curIsSpec && !/[\u3400-\u9fffA-Za-z_]/.test(stripLocAndExpiry(afterCurToNext))) {
      continue;
    }

    const hasNameBetween = /[\u3400-\u9fffA-Za-z_]/.test(stripLocAndExpiry(between));
    const hasNameAfter = /^[\u3400-\u9fffA-Za-z_]/.test(afterCurAll.replace(/^(?:的|之)/, ''));
    if (hasNameBetween || (!between && hasNameAfter)) {
      cuts.push(cur.index);
      lastKept = cur;
    }
  }
  if (!cuts.length) return [segment];

  const out = [];
  let start = 0;
  for (const idx of cuts) {
    const part = segment.slice(start, idx).trim();
    if (part) out.push(part);
    start = idx;
  }
  const tail = segment.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function segmentText(text) {
  // Protect spaces between number and unit ("500 g", "3 个") before splitting on spaces.
  const spaceProtected = text.replace(
    new RegExp('(' + NUM_PATTERN + ')\\s+(' + UNIT_PATTERN + ')', 'gi'),
    '$1$2'
  );
  // First split by punctuation / newlines.
  const rawClauses = spaceProtected
    .split(/[，,、。；;！!？?\n]+/)
    .map(c => c.trim())
    .filter(Boolean);

  // Merge comma-separated trailing modifier clauses ("一盒鲜牛奶，明天到期", "半盒纯牛奶，刚开封的")
  // back onto the preceding item clause.
  const mergedClauses = [];
  for (const clause of rawClauses) {
    if (mergedClauses.length && isTrailingModifierClause(clause)) {
      mergedClauses[mergedClauses.length - 1] += ' ' + clause;
    } else {
      mergedClauses.push(clause);
    }
  }

  const qtyOnlyRe = new RegExp('^[xX×*]?' + NUM_PATTERN + '(?:' + UNIT_PATTERN + ')?$', 'i');
  const results = [];
  for (const rawClause of mergedClauses) {
    const batchLoc = extractBatchLocationClause(rawClause);
    if (batchLoc) {
      results.push({ batchLoc });
      continue;
    }
    const stripped = stripLeadingFraming(rawClause);
    if (!stripped) continue;
    const { loc: clauseLoc, rest } = extractClausePrefixLocation(stripped);

    // Split on Chinese conjunctions (avoiding 和牛/和风/和味/和面/和饼/和果).
    const conjParts = rest
      .split(/(?:还有|以及|另外|再加(?:上)?|加上|再买(?:了)?|顺便买(?:了)?|顺手买(?:了)?|外加|跟|和(?!牛|风|味|面|饼|果))/)
      .map(p => p.trim())
      .filter(Boolean);

    for (const rawPart of conjParts) {
      const partStripped = stripLeadingFraming(rawPart);
      if (!partStripped) continue;
      const { loc: partLoc, rest: part } = extractClausePrefixLocation(partStripped);
      const effectiveLoc = partLoc || clauseLoc;

      // Split whitespace-separated items like "两个苹果 三个梨 一个西瓜"
      // while keeping modifier tokens ("500克放冷冻", "__E0__", "x12") glued to their item.
      const tokens = part.split(/\s+/).filter(Boolean);
      const mergedTokens = [];
      for (const tok of tokens) {
        const core = stripLocAndExpiry(tok);
        const isModifierOnly = !core || qtyOnlyRe.test(core) || isTrailingModifierClause(tok);
        const prevIsLeadModifier = mergedTokens.length && !stripLocAndExpiry(mergedTokens[mergedTokens.length - 1]);
        if ((isModifierOnly && mergedTokens.length) || prevIsLeadModifier) {
          mergedTokens[mergedTokens.length - 1] += ' ' + tok;
        } else {
          mergedTokens.push(tok);
        }
      }
      for (const piece of mergedTokens) {
        for (const sub of splitRunOnItems(piece)) {
          const clean = stripLeadingFraming(sub);
          if (clean) results.push({ raw: clean, clauseLoc: effectiveLoc });
        }
      }
    }
  }
  return results;
}

function parseQtyExpression(rawExpr) {
  const s = rawExpr.trim();
  // Colloquial 俩 / 仨
  if (s === '俩') return { quantity: 2, unit: '个' };
  if (s === '仨') return { quantity: 3, unit: '个' };

  // "一斤二两" -> 1.2 斤
  const jinLiang = s.match(new RegExp('^(' + NUM_PATTERN + ')\\s*斤\\s*(' + NUM_PATTERN + ')\\s*两$'));
  if (jinLiang) {
    const j = parseSpokenNumber(jinLiang[1]);
    const l = parseSpokenNumber(jinLiang[2]);
    if (Number.isFinite(j) && Number.isFinite(l)) {
      return { quantity: roundQty(j + l / 10), unit: '斤' };
    }
  }

  // "一斤半" / "两盒半" / "一个半" / "一公斤半"
  const unitHalf = s.match(new RegExp('^(' + NUM_PATTERN + ')\\s*(' + UNIT_PATTERN + ')\\s*半$', 'i'));
  if (unitHalf) {
    const n = parseSpokenNumber(unitHalf[1]);
    if (Number.isFinite(n)) {
      return convertSpecialUnit(roundQty(n + 0.5), unitHalf[2]);
    }
  }

  // "半斤" / "半盒" / "半瓶" / "半两"
  const halfUnit = s.match(new RegExp('^半\\s*(' + UNIT_PATTERN + ')$', 'i'));
  if (halfUnit) {
    return convertSpecialUnit(0.5, halfUnit[1]);
  }

  // Standard "<num><unit>"
  const std = s.match(new RegExp('^(' + NUM_PATTERN + ')\\s*(' + UNIT_PATTERN + ')$', 'i'));
  if (std) {
    const n = parseSpokenNumber(std[1]);
    if (Number.isFinite(n)) {
      return convertSpecialUnit(n, std[2]);
    }
  }
  return null;
}

function convertSpecialUnit(quantity, rawUnit) {
  const u = String(rawUnit || '').trim();
  if (u === '两') return { quantity: roundQty(quantity * 50), unit: 'g' };
  if (u === '打') return { quantity: roundQty(quantity * 12), unit: '个' };
  if (u === '对' || u === '双') return { quantity: roundQty(quantity * 2), unit: '个' };
  return { quantity, unit: normalizeUnit(u) };
}

function parseSingleItem(segment, clauseLoc, exps, protectedMap, nowMs) {
  let text = segment.trim();
  if (!text) return null;

  // 1. Extract masked expiry tokens
  let expiry = '';
  let source = 'manual';
  text = text.replace(/__E(\d+)__/g, (_, idx) => {
    const hit = exps[Number(idx)];
    if (hit && !expiry) {
      expiry = hit.expiry;
      source = hit.source;
    }
    return ' ';
  }).trim();

  // 2. Extract opened-state cue
  let opened = false;
  let halfFromOpened = false;
  if (/(?:喝|吃|用)了一半(?:的)?/.test(text)) {
    opened = true;
    halfFromOpened = true;
    text = text.replace(/(?:喝|吃|用)了一半(?:的)?/g, ' ').trim();
  }
  const openCueRe = /(?:刚|刚刚|已经|已)?(?:开封|开了封|拆封|打开|开袋|开瓶|开盒)(?:了)?(?:的)?/g;
  if (openCueRe.test(text)) {
    opened = true;
    text = text.replace(openCueRe, ' ').trim();
  }

  // 3. Extract explicit location (anywhere as prefix or suffix)
  let explicitLocation = '';
  const locPatterns = [
    ['冷冻', /(?:放进?|放到|放在|存|入)?(?:冰箱)?(?:冷冻室?|冷冻区|冻层|速冻区|冰冻|冻起来|冻着|冷冻)(?:里|里面|中)?/],
    ['常温', /(?:放进?|放到|放在|存)?(?:常温区?|常温保存|常温|室温|放外面|放桌上|放橱柜|放柜子里?|外面|桌上|橱柜)/],
    ['冷藏', /(?:放进?|放到|放在|存|入)?(?:冰箱)?(?:冷藏室?|冷藏区|保鲜层|保鲜区|冷藏)(?:里|里面|中)?/],
  ];
  for (const [loc, re] of locPatterns) {
    if (re.test(text)) {
      explicitLocation = loc;
      text = text.replace(re, ' ').trim();
      break;
    }
  }
  // Strip generic "放冰箱里" without overriding smart suggestedLocation
  text = text.replace(/(?:放进?|放到|放在)冰箱(?:里|里面)?/g, ' ').trim();

  // Clean leading verb/particle fillers before quantity parsing (never touching "有机...")
  text = text.replace(/^(?:的\s*|还有|放了|存了|买了|加了|拿了|剩了|剩下|里边有|里面有|里有|有(?=\s*(?:\d|[零〇一二两三四五六七八九十百半俩仨])))\s*/, '').trim();
  // Clean trailing conversational particles
  text = text.replace(/(?:啊|呀|吧|呢|哦|哈|谢谢|搞定|完毕|好了)+$/g, '').trim();
  text = text.replace(/\s+/g, ' ').trim();

  // 4. Extract quantity & unit (prefix, suffix, or xN multiplier)
  let quantity = null;
  let unit = '';
  const qtyGroup =
    '(?:(?:俩|仨)|' +
    '半\\s*' + UNIT_PATTERN + '|' +
    NUM_PATTERN + '\\s*斤\\s*' + NUM_PATTERN + '\\s*两|' +
    NUM_PATTERN + '\\s*' + UNIT_PATTERN + '\\s*半|' +
    NUM_PATTERN + '\\s*' + UNIT_PATTERN + ')';

  // 4a. Trailing multiplier: "牛奶 x2", "鸡蛋×3", "苹果*4"
  const multTail = text.match(/^(.*?)\s*[xX×*]\s*(\d+(?:\.\d{1,2})?)\s*$/);
  if (multTail) {
    const val = parseSpokenNumber(multTail[2]);
    if (Number.isFinite(val)) {
      quantity = val;
      text = multTail[1].trim();
    }
  }

  // 4b. Prefix quantity: "两盒纯牛奶", "500克牛腩", "半斤排骨", "俩苹果"
  if (quantity === null) {
    const preRe = new RegExp('^(' + qtyGroup + ')\\s*(?:的\\s*)?(.+)$', 'i');
    const pre = text.match(preRe);
    if (pre) {
      const parsed = parseQtyExpression(pre[1]);
      const rest = pre[2].trim();
      // Guard: ensure rest actually contains a name character
      if (parsed && /[\u3400-\u9fffA-Za-z_]/.test(rest)) {
        quantity = parsed.quantity;
        unit = parsed.unit;
        text = rest;
      }
    }
  }

  // 4c. Suffix quantity: "纯牛奶两盒", "牛腩 500 克", "纯牛奶250mL两盒", "排骨半斤"
  if (quantity === null) {
    const sufRe = new RegExp('^(.+?)\\s*(' + qtyGroup + ')$', 'i');
    const suf = text.match(sufRe);
    if (suf) {
      const head = suf[1].trim();
      const parsed = parseQtyExpression(suf[2]);
      if (parsed && /[\u3400-\u9fffA-Za-z_]/.test(head)) {
        quantity = parsed.quantity;
        unit = parsed.unit;
        text = head;
      }
    }
  }

  // 4d. Bare trailing Arabic integer: "番茄 3"
  if (quantity === null) {
    const bare = text.match(/^(.+?)\s+(\d+(?:\.\d{1,2})?)$/);
    if (bare) {
      const val = parseSpokenNumber(bare[2]);
      if (Number.isFinite(val) && val <= 99) {
        quantity = val;
        text = bare[1].trim();
      }
    }
  }

  // 5. Restore protected terms and clean name
  let name = unmask(text, protectedMap)
    .replace(/^(?:的|了|一些|一点|买了|放了|存了|还有)+/, '')
    .replace(/(?:的|了|呢|吧|啊|呀|哦|哈)+$/, '')
    .replace(/\s+/g, '')
    .trim()
    .slice(0, 80);

  if (!name || !/[\u3400-\u9fffA-Za-z]/.test(name)) return null;
  if (/^[\d\s.,:;!?-]+$/.test(name) || NOISE_ONLY_RE.test(name)) return null;
  // Never emit a pure quantity/unit fragment ("500克", "一瓶") as an item name
  if (new RegExp('^' + NUM_PATTERN + '?\\s*' + UNIT_PATTERN + '$', 'i').test(name)) return null;
  // Reject non-food chatter/questions when no quantity, expiry, or opened cue was extracted
  if (quantity === null && !expiry && !opened && CHATTER_CLAUSE_RE.test(name)) return null;
  if (name.length === 1 && !/^(?:梨|桃|枣|姜|蒜|葱|虾|蟹|鱼|蛋|米|面|油|盐|糖|醋|茶|酒|奶|肉|瓜|豆|菇|藕|笋|梅|杏|李|柿|柚|橙|橘|柑|栗|莓)$/.test(name)) {
    return null;
  }

  // 6. Finalize quantity, unit, location, and opened-state shelf suggestion
  let quantityInferred = false;
  if (quantity === null) {
    if (halfFromOpened) {
      quantity = 0.5;
    } else {
      quantity = 1;
      quantityInferred = true;
    }
  }

  const finalUnit = unit || spokenDefaultUnit(name, !quantityInferred || halfFromOpened);
  const unitChosen = Boolean(unit);
  let location = explicitLocation || clauseLoc || (typeof suggestedLocation === 'function' ? suggestedLocation(name) : '冷藏');
  let openedAt = '';

  if (opened) {
    const sug = typeof openedShelfSuggestion === 'function'
      ? openedShelfSuggestion(name, location, expiry, nowMs)
      : null;
    openedAt = (sug && sug.todayIso) || addDaysIso(0, nowMs);
    if (sug) {
      if (!explicitLocation && !clauseLoc && sug.suggestMoveToChilled) {
        location = sug.targetLocation;
      }
      if (!expiry && sug.suggestedExpiry) {
        expiry = sug.suggestedExpiry;
        source = 'estimate';
      }
    }
  }

  return {
    name,
    quantity,
    unit: finalUnit,
    unitChosen,
    location,
    explicitLocation: Boolean(explicitLocation || clauseLoc),
    expiry,
    source,
    ...(openedAt ? { openedAt } : {}),
    quantityInferred,
  };
}

function parseSpokenGroceries(rawInput, options = {}) {
  const nowMs = options.nowMs || Date.now();
  const normalized = String(rawInput || '')
    .normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    .replace(/^\s*(?:\d+(?:\.(?!\d)|[、)）])|[•·\-—*])\s*/gm, '')
    .trim();

  if (!normalized) return { items: [], skipped: [] };

  // Mask protected number-bearing food names first, then expiry phrases
  const { text: protectedText, map: protectedMap } = maskProtected(normalized);
  const { text: expMasked, exps } = maskExpiries(protectedText, nowMs);

  const segments = segmentText(expMasked);
  const items = [];
  const skipped = [];
  let batchStartIdx = 0;

  for (const seg of segments) {
    if (seg.batchLoc) {
      for (let i = batchStartIdx; i < items.length; i++) {
        if (!items[i].explicitLocation) {
          items[i].location = seg.batchLoc;
        }
      }
      batchStartIdx = items.length;
      continue;
    }
    const parsed = parseSingleItem(seg.raw, seg.clauseLoc, exps, protectedMap, nowMs);
    if (parsed) {
      items.push(parsed);
      if (items.length >= 20) break;
    } else {
      const restored = unmask(seg.raw.replace(/__E\d+__/g, '').trim(), protectedMap);
      if (restored) skipped.push(restored);
    }
  }

  return {
    items: items.map(({ explicitLocation, ...rest }) => rest),
    skipped,
  };
}

module.exports = {
  DEMO_VOICE_SAMPLES,
  PROTECTED_TERMS,
  parseSpokenNumber,
  parseSpokenGroceries,
};
