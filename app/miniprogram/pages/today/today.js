const api = require('../../utils/api');

function toRestoreRow(item) {
  return {
    name: item.name,
    quantity: item.quantity,
    unit: item.unit,
    location: item.location || '冷藏',
    expiry: item.expiry || '',
    source: item.source || 'manual',
    ...(item.openedAt ? { openedAt: item.openedAt } : {}),
  };
}

Page({
  data: {
    loading: false,
    busy: false,
    error: '',
    groups: [],
    shopping: [],
    empty: false,
    sheetTarget: null,
    sheetQty: '',
    sheetHalf: '',
    sheetError: '',
    sheetNotice: '',
    undoBar: null,
  },
  onShow() {
    this.syncUndo();
    this.refresh();
  },
  onHide() { this.stopUndoTimer(); },
  onUnload() { this.stopUndoTimer(); },
  onPullDownRefresh() { this.refresh({ force: true }); },
  stopUndoTimer() {
    if (this._undoTimer && typeof clearTimeout === 'function') {
      clearTimeout(this._undoTimer);
      this._undoTimer = null;
    }
  },
  syncUndo() {
    const rec = typeof api.peekUndo === 'function' ? api.peekUndo() : null;
    this.stopUndoTimer();
    if (!rec) {
      if (this.data.undoBar) this.setData({ undoBar: null });
      return;
    }
    this.setData({ undoBar: { label: rec.label || '操作已完成' } });
    const left = Math.max(200, (rec.expiresAt || 0) - Date.now());
    if (typeof setTimeout === 'function') {
      this._undoTimer = setTimeout(() => {
        if (typeof api.clearUndo === 'function') api.clearUndo();
        this.setData({ undoBar: null });
        this._undoTimer = null;
      }, left);
    }
  },
  showUndo(entry) {
    if (typeof api.setUndo !== 'function') return;
    api.setUndo(entry);
    this.syncUndo();
  },
  dismissUndo() {
    this.stopUndoTimer();
    if (typeof api.clearUndo === 'function') api.clearUndo();
    this.setData({ undoBar: null });
  },
  undoLast() {
    const rec = typeof api.peekUndo === 'function' ? api.peekUndo() : null;
    if (!rec || typeof api.performUndo !== 'function') {
      this.dismissUndo();
      return;
    }
    return api.run(this, async () => {
      try {
        await api.performUndo(rec);
        this.stopUndoTimer();
        this.setData({ undoBar: null });
        await this.fetch();
        wx.showToast({ title: '已撤销操作', icon: 'none' });
      } catch (err) {
        if (err && (err.code === 'CONFLICT' || err.code === 'NOT_FOUND')) {
          this.stopUndoTimer();
          this.setData({ undoBar: null });
          await this.fetch();
          wx.showToast({ title: '期间已有家人修改该食材，无法自动撤销', icon: 'none' });
          return;
        }
        throw err;
      }
    });
  },
  findItem(id) {
    for (const g of this.data.groups || []) {
      const hit = (g.items || []).find(row => row.id === id);
      if (hit) return hit;
    }
    return null;
  },
  async resolveVersion(item) {
    if (Number.isInteger(item.version)) return item.version;
    const latest = await api.call('item.get', { id: item.id });
    return latest.item.version;
  },
  async fetch() {
    const s = await api.call('todo.list');
    const expired = s.expired || [];
    const urgent = s.urgent || [];
    const soon = s.soon || [];
    const shopping = s.shopping || [];
    this.setData({
      groups: [
        { key: 'expired', name: '已过期 · 请检查处理', items: expired },
        { key: 'urgent', name: '今天到期 · 优先安排', items: urgent },
        { key: 'soon', name: '3 天内到期', items: soon },
      ],
      shopping,
      empty: !expired.length && !urgent.length && !soon.length && !shopping.length,
    });
  },
  refresh(options = {}) {
    return api.load(this, () => this.fetch(), true, options);
  },
  noop() {},
  openConsume(e) {
    if (this.data.busy || this.data.loading) return;
    const item = this.findItem(e.currentTarget.dataset.id);
    if (!item) return;
    const qty = Number(item.quantity);
    const half = qty > 0 ? Math.round((qty / 2) * 100) / 100 : 0;
    this.setData({
      sheetTarget: { ...item, source: item.source || 'manual' },
      sheetQty: '',
      sheetHalf: half > 0 && half < qty ? String(half) : '',
      sheetError: '',
      sheetNotice: '',
    });
  },
  closeSheet() {
    if (this.data.busy) return;
    this.setData({ sheetTarget: null, sheetQty: '', sheetHalf: '', sheetError: '', sheetNotice: '' });
  },
  validateSheet(raw) {
    const target = this.data.sheetTarget;
    if (!target) return '';
    const trimmed = String(raw == null ? '' : raw).trim();
    if (!trimmed) return '';
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n <= 0) return '请输入大于 0 的消耗数量';
    if (n > Number(target.quantity)) return '不能超过当前库存 ' + target.quantity + ' ' + target.unit;
    return '';
  },
  inputSheet(e) {
    const val = e.detail.value;
    this.setData({ sheetQty: val, sheetError: this.validateSheet(val), sheetNotice: '' });
  },
  fillSheet(e) {
    const val = String(e.currentTarget.dataset.value || '');
    this.setData({ sheetQty: val, sheetError: this.validateSheet(val), sheetNotice: '' });
  },
  confirmConsume() {
    const target = this.data.sheetTarget;
    if (!target || this.data.busy || this.data.loading) return;
    const trimmed = String(this.data.sheetQty == null ? '' : this.data.sheetQty).trim();
    if (!trimmed) {
      this.setData({ sheetError: '请输入本次消耗数量' });
      return;
    }
    const err = this.validateSheet(trimmed);
    if (err) {
      this.setData({ sheetError: err });
      return;
    }
    const amount = Number(trimmed);
    const cleared = amount >= Number(target.quantity);
    return api.run(this, async () => {
      const version = await this.resolveVersion(target);
      try {
        await api.write('item.change', { id: target.id, version, kind: '消耗', quantity: amount });
      } catch (writeErr) {
        if (writeErr && writeErr.code === 'CONFLICT') {
          await this.fetch();
          const fresh = this.findItem(target.id) || (writeErr.latest && Number(writeErr.latest.quantity) > 0 ? writeErr.latest : null);
          if (!fresh || !(Number(fresh.quantity) > 0)) {
            this.setData({ sheetTarget: null, sheetQty: '', sheetHalf: '', sheetError: '', sheetNotice: '' });
            wx.showToast({ title: '该食材已被家人处理', icon: 'none' });
            return;
          }
          const qty = Number(fresh.quantity);
          const half = qty > 0 ? Math.round((qty / 2) * 100) / 100 : 0;
          const over = amount > qty ? '不能超过当前库存 ' + fresh.quantity + ' ' + fresh.unit : '';
          this.setData({
            sheetTarget: { ...target, ...fresh, source: fresh.source || target.source || 'manual' },
            sheetHalf: half > 0 && half < qty ? String(half) : '',
            sheetNotice: writeErr.message || '库存已被家人更新，请核对后再试',
            sheetError: over,
          });
          return;
        }
        if (writeErr && writeErr.code === 'NOT_FOUND') {
          this.setData({ sheetTarget: null, sheetQty: '', sheetHalf: '', sheetError: '', sheetNotice: '' });
          await this.fetch();
          wx.showToast({ title: writeErr.message || '该食材已被家人移出', icon: 'none' });
          return;
        }
        throw writeErr;
      }
      this.setData({ sheetTarget: null, sheetQty: '', sheetHalf: '', sheetError: '', sheetNotice: '' });
      await this.fetch();
      this.showUndo(cleared
        ? {
            mode: 'restore-items',
            items: [toRestoreRow(target)],
            label: '已用完「' + target.name + '」',
          }
        : {
            mode: 'restore-partial',
            id: target.id,
            nextVersion: version + 1,
            prevQuantity: target.quantity,
            label: '已消耗 ' + amount + ' ' + target.unit + '「' + target.name + '」',
          });
      wx.showToast({ title: cleared ? '已全部消耗' : '已消耗 ' + amount + ' ' + target.unit, icon: 'none' });
    });
  },
  quickDiscard(e) {
    if (this.data.busy || this.data.loading) return;
    const item = this.findItem(e.currentTarget.dataset.id);
    if (!item) return;
    wx.showModal({
      title: '确认丢弃',
      content: '将「' + item.name + '」（' + item.quantity + ' ' + item.unit + '）记为丢弃并移出库存？',
      confirmText: '确认丢弃',
      confirmColor: '#FF3B30',
      success: r => {
        if (!r.confirm) return;
        api.run(this, async () => {
          const version = await this.resolveVersion(item);
          try {
            await api.write('item.change', { id: item.id, version, kind: '丢弃', quantity: item.quantity });
          } catch (err) {
            if (err && (err.code === 'CONFLICT' || err.code === 'NOT_FOUND')) {
              await this.fetch();
              wx.showToast({ title: err.code === 'NOT_FOUND' ? '该食材已被家人移出' : '库存已被家人更新，已刷新', icon: 'none' });
              return;
            }
            throw err;
          }
          await this.fetch();
          this.showUndo({
            mode: 'restore-items',
            items: [toRestoreRow(item)],
            label: '已丢弃「' + item.name + '」',
          });
          wx.showToast({ title: '已丢弃', icon: 'none' });
        });
      },
    });
  },
  clearExpired() {
    if (this.data.busy || this.data.loading) return;
    const expiredGroup = (this.data.groups || []).find(g => g.key === 'expired');
    const items = expiredGroup && Array.isArray(expiredGroup.items) ? expiredGroup.items : [];
    if (!items.length) return;
    wx.showModal({
      title: '一键清理已过期食材',
      content: '将全部 ' + items.length + ' 项已过期食材记为丢弃并移出库存？清理后 8 秒内可撤销。',
      confirmText: '确认清理',
      confirmColor: '#FF3B30',
      success: r => {
        if (!r.confirm) return;
        api.run(this, async () => {
          const restored = [];
          let skipped = 0;
          let conflicts = 0;
          for (const item of items) {
            try {
              const version = await this.resolveVersion(item);
              await api.write('item.change', { id: item.id, version, kind: '丢弃', quantity: item.quantity });
              restored.push(toRestoreRow(item));
            } catch (err) {
              if (err && err.code === 'NOT_FOUND') { skipped++; continue; }
              if (err && err.code === 'CONFLICT') { conflicts++; continue; }
              await this.fetch();
              if (restored.length) {
                this.showUndo({
                  mode: 'restore-items',
                  items: restored,
                  label: '已清理 ' + restored.length + ' 项过期食材',
                });
              }
              throw err;
            }
          }
          await this.fetch();
          if (restored.length) {
            this.showUndo({
              mode: 'restore-items',
              items: restored,
              label: '已清理 ' + restored.length + ' 项过期食材',
            });
          }
          const title = conflicts > 0
            ? '已清理 ' + restored.length + ' 项，' + conflicts + ' 项已被家人更改'
            : skipped > 0
              ? '已清理 ' + restored.length + ' 项（' + skipped + ' 项已移除）'
              : '已清理 ' + restored.length + ' 项过期食材';
          wx.showToast({ title, icon: 'none' });
        });
      },
    });
  },
  detail(e) { wx.navigateTo({ url: '/pages/detail/detail?id=' + encodeURIComponent(e.currentTarget.dataset.id) }); },
  shopping() { wx.switchTab({ url: '/pages/shopping/shopping' }); },
  reminders() { wx.navigateTo({ url: '/pages/reminders/reminders' }); },
  recipes() { wx.navigateTo({ url: '/pages/recipes/recipes' }); },
});
