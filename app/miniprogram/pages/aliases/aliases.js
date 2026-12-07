const api = require('../../utils/api');

Page({
  data: {
    loading: false,
    busy: false,
    error: '',
    status: '',
    items: [],
    limit: 50,
    from: '',
    to: '',
  },
  onShow() { this.refresh(); },
  onPullDownRefresh() { this.refresh(); },
  async fetch() {
    const res = await api.call('alias.list');
    this.setData({ items: res.items || [], limit: res.limit || 50 });
  },
  refresh() {
    return api.load(this, () => this.fetch());
  },
  input(e) {
    this.setData({ [e.currentTarget.dataset.field]: e.detail.value, error: '' });
  },
  add() {
    const from = (this.data.from || '').trim();
    const to = (this.data.to || '').trim();
    if (!from || !to) {
      this.setData({ error: '请填写原名称和规范名称。' });
      return;
    }
    if (from === to) {
      this.setData({ error: '原名称与规范名称不能相同。' });
      return;
    }
    return api.run(this, async () => {
      const saved = await api.write('alias.set', { from, to });
      this.setData({ from: '', to: '', status: '已保存规则：' + saved.from + ' → ' + saved.to + '（新入库、菜谱匹配与盘点对账将自动归一）。' });
      await this.fetch();
      wx.showToast({ title: '已保存' });
    });
  },
  remove(e) {
    const from = e.currentTarget.dataset.from;
    wx.showModal({
      title: '删除别名规则',
      content: '删除「' + from + '」的映射规则？不会修改历史已入库食材名称。',
      confirmText: '确认删除',
      confirmColor: '#a33542',
      success: r => {
        if (!r.confirm) return;
        api.run(this, async () => {
          await api.write('alias.remove', { from });
          this.setData({ status: '已删除「' + from + '」的别名规则。' });
          await this.fetch();
          wx.showToast({ title: '已删除' });
        });
      },
    });
  },
});
