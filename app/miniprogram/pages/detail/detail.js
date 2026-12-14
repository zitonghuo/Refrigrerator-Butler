const api = require('../../utils/api');
const { addDaysIso, eventTone, formatTime, openedShelfSuggestion, formatOpenedDays } = require('../../utils/food-units');

const sourceKeys = ['manual', 'label', 'estimate'];
const SOURCE_LABELS = { manual: '手动填写', label: '包装标注', estimate: '自行估算' };
const EDITABLE_FIELDS = ['name', 'unit', 'location', 'expiry', 'source', 'openedAt'];
const FIELD_LABELS = { name: '名称', unit: '单位', location: '存放位置', expiry: '到期日期', source: '日期来源', openedAt: '开封状态' };
const getTone = kind => (typeof eventTone === 'function' ? eventTone(kind) : '');
const getTime = ts => (typeof formatTime === 'function' ? formatTime(ts) : '');
const getOpenedText = d => (d && typeof formatOpenedDays === 'function' ? formatOpenedDays(d) : '');
const pickEditable = row => ({
  name: row && row.name ? row.name : '',
  unit: row && row.unit ? row.unit : '',
  location: row && row.location ? row.location : '冷藏',
  expiry: row && row.expiry ? row.expiry : '',
  source: row && row.source ? row.source : 'manual',
  openedAt: row && row.openedAt ? row.openedAt : '',
});
const formatField = (key, value) => {
  if (key === 'source') return SOURCE_LABELS[value] || value || '手动填写';
  if (key === 'expiry') return value || '不填写';
  if (key === 'openedAt') return value ? ('已开封 (' + value + ')') : '未开封';
  return value === '' || value == null ? '未填写' : String(value);
};

