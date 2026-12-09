'use strict';
// Counts come only from unique detector IDs, never from a model's numeric guess.
const ALIAS_MAP = {
  西红柿: '番茄',
  大西红柿: '番茄',
  小番茄: '圣女果',
  马铃薯: '土豆',
  洋芋: '土豆',
  青瓜: '黄瓜',
  地瓜: '红薯',
  番薯: '红薯',
  包菜: '卷心菜',
  圆白菜: '卷心菜',
  花菜: '花椰菜',
  奇异果: '猕猴桃',
  车厘子: '樱桃',
  桔子: '橘子',
  彩椒: '甜椒',
  灯笼椒: '甜椒',
  蒜头: '大蒜',
  蒜瓣: '大蒜',
  老姜: '生姜',
  子姜: '生姜',
  青萝卜: '萝卜',
};

// Explicit packaging qualifiers take priority over food-type defaults (e.g. 瓶装牛奶 -> 瓶).
const CONTAINER_UNIT_RULES = [
  ['箱', /整箱|箱装|礼盒/],
  ['桶', /桶装/],
  ['听', /听装|易拉罐/],
  ['罐', /罐装|罐头|午餐肉|奶粉|豆豉鲮鱼|八宝粥/],
  ['瓶', /瓶装/],
  ['袋', /袋装/],
  ['盒', /盒装/],
  ['包', /包装/],
  ['袋', /速冻|水饺|饺子|汤圆|馄饨|抄手|云吞|手抓饼|吐司|面包|挂面|面粉|大米|小米|糯米|糙米|黑米|干香菇|干木耳|腐竹|粉丝|粉条|薯片|饼干|牛肉干|猪肉脯|肉松|虾滑|鱼丸|贡丸|牛肉丸|肉丸|鱼豆腐|蟹棒|蟹柳/],
  ['包', /方便面|泡面|火锅底料|榨菜|海苔|紫菜|咖啡粉|麦片|燕麦(?!奶)/],
  ['盒', /(?:^|[^鱼])豆腐(?!干|皮|乳)|酸奶|布丁|草莓盒|蓝莓盒|纯牛奶|鲜牛奶|巴氏奶|常温奶|灭菌乳|牛奶|燕麦奶|豆奶|椰奶|牛奶盒|鸡蛋盒|奶酪|芝士|黄油/],
  ['瓶', /饮料|果汁|橙汁|苹果汁|可乐|雪碧|芬达|苏打水|气泡水|矿泉水|纯净水|啤酒|红酒|白酒|酱油|生抽|老抽|陈醋|米醋|白醋|香醋|料酒|蚝油|食用油|花生油|橄榄油|菜籽油|调和油|香油|芝麻油|蜂蜜|老干妈|腐乳|果酱|番茄酱|沙拉酱|豆瓣酱|蒜蓉酱|养乐多|乳酸菌|茶饮|冰红茶|绿茶|乌龙茶|凉茶|奶茶|椰子水|咖啡|豆浆/],
];

const UNCOUNTABLE_RE = /肉|排骨|里脊|五花|牛腩|牛排|鱼|虾|蟹|贝|葡萄|提子|樱桃|蓝莓|草莓|圣女果|小番茄|豆角|四季豆|青豆|豌豆|毛豆|菠菜|油菜|菜心|小白菜|空心菜|韭菜|香菜|芹菜|小葱|菇|木耳|银耳|大米|面粉|面条|食用油|汤|酱/;

const PRODUCE_UNIT_RULES = [
  ['根', /黄瓜|胡萝卜|白萝卜|青萝卜|萝卜|玉米|香蕉|丝瓜|苦瓜|山药|莲藕|香肠|火腿肠|大葱|西葫芦/],
  ['颗', /大白菜|白菜|卷心菜|西兰花|花椰菜|生菜|大蒜/],
  ['个', /苹果|梨|橙|橘|柑|柚|柠檬|番茄|土豆|红薯|鸡蛋|鸭蛋|鹅蛋|皮蛋|咸鸭蛋|桃|杏|李|柿|猕猴桃|牛油果|芒果|火龙果|木瓜|石榴|百香果|西瓜|哈密瓜|甜瓜|菠萝|南瓜|冬瓜|茄子|青椒|甜椒|辣椒|洋葱|馒头|包子/],
];

