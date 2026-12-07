'use strict';
// Counts come only from unique detector IDs, never from a model's numeric guess.
const ALIAS_MAP = {
  西红柿: '番茄',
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
};

const CONTAINER_UNIT_RULES = [
  ['盒', /盒装|豆腐|酸奶|布丁|草莓盒|蓝莓盒/],
  ['瓶', /瓶装|饮料|果汁|可乐|矿泉水|啤酒|酱油|生抽|老抽|陈醋|米醋|料酒/],
];

const UNCOUNTABLE_RE = /肉|排骨|里脊|五花|牛腩|牛排|鱼|虾|蟹|贝|葡萄|提子|樱桃|蓝莓|草莓|圣女果|小番茄|豆角|四季豆|青豆|豌豆|毛豆|菠菜|油菜|菜心|小白菜|空心菜|韭菜|香菜|芹菜|小葱|菇|木耳|银耳|大米|面粉|面条|食用油|牛奶|豆浆|汤|酱/;

const PRODUCE_UNIT_RULES = [
  ['根', /黄瓜|胡萝卜|白萝卜|青萝卜|萝卜|玉米|香蕉|丝瓜|苦瓜|山药|莲藕|香肠|火腿肠|大葱|西葫芦/],
  ['颗', /大白菜|白菜|卷心菜|西兰花|花椰菜|生菜|大蒜/],
  ['个', /苹果|梨|橙|橘|柑|柚|柠檬|番茄|土豆|红薯|鸡蛋|鸭蛋|鹅蛋|皮蛋|咸鸭蛋|桃|杏|李|柿|猕猴桃|牛油果|芒果|火龙果|木瓜|石榴|百香果|西瓜|哈密瓜|甜瓜|菠萝|南瓜|冬瓜|茄子|青椒|甜椒|辣椒|洋葱|馒头|包子/],
];

function canonicalName(name) {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  return ALIAS_MAP[trimmed] || trimmed;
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

function applyCounts(rows, raw, objectCount) {
  const items = Array.isArray(raw?.candidates) ? raw.candidates : [];
  const claimants = new Map();
  for (const item of items) {
    const key = canonicalName(item?.name);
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
    const key = canonicalName(row.name);
    if (!key || seenCanonical.has(key)) continue;
    seenCanonical.add(key);
    dedupedRows.push({ ...row, name: key });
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

function applyVideoCounts(rows, raw, frameObjectCounts) {
  const counts = Array.isArray(frameObjectCounts) ? frameObjectCounts : [];
  const totalFrames = counts.length;
  const claimantsByFrame = counts.map(() => new Map());
  const items = Array.isArray(raw?.candidates) ? raw.candidates : [];

  for (const item of items) {
    const key = canonicalName(item?.name);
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
    const key = canonicalName(row.name);
    if (!key || seenCanonical.has(key)) continue;
    seenCanonical.add(key);
    dedupedRows.push({ ...row, name: key });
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

module.exports = { applyCounts, applyVideoCounts, canonicalName, countableUnit };
