const api = require('../../utils/api');
const { addDaysIso, eventTone } = require('../../utils/food-units');

const sourceKeys = ['manual', 'label', 'estimate'];
const SOURCE_LABELS = { manual: '手动填写', label: '包装标注', estimate: '自行估算' };
const EDITABLE_FIELDS = ['name', 'unit', 'location', 'expiry', 'source'];
const FIELD_LABELS = { name: '名称', unit: '单位', location: '存放位置', expiry: '到期日期', source: '日期来源' };
const getTone = kind => (typeof eventTone === 'function' ? eventTone(kind) : '');
const pickEditable = row => ({
  name: row && row.name ? row.name : '',
  unit: row && row.unit ? row.unit : '',
  location: row && row.location ? row.location : '冷藏',
  expiry: row && row.expiry ? row.expiry : '',
  source: row && row.source ? row.source : 'manual',
});
const formatField = (key, value) => {
  if (key === 'source') return SOURCE_LABELS[value] || value || '手动填写';
  if (key === 'expiry') return value || '不填写';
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
    sheetKind: '',
    sheetQty: '',
    sheetError: '',
    sheetNotice: '',
    sheetWillClear: false,
    sheetAddShop: false,
  },
  media() { wx.navigateTo({ url: '/pages/media/media?itemId=' + encodeURIComponent(this.id) }); },
  onLoad(q) { this.id = q.id; },
  onShow() { this.refresh(); },
  onPullDownRefresh() { this.refresh(); },
  async fetch() {
    const s = await api.call('item.get', { id: this.id });
    const item = api.decorate(s.item);
    const qty = Number(item.quantity);
    const halfQty = qty >= 2 ? Math.round((qty / 2) * 100) / 100 : 0;
    this.setData({
      item,
      halfQty,
      form: { ...s.item },
      editBase: pickEditable(s.item),
      conflictInfo: null,
      events: (s.events || []).map(e => ({
        ...e,
        tone: getTone(e.kind),
        time: new Date(e.createdAt).toLocaleString(),
      })),
    });
  },
  refresh() { return api.load(this, () => this.fetch()); },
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
      wx.showToast({ title: mode === 'all' ? '已记为用完' : '已消耗 ' + amount + ' ' + item.unit });
      if (Number(amount) >= Number(item.quantity)) wx.navigateBack();
      else await this.fetch();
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
      const s = await api.call('snapshot');
      const exists = (s.shopping || []).some(row => !row.done && row.name === item.name);
      if (exists) {
        wx.showToast({ title: '已在采购清单中', icon: 'none' });
        return;
      }
      await api.write('shopping.add', { name: item.name });
      wx.showToast({ title: '已加入采购清单' });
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
      wx.showToast({ title: msg, icon: 'none' });
      if (cleared) wx.navigateBack();
      else await this.fetch();
    });
  },
});
