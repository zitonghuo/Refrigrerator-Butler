const api = require('../../utils/api');

const EXCLUDE_KEY = 'recipe-exclude-v1';
const EXCLUDE_PRESETS = ['香菜', '葱', '姜', '蒜', '辣椒', '花生', '海鲜'];

function decorateRecipe(r) {
  const metaParts = [];
  if (r.category) metaParts.push(r.category);
  if (r.difficulty) metaParts.push('难度 ' + r.difficulty);
  if (r.calories) metaParts.push('约 ' + r.calories + ' kcal');
  if (typeof r.coverage === 'number') metaParts.push('匹配 ' + Math.round(r.coverage * 100) + '%');
  return {
    ...r,
    metaText: metaParts.join(' · '),
    matchedText: (r.matched || []).map(m => (m.expiring ? (m.need || m.name) + '(临期)' : (m.need || m))).join('、') || '暂无',
    missingText: (r.missing || []).join('、') || '无需补充',
  };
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
    presets: buildPresets([]),
    tab: '',
    tabChosen: false,
    stats: { ready: 0, almost: 0, inspiration: 0, total: 0 },
    buckets: { ready: [], almost: [], inspiration: [], all: [] },
    visible: [],
    expanded: {},
    note: '',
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
    this.refresh();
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
    this.refresh();
  },
  applyExclude() {
    if (this.data.loading || this.data.busy) return;
    const tags = parseExclude(this.data.excludeInput);
    saveExclude(tags);
    this.setData({ excludeTags: tags, excludeText: tags.join('、'), presets: buildPresets(tags), tabChosen: false });
    this.refresh();
  },
  clearExclude() {
    if (this.data.loading || this.data.busy) return;
    saveExclude([]);
    this.setData({ excludeInput: '', excludeTags: [], excludeText: '', presets: buildPresets([]), tabChosen: false });
    this.refresh();
  },
  toggleSteps(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({ expanded: { ...this.data.expanded, [id]: !this.data.expanded[id] } });
  },
  servings(e) {
    if (this.data.loading || this.data.busy) return;
    this.setData({ servings: this.data.options[Number(e.detail.value)] });
    this.refresh();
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
});
