const api = require('../../utils/api');
const { stepQuantity } = require('../../utils/food-units');

const EXCLUDE_KEY = 'recipe-exclude-v1';
const EXCLUDE_PRESETS = ['香菜', '葱', '姜', '蒜', '辣椒', '花生', '海鲜'];

function defaultCookAmount(maxQty, unit) {
  const max = Number(maxQty);
  if (!Number.isFinite(max) || max <= 0) return '1';
  const u = typeof unit === 'string' ? unit.trim() : '';
  let amount;
  if (/^(?:g|mL|克|毫升)$/i.test(u)) {
    amount = max <= 100 ? max : Math.min(max, Math.max(50, Math.round(max / 2 / 50) * 50));
  } else if (/^(?:kg|斤|L|千克|公斤|升)$/i.test(u)) {
    amount = Math.min(max, 0.5);
  } else {
    amount = Math.min(max, 1);
  }
  return String(Math.round(amount * 1e6) / 1e6);
}

function decorateCookRows(rows) {
  let selected = 0;
  let hasError = false;
  let willClear = 0;
  const list = (rows || []).map(row => {
    const raw = row.qty == null ? '' : String(row.qty).trim();
    const num = Number(raw);
    let error = '';
    if (row.checked) {
      selected++;
      if (raw === '' || !Number.isFinite(num) || num <= 0) {
        error = '请输入大于 0 的消耗数量';
      } else if (num > row.max + 1e-6) {
        error = '不能超过当前库存 ' + row.max + ' ' + row.unit;
      }
      if (error) hasError = true;
      else if (Math.abs(num - row.max) <= 1e-6) willClear++;
    }
    return { ...row, error };
  });
  return { cookRows: list, cookSelectedCount: selected, cookHasError: hasError, cookWillClearCount: willClear };
}

function decorateRecipe(r) {
  const metaParts = [];
  if (r.category) metaParts.push(r.category);
  if (r.difficulty) metaParts.push('难度 ' + r.difficulty);
  if (r.calories) metaParts.push('约 ' + r.calories + ' kcal');
  const coveragePct = typeof r.coverage === 'number' ? Math.max(0, Math.min(100, Math.round(r.coverage * 100))) : 0;
  if (typeof r.coverage === 'number') metaParts.push('匹配 ' + coveragePct + '%');
  const matchedPills = (r.matched || []).map(m => ({
    label: typeof m === 'string' ? m : (m.need || m.name || ''),
    expiring: Boolean(m && m.expiring),
  })).filter(p => p.label);
  const missingPills = (r.missing || []).map(name => ({ label: String(name || '') })).filter(p => p.label);
  return {
    ...r,
    coveragePct,
    matchedPills,
    missingPills,
    metaText: metaParts.join(' · '),
    matchedText: (r.matched || []).map(m => (m.expiring ? (m.need || m.name) + '(临期)' : (m.need || m))).join('、') || '暂无',
    missingText: (r.missing || []).join('、') || '无需补充',
  };
}

function pickSpotlight(ready, almost) {
  const readyExp = (ready || []).find(r => r.expiring > 0);
  if (readyExp) return { ...readyExp, spotlightLabel: '今日清临期推荐', spotlightTone: 'warn' };
  if (ready && ready.length) return { ...ready[0], spotlightLabel: '今日主推 · 马上可做', spotlightTone: 'ok' };
  const almostExp = (almost || []).find(r => r.expiring > 0);
  if (almostExp) return { ...almostExp, spotlightLabel: '差 1 样 · 清临期灵感', spotlightTone: 'warn' };
  return null;
}

function parseExclude(text) {
  const seen = new Set();
  const out = [];
  for (const part of String(text || '').split(/[\s,，、;；]+/)) {
    const clean = part.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 10) break;
  }
  return out;
}

function buildPresets(tags) {
  const set = new Set(tags || []);
  return EXCLUDE_PRESETS.map(name => ({ name, active: set.has(name) }));
}

function loadSavedExclude() {
  try {
    const saved = wx.getStorageSync(EXCLUDE_KEY);
    if (Array.isArray(saved)) return saved.filter(x => typeof x === 'string' && x.trim()).slice(0, 10);
  } catch { /* ignore storage errors */ }
  return [];
}

function saveExclude(tags) {
  try {
    if (tags && tags.length) wx.setStorageSync(EXCLUDE_KEY, tags);
    else wx.removeStorageSync(EXCLUDE_KEY);
  } catch { /* ignore storage errors */ }
}

