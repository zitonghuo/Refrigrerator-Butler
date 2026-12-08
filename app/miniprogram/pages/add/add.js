const { units, suggestedUnit, summarizeFoods, stepQuantity, addDaysIso } = require('../../utils/food-units');
const api = require('../../utils/api');

const blank = () => ({ name: '', quantity: '1', unit: '个', unitChosen: false, location: '冷藏', expiry: '', source: 'manual' });
const stripRow = row => ({
  name: (row.name || '').trim(),
  quantity: row.quantity,
  unit: (row.unit || '').trim(),
  location: row.location || '冷藏',
  expiry: row.expiry || '',
  source: row.source || 'manual',
  ...(row.mediaId ? { mediaId: row.mediaId } : {}),
});
const packRows = rows => typeof summarizeFoods === 'function'
  ? summarizeFoods(rows)
  : { foods: rows, summary: { total: rows.length, missing: 0, uncertain: 0, ready: rows.length, attention: 0, noDate: 0 } };

Page({
  data: {
    units,
    loading: false,
    busy: false,
    error: '',
    rows: [blank()],
    rowSummary: { total: 1, missing: 1, uncertain: 0, ready: 0, attention: 1, noDate: 1 },
    locations: ['冷藏', '冷冻', '常温'],
    dayPresets: [3, 7, 14, 30],
    sourceOptions: [
      { key: 'manual', label: '手动填写' },
      { key: 'label', label: '包装标注' },
      { key: 'estimate', label: '自行估算' },
    ],
    sources: ['手动填写', '包装标注', '自行估算'],
    sourceLabels: { manual: '手动填写', label: '包装标注', estimate: '自行估算' },
  },
  media() { wx.navigateTo({ url: '/pages/media/media' }); },
  syncRows(rows, extra = {}, saveDraft = true) {
    const packed = packRows(rows);
    this.setData({ rows: packed.foods, rowSummary: packed.summary, ...extra });
    if (saveDraft) this.persist(packed.foods);
  },
  onShow() {
    api.load(this, async auth => {
      this.auth = auth;
      const draft = wx.getStorageSync('add-draft-v2');
      const initial = draft && draft.uid === auth.user.id && draft.homeId === auth.user.homeId && Array.isArray(draft.rows) && draft.rows.length
        ? draft.rows
        : this.data.rows;
      this.syncRows(initial.length ? initial : [blank()], {}, false);
    });
  },
  persist(list) {
    if (!this.auth) return;
    const rows = (list || this.data.rows).map(r => ({
      name: r.name || '',
      quantity: r.quantity == null ? '' : r.quantity,
      unit: r.unit || '',
      unitChosen: Boolean(r.unitChosen),
      location: r.location || '冷藏',
      expiry: r.expiry || '',
      source: r.source || 'manual',
      ...(r.mediaId ? { mediaId: r.mediaId } : {}),
    }));
    wx.setStorageSync('add-draft-v2', { uid: this.auth.user.id, homeId: this.auth.user.homeId, rows });
  },
  chooseUnit(e) {
    const index = Number(e.currentTarget.dataset.index);
    const next = this.data.rows.map((r, i) => i === index ? { ...r, unit: units[Number(e.detail.value)], unitChosen: true } : r);
    this.syncRows(next, { error: '' });
  },
  input(e) {
    const index = Number(e.currentTarget.dataset.index);
    const field = e.currentTarget.dataset.field;
    const value = e.detail.value;
    const next = this.data.rows.map((r, i) => {
      if (i !== index) return r;
      const updated = { ...r, [field]: value };
      if (field === 'unit') updated.unitChosen = true;
      if (field === 'name' && !r.unitChosen) updated.unit = suggestedUnit(value);
      return updated;
    });
    this.syncRows(next, { error: '' });
  },
  pickLocation(e) {
    const index = Number(e.currentTarget.dataset.index);
    const location = e.currentTarget.dataset.location;
    const next = this.data.rows.map((r, i) => i === index ? { ...r, location } : r);
    this.syncRows(next);
  },
  pickSource(e) {
    const index = Number(e.currentTarget.dataset.index);
    const source = e.currentTarget.dataset.source;
    const next = this.data.rows.map((r, i) => i === index ? { ...r, source } : r);
    this.syncRows(next);
  },
  location(e) {
    const index = Number(e.currentTarget.dataset.index);
    const next = this.data.rows.map((r, i) => i === index ? { ...r, location: this.data.locations[+e.detail.value] } : r);
    this.syncRows(next);
  },
  source(e) {
    const index = Number(e.currentTarget.dataset.index);
    const next = this.data.rows.map((r, i) => i === index ? { ...r, source: ['manual', 'label', 'estimate'][+e.detail.value] } : r);
    this.syncRows(next);
  },
  clearDate(e) {
    const index = Number(e.currentTarget.dataset.index);
    const next = this.data.rows.map((r, i) => i === index ? { ...r, expiry: '' } : r);
    this.syncRows(next);
  },
  stepQty(e) {
    const index = Number(e.currentTarget.dataset.index);
    const delta = Number(e.currentTarget.dataset.delta);
    if (typeof stepQuantity !== 'function') return;
    const next = this.data.rows.map((r, i) => i === index ? { ...r, quantity: stepQuantity(r.quantity, delta, 1, r.unit) } : r);
    this.syncRows(next, { error: '' });
  },
  quickDate(e) {
    const index = Number(e.currentTarget.dataset.index);
    const days = Number(e.currentTarget.dataset.days);
    if (typeof addDaysIso !== 'function') return;
    const next = this.data.rows.map((r, i) => i === index ? { ...r, expiry: addDaysIso(days) } : r);
    this.syncRows(next);
  },
  estimateAll() {
    const next = this.data.rows.map(r => (r.expiry ? r : { ...r, source: 'estimate' }));
    this.syncRows(next);
    wx.showToast({ title: '已设为自动估算', icon: 'none' });
  },
  addRow() {
    if (this.data.rows.length >= 20) return;
    this.syncRows([...this.data.rows, blank()]);
  },
  remove(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const rows = this.data.rows.filter((_, i) => i !== idx);
    this.syncRows(rows.length ? rows : [blank()]);
  },
  clearDraft() {
    const count = (this.data.rows || []).length;
    wx.showModal({
      title: '清空录入草稿',
      content: '清空当前 ' + count + ' 项未提交的食材草稿？',
      confirmText: '确认清空',
      confirmColor: '#FF3B30',
      success: r => {
        if (!r.confirm) return;
        wx.removeStorageSync('add-draft-v2');
        this.syncRows([blank()], { error: '' }, false);
        wx.showToast({ title: '已清空草稿', icon: 'none' });
      },
    });
  },
  save() {
    return api.run(this, async () => {
      const items = this.data.rows.map((row, idx) => {
        const clean = stripRow(row);
        if (!clean.name || !(Number(clean.quantity) > 0) || !clean.unit) {
          throw Error('请补全第 ' + (idx + 1) + ' 项的名称、数量和单位（已标红）。');
        }
        return clean;
      });
      await api.write('item.add', { items });
      wx.removeStorageSync('add-draft-v2');
      this.syncRows([blank()], {}, false);
      wx.showToast({ title: '已入库' });
      wx.switchTab({ url: '/pages/home/home' });
    });
  },
});
