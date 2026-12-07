const api = require('../../utils/api');
const { eventTone } = require('../../utils/food-units');
const getTone = kind => (typeof eventTone === 'function' ? eventTone(kind) : '');

Page({
  data: {
    loading: false,
    busy: false,
    error: '',
    filter: '全部',
    kinds: ['全部', '入库', '消耗', '丢弃', '盘点'],
    events: [],
    visible: [],
  },
  onShow() { this.refresh(); },
  onPullDownRefresh() { this.refresh(); },
  refresh() {
    return api.load(this, async () => {
      const state = await api.call('snapshot');
      const events = (state.events || []).map(event => ({
        ...event,
        tone: getTone(event.kind),
        time: new Date(event.createdAt).toLocaleString(),
      }));
      this.setData({ events });
      this.applyFilter();
    });
  },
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
