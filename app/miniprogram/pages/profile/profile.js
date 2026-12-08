const api = require('../../utils/api');
const config = require('../../config');
const { formatTime } = require('../../utils/food-units');
const getTime = ts => (typeof formatTime === 'function' ? formatTime(ts) : '');

Page({
  data: {
    loading: false,
    busy: false,
    error: '',
    user: null,
    name: '',
    home: null,
    pending: false,
    pendingLabel: '',
    demoMode: false,
    email: config.contactEmail,
    exportData: null,
    showExport: false,
  },
  today() { wx.navigateTo({ url: '/pages/today/today' }); },
  recipes() { wx.navigateTo({ url: '/pages/recipes/recipes' }); },
  reports() { wx.navigateTo({ url: '/pages/reports/reports' }); },
  reminders() { wx.navigateTo({ url: '/pages/reminders/reminders' }); },
  reconcile() { wx.navigateTo({ url: '/pages/reconcile/reconcile' }); },
  aliases() { wx.navigateTo({ url: '/pages/aliases/aliases' }); },
  onShow() { this.refresh(); },
  onPullDownRefresh() { this.refresh({ force: true }); },
  pendingState() {
    const info = typeof api.pendingInfo === 'function' ? api.pendingInfo() : null;
    const has = typeof api.hasPending === 'function' ? api.hasPending() : Boolean(info);
    return { pending: has, pendingLabel: info && info.label ? info.label : '' };
  },
  refresh(options = {}) {
    return api.load(this, async s => {
      this.setData({
        user: s.user,
        name: s.user.name,
        home: s.home,
        demoMode: typeof api.isDemo === 'function' && api.isDemo(),
        ...this.pendingState(),
      });
    }, false, options);
  },
  resetDemo() {
    if (typeof api.resetDemo !== 'function' || this.data.busy) return;
    wx.showModal({
      title: '重置演示数据',
      content: '恢复初始示例家庭、库存、采购清单与操作记录？',
      confirmText: '确认重置',
      success: r => {
        if (!r.confirm) return;
        api.resetDemo();
        this.setData({ exportData: null, showExport: false, error: '' });
        this.refresh({ force: true });
        wx.showToast({ title: '已重置演示数据', icon: 'none' });
      },
    });
  },
  exitDemo() {
    if (typeof api.exitDemo !== 'function' || this.data.busy) return;
    wx.showModal({
      title: '退出演示模式',
      content: '清除本机演示数据并返回登录页？',
      confirmText: '退出',
      success: r => {
        if (!r.confirm) return;
        api.exitDemo();
        wx.reLaunch({ url: '/pages/login/login' });
      },
    });
  },
  input(e) { this.setData({ name: e.detail.value }); },
  save() {
    return api.run(this, async () => {
      await api.write('profile.update', { name: this.data.name.trim() });
      const s = await api.call('session');
      api.session(s);
      this.setData({ user: s.user, ...this.pendingState() });
      wx.showToast({ title: '已保存' });
    });
  },
  recover() {
    return api.run(this, async () => {
      const action = await api.resume();
      this.setData(this.pendingState());
      if (action === 'account.delete') {
        api.clearLocal();
        wx.reLaunch({ url: '/pages/login/login' });
      } else {
        await api.ensure(false, { force: true });
        wx.showToast({ title: '已核对提交' });
        if (action === 'home.leave') wx.reLaunch({ url: '/pages/onboarding/onboarding' });
      }
    });
  },
  discardPending() {
    if (typeof api.discardPending !== 'function') return;
    const label = this.data.pendingLabel || '操作';
    wx.showModal({
      title: '放弃未确认操作',
      content: '将清除本地挂起的「' + label + '」记录。若云端此前已处理成功，刷新后会以云端最新数据为准。',
      confirmText: '确认放弃',
      confirmColor: '#FF3B30',
      success: r => {
        if (!r.confirm) return;
        api.discardPending();
        this.setData({ pending: false, pendingLabel: '', error: '' });
        wx.showToast({ title: '已清除挂起记录', icon: 'none' });
      },
    });
  },
  privacy() { wx.navigateTo({ url: '/pages/privacy/privacy' }); },
  contact() { wx.setClipboardData({ data: config.contactEmail }); },
  exportHome() {
    if (!this.data.home) return;
    return api.run(this, async () => {
      const data = await api.call('account.export');
      const json = JSON.stringify(data, null, 2);
      const day = String(data.exportedAt || '').slice(0, 10) || 'export';
      this.setData({
        exportData: {
          json,
          preview: json.length > 4000 ? json.slice(0, 4000) + '\n…（预览已截断，复制或分享包含完整内容）' : json,
          filename: 'xiaoman-fridge-' + day + '.json',
          exportedAt: data.exportedAt ? getTime(data.exportedAt) : '',
          items: (data.items || []).length,
          shopping: (data.shopping || []).length,
          events: (data.events || []).length,
          aliases: (data.aliases || []).length,
          kb: Math.max(1, Math.round(json.length / 1024)),
        },
        showExport: false,
      });
      wx.showToast({ title: '已生成导出数据' });
    });
  },
  copyExport() {
    if (!this.data.exportData) return;
    wx.setClipboardData({ data: this.data.exportData.json });
  },
  shareExport() {
    const exp = this.data.exportData;
    if (!exp) return;
    if (!wx.getFileSystemManager || !wx.env || !wx.env.USER_DATA_PATH || typeof wx.shareFileMessage !== 'function') {
      this.setData({ error: '当前环境不支持直接分享文件，请点击“复制完整 JSON”保存。' });
      return;
    }
    return api.run(this, async () => {
      try {
        const filePath = wx.env.USER_DATA_PATH + '/' + exp.filename;
        await new Promise((success, fail) => wx.getFileSystemManager().writeFile({ filePath, data: exp.json, encoding: 'utf8', success, fail }));
        await new Promise((success, fail) => wx.shareFileMessage({ filePath, fileName: exp.filename, success, fail }));
      } catch (e) {
        if (/cancel/.test((e && e.errMsg) || '')) return;
        throw Error((e && e.message) || '文件分享未完成，可点击“复制完整 JSON”保存。');
      }
    });
  },
  toggleExport() { this.setData({ showExport: !this.data.showExport }); },
  closeExport() { this.setData({ exportData: null, showExport: false }); },
  home() { wx.reLaunch({ url: '/pages/onboarding/onboarding' }); },
  logout() {
    if (api.hasPending()) {
      this.setData({ error: '请先恢复或放弃未确认的提交，避免丢失操作状态。' });
      return;
    }
    wx.showModal({
      title: '退出登录',
      content: '退出会清除本机草稿与离线缓存；云端家庭数据保留，下次可用同一微信登录。',
      success: r => {
        if (r.confirm) {
          api.clearLocal();
          wx.reLaunch({ url: '/pages/login/login' });
        }
      },
    });
  },
  remove() {
    wx.showModal({
      title: '注销账号',
      content: '删除账号与本机草稿；共享操作记录将匿名化。若你是最后一位家庭成员，家庭数据也会删除。不可撤销。',
      confirmText: '确认注销',
      confirmColor: '#a33542',
      success: r => {
        if (r.confirm) {
          api.run(this, async () => {
            await api.write('account.delete', {});
            api.clearLocal();
            wx.reLaunch({ url: '/pages/login/login' });
          });
        }
      },
    });
  },
});