Page({
  data: {
    loading: false,
    busy: false,
    error: '',
    item: null,
    halfQty: 0,
    events: [],
    editing: false,
    form: {},
    editBase: null,
    conflictInfo: null,
    locations: ['冷藏', '冷冻', '常温'],
    sourceOptions: [
      { key: 'manual', label: '手动填写' },
      { key: 'label', label: '包装标注' },
      { key: 'estimate', label: '自行估算' },
    ],
    sources: ['手动填写', '包装标注', '自行估算'],
    sourceLabels: SOURCE_LABELS,
    dayPresets: [3, 7, 14, 30],
    openPresets: [2, 3, 7, 14, 30],
    openedDaysText: '',
    openSheet: null,
    sheetKind: '',
    sheetQty: '',
    sheetError: '',
    sheetNotice: '',
    sheetWillClear: false,
    sheetAddShop: false,
    undoBar: null,
  },
  media() { wx.navigateTo({ url: '/pages/media/media?itemId=' + encodeURIComponent(this.id) }); },
  onLoad(q) { this.id = q.id; },
  onShow() { this.refresh(); this.syncUndo(); },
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
    if (!rec || rec.mode !== 'restore-partial' || rec.id !== this.id) {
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
          if (err.code === 'NOT_FOUND') {
            wx.showToast({ title: '该食材已被家人移出', icon: 'none' });
            wx.navigateBack();
            return;
          }
          await this.fetch();
          wx.showToast({ title: '期间已有家人修改该食材，无法自动撤销', icon: 'none' });
          return;
        }
        throw err;
      }
    });
  },
  async fetch() {
    const s = await api.call('item.get', { id: this.id });
    const item = api.decorate(s.item);
    const qty = Number(item.quantity);
    const halfQty = qty >= 2 ? Math.round((qty / 2) * 100) / 100 : 0;
    this.setData({
      item,
      halfQty,
      openedDaysText: getOpenedText(item.openedAt),
      form: { ...s.item },
      editBase: pickEditable(s.item),
      conflictInfo: null,
      events: (s.events || []).map(e => ({
        ...e,
        tone: getTone(e.kind),
        time: getTime(e.createdAt),
      })),
    });
  },
  refresh(options = {}) { return api.load(this, () => this.fetch(), true, options); },
  edit() {
    this.setData({
      editing: !this.data.editing,
      form: { ...this.data.item },
      editBase: pickEditable(this.data.item),
      conflictInfo: null,
    });
  },
  acceptCloud() {
    if (!this.data.item || this.data.busy) return;
    this.setData({
      form: { ...this.data.item },
      editBase: pickEditable(this.data.item),
      conflictInfo: null,
    });
    wx.showToast({ title: '已采用云端最新资料', icon: 'none' });
  },
  input(e) { this.setData({ ['form.' + e.currentTarget.dataset.field]: e.detail.value }); },
  pickLocation(e) { this.setData({ 'form.location': e.currentTarget.dataset.location }); },
  pickSource(e) { this.setData({ 'form.source': e.currentTarget.dataset.source }); },
  quickDate(e) {
    const days = Number(e.currentTarget.dataset.days);
    if (typeof addDaysIso !== 'function') return;
    this.setData({ 'form.expiry': addDaysIso(days) });
  },
  location(e) { this.setData({ 'form.location': this.data.locations[+e.detail.value] }); },
  source(e) { this.setData({ 'form.source': sourceKeys[+e.detail.value] || 'manual' }); },
  clearDate() { this.setData({ 'form.expiry': '' }); },
  save() {
    return api.run(this, async () => {
      const payload = {
        ...this.data.form,
        id: this.id,
        version: this.data.item.version,
        ...(!this.data.conflictInfo && this.data.editBase ? { base: this.data.editBase } : {}),
      };
      try {
        const res = await api.write('item.update', payload);
        this.setData({ editing: false, conflictInfo: null });
        await this.fetch();
        wx.showToast({
          title: res && res.merged ? '已与家人修改自动合并' : '已保存',
          icon: res && res.merged ? 'none' : 'success',
        });
      } catch (writeErr) {
        if (writeErr && writeErr.code === 'CONFLICT') {
          let latest = writeErr.latest;
          if (!latest) {
            const snap = await api.call('item.get', { id: this.id });
            latest = snap && snap.item;
          }
          if (!latest) throw writeErr;
          const local = pickEditable(this.data.form);
          const keys = Array.isArray(writeErr.conflictFields) && writeErr.conflictFields.length
            ? writeErr.conflictFields
            : EDITABLE_FIELDS.filter(k => (latest[k] || '') !== (local[k] || ''));
          const fields = keys.map(k => ({
            key: k,
            label: FIELD_LABELS[k] || k,
            cloud: formatField(k, latest[k]),
            local: formatField(k, local[k]),
          }));
          const decorated = api.decorate(latest);
          const qty = Number(decorated.quantity);
          this.setData({
            item: decorated,
            halfQty: qty >= 2 ? Math.round((qty / 2) * 100) / 100 : 0,
            openedDaysText: getOpenedText(decorated.openedAt),
            editBase: pickEditable(latest),
            editing: true,
            conflictInfo: {
              message: writeErr.message || '食材资料已被家人修改，请选择保留方式',
              fields,
            },
          });
          return;
        }
        if (writeErr && writeErr.code === 'NOT_FOUND') {
          this.setData({ editing: false, conflictInfo: null });
          wx.showToast({ title: writeErr.message || '该食材已被家人移出', icon: 'none' });
          wx.navigateBack();
          return;
        }
        throw writeErr;
      }
    });
  },
  quickAction(e) {
    const item = this.data.item;
    if (!item) return;
    const mode = e.currentTarget.dataset.mode;
    const amount = mode === 'one' ? 1 : mode === 'half' ? this.data.halfQty : item.quantity;
    if (!(Number(amount) > 0) || Number(amount) > Number(item.quantity)) return;
    const runConsume = () => api.run(this, async () => {
      try {
        await api.write('item.change', { id: this.id, version: item.version, kind: '消耗', quantity: amount });
      } catch (writeErr) {
        if (writeErr && writeErr.code === 'CONFLICT') {
          await this.fetch();
          this.setData({ error: writeErr.message || '库存已被家人更新，已刷新最新数量' });
          wx.showToast({ title: '库存已更新，请核对后再试', icon: 'none' });
          return;
        }
        if (writeErr && writeErr.code === 'NOT_FOUND') {
          wx.showToast({ title: writeErr.message || '该食材已被家人移出', icon: 'none' });
          wx.navigateBack();
          return;
        }
        throw writeErr;
      }
      const cleared = Number(amount) >= Number(item.quantity);
      if (typeof api.setUndo === 'function') {
        api.setUndo(cleared
          ? {
              mode: 'restore-items',
              items: [{
                name: item.name,
                quantity: item.quantity,
                unit: item.unit,
                location: item.location || '冷藏',
                expiry: item.expiry || '',
                source: item.source || 'manual',
                ...(item.openedAt ? { openedAt: item.openedAt } : {}),
              }],
              label: '已用完「' + item.name + '」',
            }
          : {
              mode: 'restore-partial',
              id: this.id,
              nextVersion: item.version + 1,
              prevQuantity: item.quantity,
              label: '已消耗 ' + amount + ' ' + item.unit + '「' + item.name + '」',
            });
      }
      wx.showToast({ title: mode === 'all' ? '已记为用完' : '已消耗 ' + amount + ' ' + item.unit });
      if (cleared) wx.navigateBack();
      else { await this.fetch(); this.syncUndo(); }
    });
    if (mode === 'all') {
      wx.showModal({
        title: '确认全部用完',
        content: '将「' + item.name + '」剩余的 ' + item.quantity + ' ' + item.unit + ' 记为已消耗并移出在库列表？',
        confirmText: '确认用完',
        success: r => { if (r.confirm) runConsume(); },
      });
      return;
    }
    return runConsume();
  },
  addToShopping() {
    const item = this.data.item;
    if (!item) return;
    return api.run(this, async () => {
      const res = await api.write('shopping.add', { name: item.name });
      wx.showToast({
        title: res && res.duplicate ? '已在采购清单中' : '已加入采购清单',
        icon: res && res.duplicate ? 'none' : 'success',
      });
    });
  },
  openMarkOpened() {
    const item = this.data.item;
    if (!item || this.data.busy || this.data.loading) return;
    const sug = typeof openedShelfSuggestion === 'function'
      ? openedShelfSuggestion(item.name, item.location, item.expiry)
      : {
          todayIso: typeof addDaysIso === 'function' ? addDaysIso(0) : '',
          ruleName: '开封食材',
          days: 3,
          reason: '食材开封后新鲜期缩短，建议尽快食用。',
          targetLocation: item.location || '冷藏',
          suggestMoveToChilled: false,
          suggestedExpiry: item.expiry || (typeof addDaysIso === 'function' ? addDaysIso(3) : ''),
          shortened: true,
          keepOriginalEarlier: false,
        };
    this.setData({
      openSheet: {
        ...sug,
        origExpiry: item.expiry || '',
        origLocation: item.location || '冷藏',
        expiry: sug.suggestedExpiry,
        location: sug.targetLocation,
      },
    });
  },
  closeOpenSheet() {
    if (this.data.busy) return;
    this.setData({ openSheet: null });
  },
  pickOpenLocation(e) {
    if (!this.data.openSheet) return;
    this.setData({ 'openSheet.location': e.currentTarget.dataset.location });
  },
  changeOpenExpiry(e) {
    if (!this.data.openSheet) return;
    this.setData({ 'openSheet.expiry': e.detail.value });
  },
  quickOpenDays(e) {
    if (!this.data.openSheet || typeof addDaysIso !== 'function') return;
    const days = Number(e.currentTarget.dataset.days);
    this.setData({ 'openSheet.expiry': addDaysIso(days) });
  },
  confirmOpen() {
    const item = this.data.item;
    const sheet = this.data.openSheet;
    if (!item || !sheet || this.data.busy) return;
    return api.run(this, async () => {
      const nextExpiry = sheet.expiry || '';
      const expiryChanged = nextExpiry !== (item.expiry || '');
      const payload = {
        id: this.id,
        version: item.version,
        base: pickEditable(item),
        name: item.name,
        unit: item.unit,
        location: sheet.location || item.location || '冷藏',
        expiry: nextExpiry,
        source: expiryChanged ? 'estimate' : (item.source || 'manual'),
        openedAt: sheet.todayIso || (typeof addDaysIso === 'function' ? addDaysIso(0) : ''),
      };
      try {
        await api.write('item.update', payload);
        this.setData({ openSheet: null, editing: false, conflictInfo: null });
        await this.fetch();
        wx.showToast({ title: expiryChanged ? '已开封，赏味期已更新' : '已标记为开封', icon: 'none' });
      } catch (err) {
        if (err && err.code === 'CONFLICT') {
          this.setData({ openSheet: null });
          await this.fetch();
          wx.showToast({ title: '期间家人已修改该食材，已刷新', icon: 'none' });
          return;
        }
        if (err && err.code === 'NOT_FOUND') {
          this.setData({ openSheet: null });
          wx.showToast({ title: err.message || '该食材已被家人移出', icon: 'none' });
          wx.navigateBack();
          return;
        }
        throw err;
      }
    });
  },
  unmarkOpened() {
    const item = this.data.item;
    if (!item || !item.openedAt || this.data.busy || this.data.loading) return;
    wx.showModal({
      title: '取消已开封标记',
      content: '取消「' + item.name + '」的已开封标记？（原到期日将保留，如需改回包装日期可在「修改资料」中调整。）',
      confirmText: '确认取消',
      success: r => {
        if (!r.confirm) return;
        api.run(this, async () => {
          await api.write('item.update', {
            id: this.id,
            version: item.version,
            base: pickEditable(item),
            name: item.name,
            unit: item.unit,
            location: item.location || '冷藏',
            expiry: item.expiry || '',
            source: item.source || 'manual',
            openedAt: '',
          });
          await this.fetch();
          wx.showToast({ title: '已取消开封标记', icon: 'none' });
        });
      },
    });
  },
  change(e) {
    if (!this.data.item || this.data.busy || this.data.loading) return;
    const kind = e.currentTarget.dataset.kind;
    this.setData({ sheetKind: kind, sheetQty: '', sheetError: '', sheetNotice: '', sheetWillClear: false, sheetAddShop: false });
  },
  noop() {},
  closeSheet() {
    if (this.data.busy) return;
    this.setData({ sheetKind: '', sheetQty: '', sheetError: '', sheetNotice: '', sheetWillClear: false, sheetAddShop: false });
  },
  validateSheet(raw, kind) {
    const item = this.data.item;
    if (!item || !kind) return '';
    const trimmed = String(raw == null ? '' : raw).trim();
    if (!trimmed) return '';
    const n = Number(trimmed);
    if (kind === '盘点') {
      if (!Number.isFinite(n) || n < 0) return '请输入不小于 0 的剩余数量';
      return '';
    }
    if (!Number.isFinite(n) || n <= 0) return '请输入大于 0 的' + kind + '数量';
    if (n > Number(item.quantity)) return '不能超过当前库存 ' + item.quantity + ' ' + item.unit;
    return '';
  },
  applySheetValue(val) {
    const kind = this.data.sheetKind;
    const item = this.data.item;
    const err = this.validateSheet(val, kind);
    const trimmed = String(val == null ? '' : val).trim();
    const n = Number(trimmed);
    const willClear = Boolean(item && !err && trimmed !== '' && (kind === '盘点' ? n === 0 : n >= Number(item.quantity)));
    this.setData({ sheetQty: val, sheetError: err, sheetNotice: '', sheetWillClear: willClear, ...(willClear ? {} : { sheetAddShop: false }) });
  },
  inputSheet(e) { this.applySheetValue(e.detail.value); },
  fillSheet(e) { this.applySheetValue(String(e.currentTarget.dataset.value ?? '')); },
  toggleSheetShop(e) { this.setData({ sheetAddShop: e.detail.value.includes('add') }); },
  confirmSheet() {
    const item = this.data.item;
    const kind = this.data.sheetKind;
    if (!item || !kind || this.data.busy || this.data.loading) return;
    const trimmed = String(this.data.sheetQty == null ? '' : this.data.sheetQty).trim();
    if (!trimmed) {
      this.setData({ sheetError: kind === '盘点' ? '请输入当前剩余数量' : '请输入本次' + kind + '数量' });
      return;
    }
    const err = this.validateSheet(trimmed, kind);
    if (err) {
      this.setData({ sheetError: err });
      return;
    }
    const amount = Number(trimmed);
    const cleared = kind === '盘点' ? amount === 0 : amount >= Number(item.quantity);
    const addShop = cleared && this.data.sheetAddShop;
    return api.run(this, async () => {
      try {
        await api.write('item.change', { id: this.id, version: item.version, kind, quantity: amount });
      } catch (writeErr) {
        if (writeErr && writeErr.code === 'CONFLICT') {
          try {
            await this.fetch();
          } catch (fetchErr) {
            if (fetchErr && fetchErr.code === 'NOT_FOUND') {
              this.setData({ sheetKind: '', sheetQty: '', sheetError: '', sheetNotice: '', sheetWillClear: false, sheetAddShop: false });
              wx.showToast({ title: fetchErr.message || '该食材已被家人移出', icon: 'none' });
              wx.navigateBack();
              return;
            }
            throw fetchErr;
          }
          const fresh = this.data.item;
          const nextErr = this.validateSheet(trimmed, kind);
          const willClear = Boolean(fresh && !nextErr && (kind === '盘点' ? amount === 0 : amount >= Number(fresh.quantity)));
          this.setData({
            sheetNotice: writeErr.message || '库存已被家人更新，请核对最新数量后再试',
            sheetError: nextErr,
            sheetWillClear: willClear,
            ...(willClear ? {} : { sheetAddShop: false }),
          });
          return;
        }
        if (writeErr && writeErr.code === 'NOT_FOUND') {
          this.setData({ sheetKind: '', sheetQty: '', sheetError: '', sheetNotice: '', sheetWillClear: false, sheetAddShop: false });
          wx.showToast({ title: writeErr.message || '该食材已被家人移出', icon: 'none' });
          wx.navigateBack();
          return;
        }
        throw writeErr;
      }
      let addedShop = false;
      if (addShop) {
        const res = await api.write('shopping.add', { name: item.name });
        addedShop = !(res && res.duplicate);
      }
      this.setData({ sheetKind: '', sheetQty: '', sheetError: '', sheetNotice: '', sheetWillClear: false, sheetAddShop: false });
      const msg = addedShop
        ? '已归零并加入采购'
        : cleared
          ? '已移出在库列表'
          : kind === '盘点'
            ? '已盘点为 ' + amount + ' ' + item.unit
            : '已' + kind + ' ' + amount + ' ' + item.unit;
      if (typeof api.setUndo === 'function' && (kind === '消耗' || kind === '丢弃' || cleared)) {
        api.setUndo(cleared
          ? {
              mode: 'restore-items',
              items: [{
                name: item.name,
                quantity: item.quantity,
                unit: item.unit,
                location: item.location || '冷藏',
                expiry: item.expiry || '',
                source: item.source || 'manual',
                ...(item.openedAt ? { openedAt: item.openedAt } : {}),
              }],
              label: (kind === '丢弃' ? '已丢弃' : '已移出') + '「' + item.name + '」',
            }
          : {
              mode: 'restore-partial',
              id: this.id,
              nextVersion: item.version + 1,
              prevQuantity: item.quantity,
              label: '已' + kind + ' ' + amount + ' ' + item.unit + '「' + item.name + '」',
            });
      }
      wx.showToast({ title: msg, icon: 'none' });
      if (cleared) wx.navigateBack();
      else { await this.fetch(); this.syncUndo(); }
    });
  },
});
