const api = require('../../utils/api');
const { formatClock } = require('../../utils/food-units');
const kitchenMood = require('../../utils/kitchen-mood');
const getClock = ts => (typeof formatClock === 'function' ? formatClock(ts) : '');
const getLocClass = loc => (typeof kitchenMood.locClass === 'function' ? kitchenMood.locClass(loc) : 'chilled');
const getExpiryProgress = (row, nowMs) => (typeof kitchenMood.expiryProgress === 'function' ? kitchenMood.expiryProgress(row, nowMs) : null);

const BAND_RANK = { expired: 0, urgent: 1, soon: 2, week: 3, fresh: 4, unknown: 5 };
const SORT_KEYS = ['expiry', 'recent', 'name'];
const SORT_LABELS = ['到期优先', '最近入库', '按名称'];
const SORT_LABEL_MAP = { expiry: '到期优先', recent: '最近入库', name: '按名称' };

function expiryMeta(row) {
  if (!row.expiry) return { text: '日期待补', tone: 'warn' };
  const suffix = row.source === 'estimate' ? ' · 估算' : '';
  const short = String(row.expiry).length === 10 ? String(row.expiry).slice(5) : row.expiry;
  if (row.band === 'expired') return { text: '已过期 (' + short + ')', tone: 'danger' };
  if (row.band === 'urgent') return { text: '今天到期' + suffix, tone: 'warn' };
  if (row.band === 'soon') return { text: short + ' 到期' + suffix, tone: 'warn' };
  return { text: short + ' 到期' + suffix, tone: '' };
}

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
  const oa = a.openedAt ? 0 : 1;
  const ob = b.openedAt ? 0 : 1;
  if (oa !== ob) return oa - ob;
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
    sortIndex: 0,
    sortLabels: SORT_LABELS,
    sortLabel: '到期优先',
    urgent: 0,
    expired: 0,
    pending: 0,
    kitchen: {
      period: '你好',
      mealLabel: '今日',
      tip: '把刚买的食材记进来，随时掌握新鲜度。',
      total: 0,
      score: null,
      label: '小满厨房',
      tone: 'neutral',
      chilled: 0,
      frozen: 0,
      pantry: 0,
      chilledPct: 0,
      frozenPct: 0,
      pantryPct: 0,
    },
    mealHint: null,
    kitchenFeed: null,
    offlineLabel: '',
    demoMode: false,
    pendingOp: null,
    undoBar: null,
    consumeTarget: null,
    consumeQty: '',
    consumeHalf: '',
    consumeError: '',
    consumeNotice: '',
    consumeWillClear: false,
    consumeAddShop: false,
    addSheetOpen: false,
    toolsSheetOpen: false,
  },
  media() { wx.navigateTo({ url: '/pages/media/media' }); },
  reconcile() { wx.navigateTo({ url: '/pages/reconcile/reconcile' }); },
  today() { wx.navigateTo({ url: '/pages/today/today' }); },
  recipes() { wx.navigateTo({ url: '/pages/recipes/recipes' }); },
  reports() { wx.navigateTo({ url: '/pages/reports/reports' }); },
  reminders() { wx.navigateTo({ url: '/pages/reminders/reminders' }); },
  history() { wx.navigateTo({ url: '/pages/history/history' }); },
  tapShopping() { wx.switchTab({ url: '/pages/shopping/shopping' }); },
  openAddSheet() {
    if (this.data.busy) return;
    this.setData({ addSheetOpen: true, toolsSheetOpen: false });
  },
  closeAddSheet() { this.setData({ addSheetOpen: false }); },
  openToolsSheet() {
    if (this.data.busy) return;
    this.setData({ toolsSheetOpen: true, addSheetOpen: false });
  },
  closeToolsSheet() { this.setData({ toolsSheetOpen: false }); },
  pickAddMode(e) {
    const mode = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.mode : '';
    this.setData({ addSheetOpen: false });
    if (mode === 'media') wx.navigateTo({ url: '/pages/media/media' });
    else if (mode === 'voice') wx.navigateTo({ url: '/pages/add/add?voice=1' });
    else if (mode === 'barcode') wx.navigateTo({ url: '/pages/add/add?scan=1' });
    else wx.navigateTo({ url: '/pages/add/add' });
  },
  pickTool(e) {
    const tool = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.tool : '';
    this.setData({ toolsSheetOpen: false });
    if (tool === 'reconcile') wx.navigateTo({ url: '/pages/reconcile/reconcile' });
    else if (tool === 'reports') wx.navigateTo({ url: '/pages/reports/reports' });
    else if (tool === 'reminders') wx.navigateTo({ url: '/pages/reminders/reminders' });
    else if (tool === 'history') wx.navigateTo({ url: '/pages/history/history' });
  },
  onShow() {
    this.setData({ demoMode: typeof api.isDemo === 'function' && api.isDemo() });
    this.syncPending();
    this.syncUndo();
    this.hydrateFromCache();
    this.refresh();
  },
  resetDemo() {
    if (typeof api.resetDemo !== 'function' || this.data.busy) return;
    wx.showModal({
      title: '重置演示数据',
      content: '将示范厨房的库存、采购清单、记录和别名恢复为初始样本？',
      confirmText: '确认重置',
      success: r => {
        if (!r.confirm) return;
        api.resetDemo();
        this.dismissUndo();
        this.setData({ pendingOp: null, offlineLabel: '', error: '' });
        this.refresh({ force: true });
        wx.showToast({ title: '已重置演示数据', icon: 'none' });
      },
    });
  },
  exitDemo() {
    if (typeof api.exitDemo !== 'function' || this.data.busy) return;
    wx.showModal({
      title: '退出演示模式',
      content: '退出后将清除本机演示数据并返回登录页。',
      confirmText: '退出',
      success: r => {
        if (!r.confirm) return;
        api.exitDemo();
        wx.reLaunch({ url: '/pages/login/login' });
      },
    });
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
  syncPending() {
    const info = typeof api.pendingInfo === 'function' ? api.pendingInfo() : null;
    if (!info) {
      if (this.data.pendingOp) this.setData({ pendingOp: null });
      return;
    }
    const timeText = info.createdAt ? getClock(info.createdAt) : '';
    this.setData({ pendingOp: { ...info, timeText } });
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
        await this.fetch({ force: true });
        wx.showToast({ title: '已撤销操作', icon: 'none' });
      } catch (err) {
        this.syncPending();
        if (err && (err.code === 'CONFLICT' || err.code === 'NOT_FOUND')) {
          this.stopUndoTimer();
          this.setData({ undoBar: null });
          await this.fetch({ force: true });
          wx.showToast({ title: '期间已有家人修改该食材，无法自动撤销', icon: 'none' });
          return;
        }
        throw err;
      }
    });
  },
  resumePending() {
    if (typeof api.resume !== 'function') return;
    return api.run(this, async () => {
      try {
        const action = await api.resume();
        this.syncPending();
        if (action === 'account.delete') {
          api.clearLocal();
          wx.reLaunch({ url: '/pages/login/login' });
          return;
        }
        if (action === 'home.leave') {
          wx.reLaunch({ url: '/pages/onboarding/onboarding' });
          return;
        }
        await this.fetch({ force: true });
        wx.showToast({ title: '已核对并同步', icon: 'none' });
      } catch (err) {
        this.syncPending();
        throw err;
      }
    });
  },
  discardPending() {
    if (typeof api.discardPending !== 'function') return;
    const op = this.data.pendingOp;
    wx.showModal({
      title: '放弃未确认操作',
      content: '将清除本地挂起的「' + (op ? op.label : '操作') + '」记录。如果云端此前已收到并生效，刷新后会直接显示最新数据。',
      confirmText: '确认放弃',
      confirmColor: '#FF3B30',
      success: r => {
        if (!r.confirm) return;
        api.discardPending();
        this.setData({ pendingOp: null, error: '' });
        wx.showToast({ title: '已清除挂起记录', icon: 'none' });
        this.refresh({ force: true });
      },
    });
  },
  applySnapshot(s, offlineAt = 0) {
    const nowMs = Date.now();
    const items = (s.items || []).map(row => {
      const dec = api.decorate(row);
      const ep = getExpiryProgress(dec, nowMs) || { ...expiryMeta(dec), pct: 0, barTone: 'unknown', showBar: false };
      return {
        ...dec,
        expiryText: ep.text,
        expiryTone: ep.tone,
        freshBarPct: ep.pct,
        freshBarTone: ep.barTone,
        freshBarShow: ep.showBar,
        locClass: getLocClass(dec.location),
      };
    });
    const urgentCount = items.filter(i => ['urgent', 'soon'].includes(i.band)).length;
    const expiredCount = items.filter(i => i.band === 'expired').length;
    const openedCount = items.filter(i => Boolean(i.openedAt)).length;
    const greeting = typeof kitchenMood.getKitchenGreeting === 'function'
      ? kitchenMood.getKitchenGreeting(nowMs, { total: items.length, urgent: urgentCount, expired: expiredCount, opened: openedCount })
      : { period: '你好', mealLabel: '今日', tip: '' };
    const freshness = typeof kitchenMood.computeFreshness === 'function'
      ? kitchenMood.computeFreshness(items)
      : { total: items.length, score: null, label: '小满厨房', tone: 'neutral', chilled: 0, frozen: 0, pantry: 0, chilledPct: 0, frozenPct: 0, pantryPct: 0 };
    const mealHint = typeof kitchenMood.pickMealHint === 'function'
      ? kitchenMood.pickMealHint(items, nowMs)
      : null;
    const kitchenFeed = typeof kitchenMood.formatKitchenFeed === 'function'
      ? kitchenMood.formatKitchenFeed(s.events || [], nowMs)
      : null;
    const ts = offlineAt ? getClock(offlineAt) : '';
    this.setData({
      home: s.home,
      items,
      kitchen: { ...greeting, ...freshness },
      mealHint,
      kitchenFeed,
      offlineLabel: offlineAt ? ('离线缓存' + (ts ? ' · 更新于 ' + ts : '')) : '',
      zones: ['全部', '冷藏', '冷冻', '常温'].map(name => ({
        name,
        count: items.filter(i => name === '全部' || i.location === name).length,
      })),
      urgent: urgentCount,
      expired: expiredCount,
      pending: (s.shopping || []).filter(i => !i.done).length,
    });
    this.filterItems();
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
    this.syncPending();
  },
  refresh(options = {}) {
    return api.load(this, () => this.fetch(options), true, {
      force: Boolean(options && options.force),
      onOffline: () => {
        const cached = typeof api.readCachedSnapshot === 'function' ? api.readCachedSnapshot() : null;
        if (!cached || !cached.data) return false;
        this.applySnapshot(cached.data, cached.savedAt || Date.now());
        this.syncPending();
        return true;
      },
    });
  },
  forceRefresh() {
    return this.refresh({ force: true });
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
  pickZone(e) {
    const name = e.currentTarget.dataset.name;
    this.setData({ filter: this.data.filter === name ? '全部' : name });
    this.filterItems();
    if (typeof wx.pageScrollTo === 'function') wx.pageScrollTo({ selector: '#inventory-list', duration: 220 });
  },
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
    const sortBy = e.currentTarget.dataset.sort;
    const idx = Math.max(0, SORT_KEYS.indexOf(sortBy));
    this.setData({ sortBy, sortIndex: idx, sortLabel: SORT_LABEL_MAP[sortBy] || '到期优先' });
    this.filterItems();
  },
  pickSort(e) {
    const idx = Number(e.detail.value) || 0;
    const sortBy = SORT_KEYS[idx] || 'expiry';
    this.setData({ sortBy, sortIndex: idx, sortLabel: SORT_LABEL_MAP[sortBy] || '到期优先' });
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
    const half = qty > 0 ? Math.round((qty / 2) * 100) / 100 : 0;
    this.setData({
      consumeTarget: {
        id: item.id,
        name: item.name,
        quantity: item.quantity,
        unit: item.unit,
        location: item.location || '冷藏',
        expiry: item.expiry || '',
        source: item.source || 'manual',
        openedAt: item.openedAt || '',
        version: item.version,
      },
      consumeQty: '',
      consumeHalf: half > 0 && half < qty ? String(half) : '',
      consumeError: '',
      consumeNotice: '',
      consumeWillClear: false,
      consumeAddShop: false,
    });
  },
  noop() {},
  closeConsume() {
    if (this.data.busy) return;
    this.setData({ consumeTarget: null, consumeQty: '', consumeHalf: '', consumeError: '', consumeNotice: '', consumeWillClear: false, consumeAddShop: false });
  },
  applyConsumeValue(val) {
    const err = this.validateConsume(val);
    const target = this.data.consumeTarget;
    const n = Number(String(val == null ? '' : val).trim());
    const willClear = Boolean(target && !err && String(val == null ? '' : val).trim() !== '' && n >= Number(target.quantity));
    this.setData({ consumeQty: val, consumeError: err, consumeNotice: '', consumeWillClear: willClear, ...(willClear ? {} : { consumeAddShop: false }) });
  },
  inputConsume(e) {
    this.applyConsumeValue(e.detail.value);
  },
  fillConsume(e) {
    this.applyConsumeValue(String(e.currentTarget.dataset.value || ''));
  },
  toggleConsumeShop(e) {
    this.setData({ consumeAddShop: e.detail.value.includes('add') });
  },
  validateConsume(raw) {
    const target = this.data.consumeTarget;
    if (!target) return '';
    const trimmed = String(raw == null ? '' : raw).trim();
    if (!trimmed) return '';
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n <= 0) return '请输入大于 0 的消耗数量';
    if (n > Number(target.quantity)) return '不能超过当前库存 ' + target.quantity + ' ' + target.unit;
    return '';
  },
  confirmConsume() {
    const target = this.data.consumeTarget;
    if (!target || this.data.busy || this.data.loading) return;
    const trimmed = String(this.data.consumeQty == null ? '' : this.data.consumeQty).trim();
    if (!trimmed) {
      this.setData({ consumeError: '请输入本次消耗数量' });
      return;
    }
    const err = this.validateConsume(trimmed);
    if (err) {
      this.setData({ consumeError: err });
      return;
    }
    const amount = Number(trimmed);
    const cleared = amount >= Number(target.quantity);
    const addShop = cleared && this.data.consumeAddShop;
    return api.run(this, async () => {
      try {
        await api.write('item.change', { id: target.id, version: target.version, kind: '消耗', quantity: amount });
      } catch (writeErr) {
        if (writeErr && writeErr.code === 'CONFLICT') {
          await this.fetch();
          const fresh = (this.data.items || []).find(i => i.id === target.id) || (writeErr.latest && Number(writeErr.latest.quantity) > 0 ? writeErr.latest : null);
          if (!fresh || !(Number(fresh.quantity) > 0)) {
            this.setData({ consumeTarget: null, consumeQty: '', consumeHalf: '', consumeError: '', consumeNotice: '', consumeWillClear: false, consumeAddShop: false });
            wx.showToast({ title: '该食材已被家人用完', icon: 'none' });
            return;
          }
          const qty = Number(fresh.quantity);
          const half = qty > 0 ? Math.round((qty / 2) * 100) / 100 : 0;
          const nextTarget = {
            id: fresh.id,
            name: fresh.name,
            quantity: fresh.quantity,
            unit: fresh.unit,
            location: fresh.location || target.location || '冷藏',
            expiry: fresh.expiry || '',
            source: fresh.source || target.source || 'manual',
            version: fresh.version,
          };
          const over = amount > qty ? '不能超过当前库存 ' + fresh.quantity + ' ' + fresh.unit : '';
          const willClear = !over && amount >= qty;
          this.setData({
            consumeTarget: nextTarget,
            consumeHalf: half > 0 && half < qty ? String(half) : '',
            consumeNotice: writeErr.message || '库存已被家人更新，请核对最新数量后再试',
            consumeError: over,
            consumeWillClear: willClear,
            ...(willClear ? {} : { consumeAddShop: false }),
          });
          return;
        }
        if (writeErr && writeErr.code === 'NOT_FOUND') {
          this.setData({ consumeTarget: null, consumeQty: '', consumeHalf: '', consumeError: '', consumeNotice: '', consumeWillClear: false, consumeAddShop: false });
          await this.fetch();
          wx.showToast({ title: writeErr.message || '该食材已被家人移出', icon: 'none' });
          return;
        }
        this.syncPending();
        throw writeErr;
      }
      let addedShop = false;
      if (addShop) {
        const res = await api.write('shopping.add', { name: target.name });
        addedShop = !(res && res.duplicate);
      }
      this.setData({ consumeTarget: null, consumeQty: '', consumeHalf: '', consumeError: '', consumeNotice: '', consumeWillClear: false, consumeAddShop: false });
      await this.fetch();
      this.showUndo(cleared
        ? {
            mode: 'restore-items',
            items: [{
              name: target.name,
              quantity: target.quantity,
              unit: target.unit,
              location: target.location || '冷藏',
              expiry: target.expiry || '',
              source: target.source || 'manual',
              ...(target.openedAt ? { openedAt: target.openedAt } : {}),
            }],
            label: addedShop ? '已用完「' + target.name + '」并加采购' : '已全部消耗「' + target.name + '」',
          }
        : {
            mode: 'restore-partial',
            id: target.id,
            nextVersion: target.version + 1,
            prevQuantity: target.quantity,
            label: '已消耗 ' + amount + ' ' + target.unit + '「' + target.name + '」',
          });
      wx.showToast({
        title: addedShop ? '已消耗完并加入采购' : cleared ? '已全部消耗' : '已消耗 ' + amount + ' ' + target.unit,
        icon: 'none',
      });
    });
  },
});
