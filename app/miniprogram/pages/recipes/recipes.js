const api = require('../../utils/api');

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
  return String(text || '')
    .split(/[\s,，、;；]+/)
    .map(s => s.trim())
    .filter(Boolean)
    .slice(0, 10);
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
    tab: '',
    tabChosen: false,
    stats: { ready: 0, almost: 0, inspiration: 0, total: 0 },
    buckets: { ready: [], almost: [], inspiration: [], all: [] },
    visible: [],
    expanded: {},
    note: '',
  },
  onShow() { this.refresh(); },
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
  applyExclude() {
    if (this.data.loading || this.data.busy) return;
    const tags = parseExclude(this.data.excludeInput);
    this.setData({ excludeTags: tags, excludeText: tags.join('、'), tabChosen: false });
    this.refresh();
  },
  clearExclude() {
    if (this.data.loading || this.data.busy) return;
    this.setData({ excludeInput: '', excludeTags: [], excludeText: '', tabChosen: false });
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
