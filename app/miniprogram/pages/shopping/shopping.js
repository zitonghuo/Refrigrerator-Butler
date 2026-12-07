const api = require('../../utils/api');

Page({
  data: { loading: false, busy: false, error: '', name: '', items: [], todoItems: [], doneItems: [], pending: 0 },
  onShow() { this.refresh(); },
  onPullDownRefresh() { this.refresh(); },
  async fetch() {
    const s = await api.call('snapshot');
    const items = s.shopping || [];
    const todoItems = items.filter(i => !i.done);
    const doneItems = items.filter(i => i.done);
    this.setData({ items, todoItems, doneItems, pending: todoItems.length });
  },
  refresh() { return api.load(this, () => this.fetch()); },
  input(e) { this.setData({ name: e.detail.value, error: '' }); },
  add() {
    const text = (this.data.name || '').trim();
    if (!text) { this.setData({ error: '请先输入要购买的食材名称。' }); return; }
    return api.run(this, async () => {
      await api.write('shopping.add', { name: text });
      this.setData({ name: '' });
      await this.fetch();
    });
  },
  toggle(e) {
    const item = this.data.items.find(i => i.id === e.currentTarget.dataset.id);
    if (!item) return;
    return api.run(this, async () => {
      await api.write('shopping.set', { id: item.id, version: item.version, done: !item.done });
      await this.fetch();
    });
  },
  remove(e) {
    const item = this.data.items.find(i => i.id === e.currentTarget.dataset.id);
    if (!item) return;
    wx.showModal({
      title: '删除采购项',
      content: '删除“' + item.name + '”？',
      success: r => {
        if (r.confirm) {
          api.run(this, async () => {
            await api.write('shopping.remove', { id: item.id, version: item.version });
            await this.fetch();
          });
        }
      },
    });
  },
});
