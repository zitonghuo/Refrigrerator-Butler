const api = require('../../utils/api');
const { formatTime } = require('../../utils/food-units');

const BJ_OFFSET = 8 * 3600000;
const DAY_MS = 86400000;

const RESULTS = {
  sending: '上一条提醒正在处理；如果结果不确定，不会自动重发',
  sent: '上次已提交微信服务通知',
  rejected: '微信未允许发送，请重新订阅',
  failed: '上次发送失败，请重新订阅',
  unknown: '上次发送结果未确认，为避免重复未自动重发',
  cancelled: '已取消待发送提醒',
  expired: '订阅登记已过期或家庭已变更',
};

function formatDayBj(ms) {
  if (!ms || !Number.isFinite(Number(ms))) return '';
  return new Date(Number(ms) + BJ_OFFSET).toISOString().slice(0, 10);
}

function buildPreview(todo, lastMessage, nowMs = Date.now()) {
  const urgent = Array.isArray(todo && todo.urgent) ? todo.urgent : [];
  const soon = Array.isArray(todo && todo.soon) ? todo.soon : [];
  const foods = [...urgent, ...soon].sort((a, b) => String(a.expiry || '').localeCompare(String(b.expiry || '')));
  if (foods.length) {
    const today = formatDayBj(nowMs);
    const earliest = foods[0].expiry || today;
    const diff = Date.parse(earliest + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z');
    const days = Number.isFinite(diff) ? Math.max(0, Math.round(diff / DAY_MS)) : 0;
    return {
      isLive: true,
      title: '冰箱临期食材',
      expiry: earliest,
      batches: String(foods.length),
      days: String(days),
      note: '数量按临期批次计，请及时查看',
    };
  }
  if (lastMessage && lastMessage.expiry) {
    return {
      isLive: false,
      title: lastMessage.title || '冰箱临期食材',
      expiry: lastMessage.expiry,
      batches: String(lastMessage.batches || 1),
      days: String(lastMessage.days ?? 0),
      note: lastMessage.note || '数量按临期批次计，请及时查看',
    };
  }
  return {
    isLive: false,
    title: '冰箱临期食材',
    expiry: formatDayBj(nowMs + 2 * DAY_MS),
    batches: '2',
    days: '2',
    note: '数量按临期批次计，请及时查看',
  };
}

Page({
  data: {
    loading: false,
    busy: false,
    error: '',
    demoMode: false,
    ready: false,
    templateId: '',
    pending: false,
    expiresText: '',
    lastText: '',
    lastAtText: '',
    statusNote: '',
    expiringCount: 0,
    urgentCount: 0,
    soonCount: 0,
    expiringSample: [],
    preview: buildPreview(null, null),
    demoNotice: null,
  },
  onShow() {
    this.setData({ demoMode: typeof api.isDemo === 'function' && api.isDemo() });
    return this.refresh();
  },
  onPullDownRefresh() { return this.refresh(); },
  openToday() { wx.navigateTo({ url: '/pages/today/today' }); },
  noop() {},
  dismissDemoNotice() { this.setData({ demoNotice: null }); },
  refresh() {
    return api.load(this, async () => {
      const demoMode = typeof api.isDemo === 'function' && api.isDemo();
      const s = await api.call('reminder.status');
      let todo = null;
      try { todo = await api.call('todo.list'); } catch { /* tolerate partial mock or offline */ }
      const urgent = Array.isArray(todo && todo.urgent) ? todo.urgent : [];
      const soon = Array.isArray(todo && todo.soon) ? todo.soon : [];
      const combined = [...urgent, ...soon];
      const lastAtText = s.lastAt && typeof formatTime === 'function' ? formatTime(s.lastAt) : '';
      const lastLabel = RESULTS[s.lastResult] || '';
      this.setData({
        demoMode,
        ready: Boolean(s.ready),
        templateId: s.templateId || '',
        pending: Boolean(s.pending),
        expiresText: s.pending && s.expiresAt ? formatDayBj(s.expiresAt) : '',
        lastText: lastLabel,
        lastAtText,
        statusNote: s.note || '',
        expiringCount: combined.length,
        urgentCount: urgent.length,
        soonCount: soon.length,
        expiringSample: combined.slice(0, 4).map(item => ({
          id: item.id,
          name: item.name,
          band: item.band,
        })),
        preview: buildPreview(todo, s.lastMessage),
      });
    });
  },
  subscribe() {
    if (this.data.busy || this.data.loading || !this.data.ready) return;
    if (this.data.demoMode) {
      wx.showModal({
        title: '小满冰箱 申请发送一次通知',
        content: '模拟微信一次性订阅弹窗：同意后，未来 7 天内检查到临期食材时，将模拟发送一条服务通知。',
        confirmText: '允许',
        cancelText: '取消',
        success: r => {
          if (!r.confirm) {
            this.setData({ error: '你未同意订阅，不影响继续使用冰箱。' });
            return;
          }
          api.run(this, async () => {
            const s = await api.write('reminder.subscribe', { templateId: this.data.templateId, accepted: true });
            this.setData({
              pending: Boolean(s.pending),
              expiresText: s.expiresAt ? formatDayBj(s.expiresAt) : '',
              lastText: '',
              lastAtText: '',
              error: '',
            });
            wx.showToast({ title: '已登记一次提醒' });
          });
        },
      });
      return;
    }
    if (!wx.requestSubscribeMessage) {
      this.setData({ error: '当前微信版本不支持订阅消息，请升级微信。' });
      return;
    }
    // Call directly in the tap handler; do not await a server request before opening the native consent dialog.
    this.setData({ busy: true, error: '' });
    wx.requestSubscribeMessage({
      tmplIds: [this.data.templateId],
      success: async result => {
        try {
          if (result[this.data.templateId] !== 'accept') {
            this.setData({ error: '你未同意订阅，不影响继续使用冰箱。' });
            return;
          }
          const s = await api.write('reminder.subscribe', { templateId: this.data.templateId, accepted: true });
          this.setData({
            pending: Boolean(s.pending),
            expiresText: s.expiresAt ? formatDayBj(s.expiresAt) : '',
            lastText: '',
            lastAtText: '',
          });
          wx.showToast({ title: '已登记一次提醒' });
        } catch (e) {
          this.setData({ error: e.message + '；若有未确认操作，可到个人中心恢复提交。' });
        } finally {
          this.setData({ busy: false });
        }
      },
      fail: () => this.setData({ busy: false, error: '未能打开微信订阅窗口，请在手机微信中重试。' }),
    });
  },
  simulateTrigger() {
    if (!this.data.demoMode || this.data.busy || this.data.loading || typeof api.demoTriggerReminder !== 'function') return;
    const res = api.demoTriggerReminder();
    if (!res) return;
    if (!res.dispatched) {
      wx.showToast({ title: res.reason === 'NO_EXPIRING' ? '当前无临期，不打扰' : '请先订阅提醒', icon: 'none' });
      this.setData({ lastText: res.message || '' });
      return;
    }
    const msg = res.message;
    this.setData({
      pending: false,
      expiresText: '',
      lastText: RESULTS.sent,
      lastAtText: typeof formatTime === 'function' ? formatTime(msg.sentAt) : '刚刚',
      demoNotice: {
        ...msg,
        sampleText: Array.isArray(msg.sampleNames) && msg.sampleNames.length ? msg.sampleNames.join('、') : '',
      },
      preview: {
        isLive: true,
        title: msg.title,
        expiry: msg.expiry,
        batches: String(msg.batches),
        days: String(msg.days),
        note: msg.note,
      },
    });
  },
  cancel() {
    return api.run(this, async () => {
      await api.write('reminder.cancel', {});
      this.setData({ pending: false, expiresText: '', lastText: RESULTS.cancelled, lastAtText: '刚刚' });
      wx.showToast({ title: '已取消提醒', icon: 'none' });
    });
  },
});
