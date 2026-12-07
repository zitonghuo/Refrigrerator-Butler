const api = require('../../utils/api');

const BAND_RANK = { expired: 0, urgent: 1, soon: 2, week: 3, fresh: 4, unknown: 5 };

function compareItems(a, b, mode) {
  if (mode === 'recent') {
    return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0) || String(a.name).localeCompare(String(b.name), 'zh');
  }
  if (mode === 'name') {
    return String(a.name).localeCompare(String(b.name), 'zh') || (BAND_RANK[a.band] ?? 5) - (BAND_RANK[b.band] ?? 5);
  }
  const ra = BAND_RANK[a.band] ?? 5;
  const rb = BAND_RANK[b.band] ?? 5;
  if (ra !== rb) return ra - rb;
  if (a.expiry && b.expiry && a.expiry !== b.expiry) return a.expiry.localeCompare(b.expiry);
  return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0) || String(a.name).localeCompare(String(b.name), 'zh');
}

Page({
  data: {
    loading: false,
    busy: false,
    error: '',
    home: null,
    items: [],
    visible: [],
    zones: [],
    filter: '全部',
    query: '',
    urgentOnly: false,
    expiredOnly: false,
    sortBy: 'expiry',
    urgent: 0,
    expired: 0,
    pending: 0,
  },
  media() { wx.navigateTo({ url: '/pages/media/media' }); },
  reconcile() { wx.navigateTo({ url: '/pages/reconcile/reconcile' }); },
  today() { wx.navigateTo({ url: '/pages/today/today' }); },
  recipes() { wx.navigateTo({ url: '/pages/recipes/recipes' }); },
  reports() { wx.navigateTo({ url: '/pages/reports/reports' }); },
  reminders() { wx.navigateTo({ url: '/pages/reminders/reminders' }); },
  tapShopping() { wx.switchTab({ url: '/pages/shopping/shopping' }); },
  onShow() { this.refresh(); },
  onPullDownRefresh() { this.refresh(); },
  async fetch() {
    const s = await api.call('snapshot');
    const items = (s.items || []).map(row => ({
      ...api.decorate(row),
      canStepOne: Number(row.quantity) > 1,
    }));
    this.setData({
      home: s.home,
      items,
      zones: ['全部', '冷藏', '冷冻', '常温'].map(name => ({
        name,
        count: items.filter(i => name === '全部' || i.location === name).length,
      })),
      urgent: items.filter(i => ['urgent', 'soon'].includes(i.band)).length,
      expired: items.filter(i => i.band === 'expired').length,
      pending: (s.shopping || []).filter(i => !i.done).length,
    });
    this.filterItems();
  },
  refresh() {
    return api.load(this, () => this.fetch());
  },
  filterItems() {
    const q = (this.data.query || '').trim().toLowerCase();
    const list = (this.data.items || []).filter(i => {
      if (this.data.filter !== '全部' && i.location !== this.data.filter) return false;
      if (this.data.expiredOnly && i.band !== 'expired') return false;
      if (this.data.urgentOnly && !['expired', 'urgent', 'soon'].includes(i.band)) return false;
      if (q && !String(i.name || '').toLowerCase().includes(q)) return false;
      return true;
    });
    list.sort((a, b) => compareItems(a, b, this.data.sortBy));
    this.setData({ visible: list });
  },
  search(e) { this.setData({ query: e.detail.value }); this.filterItems(); },
  clearSearch() { this.setData({ query: '' }); this.filterItems(); },
  filter(e) { this.setData({ filter: e.currentTarget.dataset.name }); this.filterItems(); },
  urgent() { this.setData({ urgentOnly: !this.data.urgentOnly, expiredOnly: false }); this.filterItems(); },
  tapUrgent() {
    this.setData({ urgentOnly: !this.data.urgentOnly, expiredOnly: false });
    this.filterItems();
    if (typeof wx.pageScrollTo === 'function') wx.pageScrollTo({ selector: '#inventory-list', duration: 220 });
  },
  tapExpired() {
    this.setData({ expiredOnly: !this.data.expiredOnly, urgentOnly: false });
    this.filterItems();
    if (typeof wx.pageScrollTo === 'function') wx.pageScrollTo({ selector: '#inventory-list', duration: 220 });
  },
  setSort(e) {
    this.setData({ sortBy: e.currentTarget.dataset.sort });
    this.filterItems();
  },
  clear() {
    this.setData({ query: '', filter: '全部', urgentOnly: false, expiredOnly: false });
    this.filterItems();
  },
  add() { wx.navigateTo({ url: '/pages/add/add' }); },
  detail(e) { wx.navigateTo({ url: '/pages/detail/detail?id=' + encodeURIComponent(e.currentTarget.dataset.id) }); },
  quickConsume(e) {
    const id = e.currentTarget.dataset.id;
    const item = (this.data.items || []).find(i => i.id === id);
    if (!item || this.data.busy || this.data.loading) return;
    const qty = Number(item.quantity);
    if (qty > 1) {
      return api.run(this, async () => {
        await api.write('item.change', { id: item.id, version: item.version, kind: '消耗', quantity: 1 });
        await this.fetch();
        wx.showToast({ title: '已消耗 1 ' + item.unit, icon: 'none' });
      });
    }
    wx.showModal({
      title: '确认已吃完',
      content: '将「' + item.name + '」剩余的 ' + item.quantity + ' ' + item.unit + ' 记为已消耗并移出在库列表？',
      confirmText: '确认吃完',
      success: r => {
        if (!r.confirm) return;
        api.run(this, async () => {
          await api.write('item.change', { id: item.id, version: item.version, kind: '消耗', quantity: item.quantity });
          await this.fetch();
          wx.showToast({ title: '已记为吃完' });
        });
      },
    });
  },
});