const PANTRY_LOCATION_RE = /大米|丝苗米|香米|东北米|籼米|粳米|小米|糯米(?!饭)|糙米|黑米|面粉|糯米粉|粘米粉|淀粉|挂面|方便面|泡面|意面|意大利面|食用油|花生油|橄榄油|菜籽油|调和油|香油|芝麻油|酱油|生抽|老抽|豉油|鱼露|陈醋|米醋|白醋|香醋|料酒|白糖|冰糖|红糖|食盐|蜂蜜|味精|鸡精|胡椒粉|花椒|八角|桂皮|干辣椒|牛肉干|猪肉脯|肉松|奶粉|干货|干香菇|干木耳|干腐竹|腐竹|粉丝|粉条|紫菜|绿豆(?!芽|沙|糕)|红豆(?!沙|糕|包)|黄豆(?!芽|酱|浆)|红枣|枸杞|桂圆干|葡萄干|坚果|核桃|杏仁|花生|瓜子|腰果|茶叶|咖啡|饼干|薯片|巧克力|糖果|罐头|午餐肉|豆豉鲮鱼|纯牛奶|常温奶|灭菌乳|矿泉水|纯净水|土豆|马铃薯|洋芋|红薯|地瓜|番薯|紫薯|洋葱|大蒜|蒜头|生姜|老姜/;
const CHILLED_OVERRIDE_RE = /冰鲜|冷鲜|鲜肉|卤|熟食|烧鸡|烤鸭|火腿|培根|烤肠|香肠/;
const FROZEN_LOCATION_RE = /速冻|冷冻|水饺|饺子|汤圆|馄饨|抄手|云吞|手抓饼|冰淇淋|雪糕|冷饮|冰棒|虾仁|虾滑|鱼丸|贡丸|牛肉丸|肉丸|鱼豆腐|蟹棒|蟹柳|牛排|牛腩|牛腱|羊排|羊肉卷|肥牛|排骨|五花肉|梅花肉|里脊|肉馅|鸡胸|鸡腿|鸡翅|鸡爪|鸭腿|鸭翅|鱼块|鳕鱼|冻虾|冻肉|冻玉米/;

function suggestLocation(name) {
  const n = typeof name === 'string' ? name.trim() : '';
  if (!n) return '冷藏';
  if (PANTRY_LOCATION_RE.test(n)) return '常温';
  if (CHILLED_OVERRIDE_RE.test(n)) return '冷藏';
  if (FROZEN_LOCATION_RE.test(n)) return '冷冻';
  return '冷藏';
}

function resolveFamilyAlias(value, familyAliases) {
  if (!value || !familyAliases || typeof familyAliases !== 'object' || Array.isArray(familyAliases)) {
    return value;
  }
  let current = value;
  const seen = new Set([current]);
  for (let i = 0; i < 6; i++) {
    const entry = familyAliases[current];
    const next = typeof entry === 'string' ? entry.trim() : (entry && typeof entry.to === 'string' ? entry.to.trim() : '');
    if (!next || seen.has(next)) break;
    seen.add(next);
    current = next;
  }
  return current;
}

function canonicalName(name, familyAliases = null) {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed) return '';
  const directFamily = resolveFamilyAlias(trimmed, familyAliases);
  if (directFamily !== trimmed) return directFamily;
  const builtin = ALIAS_MAP[trimmed] || trimmed;
  return resolveFamilyAlias(builtin, familyAliases);
}

function applyFamilyAliases(rows, familyAliases) {
  if (!Array.isArray(rows) || !familyAliases || typeof familyAliases !== 'object') return rows;
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    const rawName = typeof row?.name === 'string' ? row.name.trim() : '';
    const fam = resolveFamilyAlias(rawName, familyAliases);
    if (!fam || seen.has(fam)) continue;
    seen.add(fam);
    out.push(fam !== rawName ? { ...row, name: fam, aliasOf: rawName } : row);
  }
  return out;
}

function countableUnit(name) {
  for (const [unit, pattern] of CONTAINER_UNIT_RULES) {
    if (pattern.test(name)) return unit;
  }
  if (UNCOUNTABLE_RE.test(name)) return null;
  for (const [unit, pattern] of PRODUCE_UNIT_RULES) {
    if (pattern.test(name)) return unit;
  }
  return null;
}