Page({
  data: {
    loading: false,
    busy: false,
    error: '',
    servings: 2,
    options: [1, 2, 3, 4, 5, 6],
    excludeInput: '',
    excludeTags: [],
    excludeText: '',
    excludeOpen: false,
    presets: buildPresets([]),
    tab: '',
    tabChosen: false,
    stats: { ready: 0, almost: 0, inspiration: 0, total: 0 },
    buckets: { ready: [], almost: [], inspiration: [], all: [] },
    spotlight: null,
    visible: [],
    expanded: {},
    note: '',
    cookTarget: null,
    cookRows: [],
    cookSelectedCount: 0,
    cookHasError: false,
    cookWillClearCount: 0,
    cookAddShop: true,
  },
  onShow() {
    if (!this.excludeLoaded) {
      this.excludeLoaded = true;
      const saved = loadSavedExclude();
      if (saved.length) {
        this.setData({
          excludeTags: saved,
          excludeInput: saved.join(' '),
          excludeText: saved.join('、'),
          presets: buildPresets(saved),
        });
      }
    }
    return this.refresh();
  },
  onPullDownRefresh() { this.refresh(); },
  refresh() {
    return api.load(this, async () => {
      const exclude = this.data.excludeTags || [];
      const payload = { servings: this.data.servings, ...(exclude.length ? { exclude } : {}) };
      const s = await api.call('recipe.list', payload);
      const ready = (s.ready || []).map(decorateRecipe);
      const almost = (s.almost || []).map(decorateRecipe);
      const inspiration = (s.inspiration || []).map(decorateRecipe);
      const all = (s.recipes || []).map(decorateRecipe);
      const buckets = { ready, almost, inspiration, all };
      let tab = this.data.tab;
      if (!this.data.tabChosen || !buckets[tab]) {
        tab = ready.length ? 'ready' : almost.length ? 'almost' : inspiration.length ? 'inspiration' : 'all';
      }
      this.setData({
        buckets,
        spotlight: pickSpotlight(ready, almost),
        tab,
        visible: buckets[tab] || [],
        stats: {
          ready: ready.length,
          almost: almost.length,
          inspiration: inspiration.length,
          total: all.length,
        },
        note: s.note || '',
      });
    });
  },
  switchTab(e) {
    const tab = e.currentTarget.dataset.tab;
    const list = this.data.buckets[tab] || [];
    this.setData({ tab, tabChosen: true, visible: list });
  },
  toggleExcludePanel() {
    this.setData({ excludeOpen: !this.data.excludeOpen });
  },
  inputExclude(e) {
    this.setData({ excludeInput: e.detail.value });
  },
  toggleExcludePreset(e) {
    if (this.data.loading || this.data.busy) return;
    const term = e.currentTarget.dataset.name;
    const current = parseExclude(this.data.excludeInput);
    const next = current.includes(term)
      ? current.filter(x => x !== term)
      : [...current, term].slice(0, 10);
    saveExclude(next);
    this.setData({
      excludeTags: next,
      excludeInput: next.join(' '),
      excludeText: next.join('、'),
      presets: buildPresets(next),
      tabChosen: false,
    });
    return this.refresh();
  },
  applyExclude() {
    if (this.data.loading || this.data.busy) return;
    const tags = parseExclude(this.data.excludeInput);
    saveExclude(tags);
    this.setData({ excludeTags: tags, excludeText: tags.join('、'), presets: buildPresets(tags), tabChosen: false });
    return this.refresh();
  },
  clearExclude() {
    if (this.data.loading || this.data.busy) return;
    saveExclude([]);
    this.setData({ excludeInput: '', excludeTags: [], excludeText: '', presets: buildPresets([]), tabChosen: false });
    return this.refresh();
  },
  toggleSteps(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({ expanded: { ...this.data.expanded, [id]: !this.data.expanded[id] } });
  },
  servings(e) {
    if (this.data.loading || this.data.busy) return;
    this.setData({ servings: this.data.options[Number(e.detail.value)] });
    return this.refresh();
  },
  buy(e) {
    const id = e.currentTarget.dataset.id;
    const recipe = (this.data.buckets.all || []).find(r => r.id === id) || (this.data.visible || []).find(r => r.id === id);
    if (!recipe || !recipe.missing.length) return;
    wx.showModal({
      title: '加入采购清单',
      content: '添加缺少的食材：' + recipe.missingText,
      success: r => {
        if (!r.confirm) return;
        api.run(this, async () => {
          const s = await api.call('snapshot');
          const names = new Set(s.shopping.filter(i => !i.done).map(i => i.name));
          for (const name of recipe.missing) {
            if (!names.has(name)) {
              await api.write('shopping.add', { name });
              names.add(name);
            }
          }
          wx.showToast({ title: '已加入采购清单' });
        });
      },
    });
  },
  openCook(e) {
    if (this.data.busy || this.data.loading) return;
    const id = e.currentTarget.dataset.id;
    const recipe = (this.data.buckets.all || []).find(r => r.id === id) || (this.data.visible || []).find(r => r.id === id);
    if (!recipe || !Array.isArray(recipe.matched) || !recipe.matched.length) return;
    return api.run(this, async () => {
      const needsSnapshot = recipe.matched.some(m => !m.itemId || typeof m.version !== 'number' || !(Number(m.quantity) > 0));
      let snapById = null;
      let snapByName = null;
      if (needsSnapshot) {
        const snap = await api.call('snapshot');
        const active = (snap.items || []).filter(i => i.quantity > 0);
        snapById = new Map(active.map(i => [i.id, i]));
        snapByName = new Map(active.map(i => [i.name, i]));
      }
      const seen = new Set();
      const rows = [];
      for (const m of recipe.matched) {
        const live = snapById ? (snapById.get(m.itemId) || snapByName.get(m.name)) : null;
        const itemId = (live && live.id) || m.itemId;
        const max = Number(live ? live.quantity : m.quantity);
        const version = live ? live.version : m.version;
        const name = (live && live.name) || m.name || m.need;
        const unit = (live && live.unit) || m.unit || '个';
        if (!itemId || seen.has(itemId) || !Number.isFinite(max) || max <= 0 || typeof version !== 'number') continue;
        seen.add(itemId);
        rows.push({
          itemId,
          need: m.need || name,
          name,
          unit,
          max,
          version,
          expiring: Boolean(m.expiring),
          checked: true,
          qty: defaultCookAmount(max, unit),
        });
      }
      if (!rows.length) {
        wx.showToast({ title: '匹配主料已变动，请刷新', icon: 'none' });
        await this.refresh();
        return;
      }
      this.setData({
        cookTarget: { id: recipe.id, name: recipe.name },
        cookAddShop: true,
        ...decorateCookRows(rows),
      });
    });
  },
  closeCook() {
    if (this.data.busy) return;
    this.setData({
      cookTarget: null,
      cookRows: [],
      cookSelectedCount: 0,
      cookHasError: false,
      cookWillClearCount: 0,
    });
  },
  noop() {},
  toggleCookRow(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const next = (this.data.cookRows || []).map((row, i) => i === idx ? { ...row, checked: !row.checked } : row);
    this.setData(decorateCookRows(next));
  },
  inputCookQty(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const value = e.detail.value;
    const next = (this.data.cookRows || []).map((row, i) => i === idx ? { ...row, qty: value, checked: true } : row);
    this.setData(decorateCookRows(next));
  },
  stepCookQty(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const delta = Number(e.currentTarget.dataset.delta);
    const next = (this.data.cookRows || []).map((row, i) => {
      if (i !== idx) return row;
      const stepped = typeof stepQuantity === 'function'
        ? stepQuantity(row.qty, delta, 0.5, row.unit)
        : String(Math.max(1, (Number(row.qty) || 0) + delta));
      const clamped = Math.min(row.max, Number(stepped));
      return { ...row, qty: String(Math.round(clamped * 1e6) / 1e6), checked: true };
    });
    this.setData(decorateCookRows(next));
  },
  fillCookAll(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const next = (this.data.cookRows || []).map((row, i) => i === idx ? { ...row, qty: String(row.max), checked: true } : row);
    this.setData(decorateCookRows(next));
  },
  toggleCookShop(e) {
    const values = (e.detail && e.detail.value) || [];
    this.setData({ cookAddShop: values.includes('add') });
  },
  confirmCook() {
    const target = this.data.cookTarget;
    if (!target || this.data.busy || this.data.cookHasError || !this.data.cookSelectedCount) return;
    return api.run(this, async () => {
      const selected = (this.data.cookRows || []).filter(r => r.checked);
      let done = 0;
      let skipped = 0;
      const clearedNames = [];
      for (const row of selected) {
        const qty = Number(String(row.qty).trim());
        if (!Number.isFinite(qty) || qty <= 0 || qty > row.max + 1e-6) continue;
        try {
          await api.write('item.change', { id: row.itemId, kind: '消耗', quantity: qty, version: row.version });
          done++;
          if (Math.abs(qty - row.max) <= 1e-6 && !clearedNames.includes(row.name)) {
            clearedNames.push(row.name);
          }
        } catch (err) {
          if (err && (err.code === 'CONFLICT' || err.code === 'NOT_FOUND')) {
            skipped++;
            continue;
          }
          throw err;
        }
      }
      let shopAdded = 0;
      if (this.data.cookAddShop && clearedNames.length) {
        for (const name of clearedNames) {
          try {
            const res = await api.write('shopping.add', { name });
            if (!res || !res.duplicate) shopAdded++;
          } catch { /* ignore non-critical shopping append failure */ }
        }
      }
      this.setData({
        cookTarget: null,
        cookRows: [],
        cookSelectedCount: 0,
        cookHasError: false,
        cookWillClearCount: 0,
      });
      await this.refresh();
      const parts = [];
      if (done) parts.push('已扣减 ' + done + ' 项库存');
      if (shopAdded) parts.push(shopAdded + ' 项已加采购');
      if (skipped) parts.push(skipped + ' 项已变动跳过');
      wx.showToast({ title: (parts.join('，') || '未扣减库存').slice(0, 14), icon: done ? 'success' : 'none' });
    });
  },
});
