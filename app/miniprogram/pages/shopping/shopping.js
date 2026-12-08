const api = require('../../utils/api');
const { suggestedUnit, formatClock } = require('../../utils/food-units');
const getUnit = name => (typeof suggestedUnit === 'function' ? suggestedUnit(name) : '个');
const getClock = ts => (typeof formatClock === 'function' ? formatClock(ts) : '');

Page({
  data: { loading: false, busy: false, error: '', offlineLabel: '', name: '', items: [], todoItems: [], doneItems: [], pending: 0 },
  onShow() {
    this.hydrateFromCache();
    this.refresh();
  },
  onPullDownRefresh() { this.refresh({ force: true }); },
  applySnapshot(s, offlineAt = 0) {
    const items = s.shopping || [];
    const todoItems = items.filter(i => !i.done);
    const doneItems = items.filter(i => i.done);
    const ts = offlineAt ? getClock(offlineAt) : '';
    this.setData({
      items,
      todoItems,
      doneItems,
      pending: todoItems.length,
      offlineLabel: offlineAt ? ('离线缓存' + (ts ? ' · 更新于 ' + ts : '')) : '',
    });
  },
  hydrateFromCache() {
    if (this.data.items.length || typeof api.readCachedSnapshot !== 'function') return;
    const cached = api.readCachedSnapshot();
    if (cached && cached.data) this.applySnapshot(cached.data, 0);
  },
  async fetch(options = {}) {
    const s = typeof api.fetchSnapshot === 'function'
      ? await api.fetchSnapshot(options)
      : await api.call('snapshot');
    this.applySnapshot(s, 0);
  },
  refresh(options = {}) {
    return api.load(this, () => this.fetch(options), true, {
      force: Boolean(options && options.force),
      onOffline: () => {
        const cached = typeof api.readCachedSnapshot === 'function' ? api.readCachedSnapshot() : null;
        if (!cached || !cached.data) return false;
        this.applySnapshot(cached.data, cached.savedAt || Date.now());
        return true;
      },
    });
  },
  forceRefresh() { return this.refresh({ force: true }); },
  input(e) { this.setData({ name: e.detail.value, error: '' }); },
  add() {
    const text = (this.data.name || '').trim();
    if (!text) { this.setData({ error: '请先输入要购买的食材名称。' }); return; }
    return api.run(this, async () => {
      const res = await api.write('shopping.add', { name: text });
      this.setData({ name: '' });
      await this.fetch();
      if (res && res.duplicate) wx.showToast({ title: '已在采购清单中', icon: 'none' });
    });
  },
  toggle(e) {
    const item = this.data.items.find(i => i.id === e.currentTarget.dataset.id);
    if (!item) return;
    return api.run(this, async () => {
      try {
        await api.write('shopping.set', { id: item.id, version: item.version, done: !item.done });
        await this.fetch();
      } catch (err) {
        if (err && (err.code === 'CONFLICT' || err.code === 'NOT_FOUND')) {
          await this.fetch();
          wx.showToast({ title: '清单已被家人更新，已刷新', icon: 'none' });
          return;
        }
        throw err;
      }
    });
  },
  moveDoneToAdd() {
    const done = this.data.doneItems || [];
    if (!done.length) return;
    const auth = api.current();
    if (!auth || !auth.user) return;
    wx.showModal({
      title: '已买食材转入库',
      content: '将 ' + done.length + ' 项已购买食材带入入库表单，补充数量与日期？（原已买记录会保留，入库后可按需删除）',
      confirmText: '去入库',
      success: r => {
        if (!r.confirm) return;
        const existing = wx.getStorageSync('add-draft-v2');
        const rows = existing && existing.uid === auth.user.id && existing.homeId === auth.user.homeId && Array.isArray(existing.rows)
          ? existing.rows.filter(row => (row.name || '').trim() || row.mediaId)
          : [];
        const seen = new Set(rows.map(row => (row.name || '').trim()));
        let added = 0;
        for (const item of done) {
          if (rows.length >= 20) break;
          const cleanName = (item.name || '').trim();
          if (!cleanName || seen.has(cleanName)) continue;
          seen.add(cleanName);
          rows.push({
            name: cleanName,
            quantity: '1',
            unit: getUnit(cleanName),
            unitChosen: false,
            location: '冷藏',
            expiry: '',
            source: 'manual',
          });
          added++;
        }
        wx.setStorageSync('add-draft-v2', { uid: auth.user.id, homeId: auth.user.homeId, rows });
        wx.showToast({ title: added ? '已带入 ' + added + ' 项' : '已在入库草稿中', icon: 'none' });
        wx.navigateTo({ url: '/pages/add/add' });
      },
    });
  },
  clearDone() {
    const done = this.data.doneItems || [];
    if (!done.length || this.data.busy || this.data.loading) return;
    wx.showModal({
      title: '清空已购买记录',
      content: '一次性移除全部 ' + done.length + ' 项已购买记录？',
      confirmText: '确认清空',
      confirmColor: '#FF3B30',
      success: r => {
        if (!r.confirm) return;
        api.run(this, async () => {
          let removed = 0;
          let skipped = 0;
          let conflicts = 0;
          for (const item of done) {
            try {
              await api.write('shopping.remove', { id: item.id, version: item.version });
              removed++;
            } catch (err) {
              if (err && err.code === 'NOT_FOUND') { skipped++; continue; }
              if (err && err.code === 'CONFLICT') { conflicts++; continue; }
              await this.fetch();
              throw err;
            }
          }
          await this.fetch();
          const title = conflicts > 0
            ? '已清空 ' + removed + ' 项，' + conflicts + ' 项已被家人更改'
            : skipped > 0
              ? '已清空 ' + removed + ' 项（' + skipped + ' 项已被移除）'
              : '已清空 ' + removed + ' 项';
          wx.showToast({ title, icon: 'none' });
        });
      },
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
            try {
              await api.write('shopping.remove', { id: item.id, version: item.version });
              await this.fetch();
            } catch (err) {
              if (err && (err.code === 'CONFLICT' || err.code === 'NOT_FOUND')) {
                await this.fetch();
                wx.showToast({ title: '清单已被家人更新，已刷新', icon: 'none' });
                return;
              }
              throw err;
            }
          });
        }
      },
    });
  },
});
