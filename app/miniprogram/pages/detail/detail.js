const api = require('../../utils/api');
const { addDaysIso, eventTone } = require('../../utils/food-units');

const sourceKeys = ['manual', 'label', 'estimate'];
const getTone = kind => (typeof eventTone === 'function' ? eventTone(kind) : '');

Page({
  data: {
    loading: false,
    busy: false,
    error: '',
    item: null,
    halfQty: 0,
    events: [],
    editing: false,
    form: {},
    locations: ['冷藏', '冷冻', '常温'],
    sourceOptions: [
      { key: 'manual', label: '手动填写' },
      { key: 'label', label: '包装标注' },
      { key: 'estimate', label: '自行估算' },
    ],
    sources: ['手动填写', '包装标注', '自行估算'],
    sourceLabels: { manual: '手动填写', label: '包装标注', estimate: '自行估算' },
    dayPresets: [3, 7, 14, 30],
  },
  media() { wx.navigateTo({ url: '/pages/media/media?itemId=' + encodeURIComponent(this.id) }); },
  onLoad(q) { this.id = q.id; },
  onShow() { this.refresh(); },
  onPullDownRefresh() { this.refresh(); },
  async fetch() {
    const s = await api.call('item.get', { id: this.id });
    const item = api.decorate(s.item);
    const qty = Number(item.quantity);
    const halfQty = qty >= 2 ? Math.round((qty / 2) * 100) / 100 : 0;
    this.setData({
      item,
      halfQty,
      form: { ...s.item },
      events: (s.events || []).map(e => ({
        ...e,
        tone: getTone(e.kind),
        time: new Date(e.createdAt).toLocaleString(),
      })),
    });
  },
  refresh() { return api.load(this, () => this.fetch()); },
  edit() { this.setData({ editing: !this.data.editing, form: { ...this.data.item } }); },
  input(e) { this.setData({ ['form.' + e.currentTarget.dataset.field]: e.detail.value }); },
  pickLocation(e) { this.setData({ 'form.location': e.currentTarget.dataset.location }); },
  pickSource(e) { this.setData({ 'form.source': e.currentTarget.dataset.source }); },
  quickDate(e) {
    const days = Number(e.currentTarget.dataset.days);
    if (typeof addDaysIso !== 'function') return;
    this.setData({ 'form.expiry': addDaysIso(days) });
  },
  location(e) { this.setData({ 'form.location': this.data.locations[+e.detail.value] }); },
  source(e) { this.setData({ 'form.source': sourceKeys[+e.detail.value] || 'manual' }); },
  clearDate() { this.setData({ 'form.expiry': '' }); },
  save() {
    return api.run(this, async () => {
      await api.write('item.update', { ...this.data.form, id: this.id, version: this.data.item.version });
      this.setData({ editing: false });
      await this.fetch();
      wx.showToast({ title: '已保存' });
    });
  },
  quickAction(e) {
    const item = this.data.item;
    if (!item) return;
    const mode = e.currentTarget.dataset.mode;
    const amount = mode === 'one' ? 1 : mode === 'half' ? this.data.halfQty : item.quantity;
    if (!(Number(amount) > 0) || Number(amount) > Number(item.quantity)) return;
    const runConsume = () => api.run(this, async () => {
      await api.write('item.change', { id: this.id, version: item.version, kind: '消耗', quantity: amount });
      wx.showToast({ title: mode === 'all' ? '已记为用完' : '已消耗 ' + amount + ' ' + item.unit });
      if (Number(amount) >= Number(item.quantity)) wx.navigateBack();
      else await this.fetch();
    });
    if (mode === 'all') {
      wx.showModal({
        title: '确认全部用完',
        content: '将「' + item.name + '」剩余的 ' + item.quantity + ' ' + item.unit + ' 记为已消耗并移出在库列表？',
        confirmText: '确认用完',
        success: r => { if (r.confirm) runConsume(); },
      });
      return;
    }
    return runConsume();
  },
  addToShopping() {
    const item = this.data.item;
    if (!item) return;
    return api.run(this, async () => {
      const s = await api.call('snapshot');
      const exists = (s.shopping || []).some(row => !row.done && row.name === item.name);
      if (exists) {
        wx.showToast({ title: '已在采购清单中', icon: 'none' });
        return;
      }
      await api.write('shopping.add', { name: item.name });
      wx.showToast({ title: '已加入采购清单' });
    });
  },
  change(e) {
    const kind = e.currentTarget.dataset.kind;
    wx.showModal({
      title: kind === '盘点' ? '当前剩余数量' : '本次' + kind + '数量',
      editable: true,
      placeholderText: '当前 ' + this.data.item.quantity + ' ' + this.data.item.unit,
      success: r => {
        if (!r.confirm) return;
        api.run(this, async () => {
          await api.write('item.change', { id: this.id, version: this.data.item.version, kind, quantity: r.content });
          wx.showToast({ title: '已记录' });
          wx.navigateBack();
        });
      },
    });
  },
});
