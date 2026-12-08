const api = require('../../utils/api');
const { eventTone, formatTime, formatClock } = require('../../utils/food-units');
const getTone = kind => (typeof eventTone === 'function' ? eventTone(kind) : '');
const getTime = ts => (typeof formatTime === 'function' ? formatTime(ts) : '');
const getClock = ts => (typeof formatClock === 'function' ? formatClock(ts) : '');

Page({
  data: {
    loading: false,
    busy: false,
    error: '',
    offlineLabel: '',
    filter: '全部',
    kinds: ['全部', '入库', '消耗', '丢弃', '盘点', '修改资料'],
    events: [],
    visible: [],
  },
  onShow() {
    this.hydrateFromCache();
    this.refresh();
  },
  onPullDownRefresh() { this.refresh({ force: true }); },
  applySnapshot(state, offlineAt = 0) {
    const events = (state.events || []).map(event => ({
      ...event,
      tone: getTone(event.kind),
      time: getTime(event.createdAt),
    }));
    const ts = offlineAt ? getClock(offlineAt) : '';
    this.setData({
      events,
      offlineLabel: offlineAt ? ('离线缓存' + (ts ? ' · 更新于 ' + ts : '')) : '',
    });
    this.applyFilter();
  },
  hydrateFromCache() {
    if (this.data.events.length || typeof api.readCachedSnapshot !== 'function') return;
    const cached = api.readCachedSnapshot();
    if (cached && cached.data) this.applySnapshot(cached.data, 0);
  },
  refresh(options = {}) {
    return api.load(this, async () => {
      const state = typeof api.fetchSnapshot === 'function'
        ? await api.fetchSnapshot(options)
        : await api.call('snapshot');
      this.applySnapshot(state, 0);
    }, true, {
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
  applyFilter() {
    const f = this.data.filter;
    const visible = f === '全部' ? this.data.events : (this.data.events || []).filter(e => e.kind === f);
    this.setData({ visible });
  },
  setFilter(e) {
    this.setData({ filter: e.currentTarget.dataset.kind });
    this.applyFilter();
  },
});