function applyCounts(rows, raw, objectCount, familyAliases = null) {
  const items = Array.isArray(raw?.candidates) ? raw.candidates : [];
  const claimants = new Map();
  for (const item of items) {
    const key = canonicalName(item?.name, familyAliases);
    if (!key || !Array.isArray(item.ids)) continue;
    for (const id of new Set(item.ids)) {
      if (!Number.isInteger(id) || id < 1 || id > objectCount) continue;
      if (!claimants.has(id)) claimants.set(id, new Set());
      claimants.get(id).add(key);
    }
  }

  const seenCanonical = new Set();
  const dedupedRows = [];
  for (const row of rows) {
    const rawName = typeof row?.name === 'string' ? row.name.trim() : '';
    const key = canonicalName(rawName, familyAliases);
    if (!key || seenCanonical.has(key)) continue;
    seenCanonical.add(key);
    const byFamily = resolveFamilyAlias(rawName, familyAliases) !== rawName;
    dedupedRows.push({ ...row, name: key, ...(byFamily ? { aliasOf: rawName } : {}) });
  }

  return dedupedRows.map(row => {
    const ids = [];
    const conflictIds = [];
    const rivals = new Set();
    for (const [id, names] of claimants.entries()) {
      if (!names.has(row.name)) continue;
      if (names.size === 1) ids.push(id);
      else {
        conflictIds.push(id);
        for (const other of names) if (other !== row.name) rivals.add(other);
      }
    }
    const unit = countableUnit(row.name);
    if (!ids.length && !conflictIds.length) {
      return { ...row, countNote: '数量待填写：未获得可核对的检测目标' };
    }
    if (!ids.length) {
      return {
        ...row,
        conflictIds,
        ...(rivals.size ? { alternatives: [...rivals].slice(0, 2) } : {}),
        countNote: '有 ' + conflictIds.length + ' 个检测目标归属存在争议，请核对名称与数量',
      };
    }
    const conflictHint = conflictIds.length ? '（另有 ' + conflictIds.length + ' 个争议目标请核对）' : '';
    return {
      ...row,
      detectedCount: ids.length,
      ...(conflictIds.length ? { conflictIds } : {}),
      countNote: '检测到 ' + ids.length + ' 个可见目标，请核对遮挡和漏检' + conflictHint,
      quantity: unit ? ids.length : null,
      unit: unit || row.unit,
    };
  });
}

function applyVideoCounts(rows, raw, frameObjectCounts, familyAliases = null) {
  const counts = Array.isArray(frameObjectCounts) ? frameObjectCounts : [];
  const totalFrames = counts.length;
  const claimantsByFrame = counts.map(() => new Map());
  const items = Array.isArray(raw?.candidates) ? raw.candidates : [];

  for (const item of items) {
    const key = canonicalName(item?.name, familyAliases);
    if (!key || !Array.isArray(item.frames)) continue;
    for (const entry of item.frames) {
      const frameNo = entry?.frame;
      if (!Number.isInteger(frameNo) || frameNo < 1 || frameNo > totalFrames) continue;
      if (!Array.isArray(entry.ids)) continue;
      const limit = counts[frameNo - 1];
      const frameMap = claimantsByFrame[frameNo - 1];
      for (const id of new Set(entry.ids)) {
        if (!Number.isInteger(id) || id < 1 || id > limit) continue;
        if (!frameMap.has(id)) frameMap.set(id, new Set());
        frameMap.get(id).add(key);
      }
    }
  }

  const seenCanonical = new Set();
  const dedupedRows = [];
  for (const row of rows) {
    const rawName = typeof row?.name === 'string' ? row.name.trim() : '';
    const key = canonicalName(rawName, familyAliases);
    if (!key || seenCanonical.has(key)) continue;
    seenCanonical.add(key);
    const byFamily = resolveFamilyAlias(rawName, familyAliases) !== rawName;
    dedupedRows.push({ ...row, name: key, ...(byFamily ? { aliasOf: rawName } : {}) });
  }

  return dedupedRows.map(row => {
    const frameCounts = [];
    let maxCount = 0;
    let conflictCount = 0;
    const rivals = new Set();

    for (let f = 0; f < totalFrames; f++) {
      let unambiguous = 0;
      for (const names of claimantsByFrame[f].values()) {
        if (!names.has(row.name)) continue;
        if (names.size === 1) {
          unambiguous++;
        } else {
          conflictCount++;
          for (const other of names) if (other !== row.name) rivals.add(other);
        }
      }
      frameCounts.push(unambiguous);
      if (unambiguous > maxCount) maxCount = unambiguous;
    }

    const unit = countableUnit(row.name);
    if (maxCount === 0 && conflictCount === 0) {
      return { ...row, countNote: '数量待填写：各帧均未获得可核对的检测目标' };
    }
    if (maxCount === 0) {
      return {
        ...row,
        conflictCount,
        ...(rivals.size ? { alternatives: [...rivals].slice(0, 2) } : {}),
        countNote: '有 ' + conflictCount + ' 处检测目标归属存在争议，请核对名称与数量',
      };
    }
    const frameLabel = totalFrames > 1 ? '（共 ' + totalFrames + ' 帧）' : '';
    const conflictHint = conflictCount ? '（另有 ' + conflictCount + ' 处争议目标请核对）' : '';
    return {
      ...row,
      detectedCount: maxCount,
      frameCounts,
      ...(conflictCount ? { conflictCount } : {}),
      countNote: '单帧最多检测到 ' + maxCount + ' 个可见目标' + frameLabel + '，请核对遮挡、分层与漏检' + conflictHint,
      quantity: unit ? maxCount : null,
      unit: unit || row.unit,
    };
  });
}

module.exports = { applyCounts, applyVideoCounts, applyFamilyAliases, canonicalName, countableUnit, suggestLocation };
