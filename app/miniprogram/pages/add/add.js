const { units, suggestedUnit, summarizeFoods, stepQuantity, addDaysIso } = require('../../utils/food-units');
const api = require('../../utils/api');
const barcodes = require('../../utils/barcodes');
const quickParse = require('../../utils/quick-parse');

const VOICE_SAMPLES = Array.isArray(quickParse.DEMO_VOICE_SAMPLES) ? quickParse.DEMO_VOICE_SAMPLES : [];
const blank = () => ({ name: '', quantity: '1', unit: '个', unitChosen: false, location: '冷藏', expiry: '', source: 'manual' });
const stripRow = row => ({
  name: (row.name || '').trim(),
  quantity: row.quantity,
  unit: (row.unit || '').trim(),
  location: row.location || '冷藏',
  expiry: row.expiry || '',
  source: row.source || 'manual',
  ...(row.openedAt ? { openedAt: row.openedAt } : {}),
  ...(row.preserveName ? { preserveName: true } : {}),
  ...(row.mediaId ? { mediaId: row.mediaId } : {}),
});
const packRows = rows => typeof summarizeFoods === 'function'
  ? summarizeFoods(rows)
  : { foods: rows, summary: { total: rows.length, missing: 0, uncertain: 0, ready: rows.length, attention: 0, noDate: 0 } };

Page({
  data: {
    units,
    loading: false,
    busy: false,
    error: '',
    rows: [blank()],
    rowSummary: { total: 1, missing: 1, uncertain: 0, ready: 0, attention: 1, noDate: 1 },
    locations: ['冷藏', '冷冻', '常温'],
    dayPresets: [3, 7, 14, 30],
    sourceOptions: [
      { key: 'manual', label: '手动填写' },
      { key: 'label', label: '包装标注' },
      { key: 'estimate', label: '自行估算' },
    ],
    sources: ['手动填写', '包装标注', '自行估算'],
    sourceLabels: { manual: '手动填写', label: '包装标注', estimate: '自行估算' },
    voiceOpen: false,
    voiceFocus: false,
    voiceText: '',
    voicePreview: [],
    voiceSkipped: [],
    voiceSamples: VOICE_SAMPLES,
  },
  onLoad(query) {
    if (query && (query.voice === '1' || query.voice === 'true')) {
      this.setData({ voiceOpen: true, voiceFocus: true });
    }
    if (query && (query.scan === '1' || query.scan === 'true')) {
      this._pendingScan = true;
    }
  },
  media() { wx.navigateTo({ url: '/pages/media/media' }); },
  switchAddMode(e) {
    const mode = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.mode : 'manual';
    const open = mode === 'voice';
    this.setData({ voiceOpen: open, voiceFocus: open, error: '' });
  },
  toggleVoicePanel() {
    const nextOpen = !this.data.voiceOpen;
    this.setData({ voiceOpen: nextOpen, voiceFocus: nextOpen });
  },
  previewVoice(text) {
    const value = String(text || '');
    if (!value.trim() || typeof quickParse.parseSpokenGroceries !== 'function') {
      this.setData({ voiceText: value, voicePreview: [], voiceSkipped: [] });
      return { items: [], skipped: [] };
    }
    const parsed = quickParse.parseSpokenGroceries(value);
    this.setData({
      voiceText: value,
      voicePreview: parsed.items || [],
      voiceSkipped: parsed.skipped || [],
      error: '',
    });
    return parsed;
  },
  onVoiceInput(e) {
    this.previewVoice(e && e.detail ? e.detail.value : '');
  },
  useVoiceSample(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const sample = (this.data.voiceSamples || [])[idx];
    if (!sample || !sample.text) return;
    this.setData({ voiceOpen: true, voiceFocus: false });
    this.previewVoice(sample.text);
  },
  clearVoiceText() {
    this.setData({ voiceText: '', voicePreview: [], voiceSkipped: [], error: '' });
  },
  applyVoiceText() {
    if (this.data.busy || this.data.loading) return;
    if (typeof quickParse.parseSpokenGroceries !== 'function') return;
    const text = (this.data.voiceText || '').trim();
    if (!text) {
      this.setData({ error: '请先说出或输入食材内容，例如“两盒鲜牛奶、500克牛腩放冷冻”。' });
      return;
    }
    const parsed = quickParse.parseSpokenGroceries(text);
    const found = parsed.items || [];
    if (!found.length) {
      this.setData({
        voicePreview: [],
        voiceSkipped: parsed.skipped || [],
        error: '暂未识别到食材，可试试加上数量或品名，如“三个番茄、半斤五花肉”。',
      });
      return;
    }
    const current = this.data.rows || [];
    const isSingleBlank = current.length === 1 && !current[0].name && !current[0].expiry && !current[0].barcode && !current[0].openedAt;
    const base = isSingleBlank ? [] : current.slice();
    const room = Math.max(0, 20 - base.length);
    if (room <= 0) {
      this.setData({ error: '一次最多录入 20 项食材，请先保存或清理当前列表。' });
      return;
    }
    const toAdd = found.slice(0, room).map(item => ({
      name: item.name,
      quantity: String(item.quantity),
      unit: item.unit,
      unitChosen: true,
      location: item.location || '冷藏',
      expiry: item.expiry || '',
      source: item.source || 'manual',
      ...(item.openedAt ? { openedAt: item.openedAt } : {}),
    }));
    this.syncRows([...base, ...toAdd], {
      voiceText: '',
      voicePreview: [],
      voiceSkipped: [],
      voiceOpen: false,
      voiceFocus: false,
      error: found.length > room ? '已填入前 ' + room + ' 项（单次上限 20 项），其余可分批录入。' : '',
    });
    wx.showToast({ title: '已填入 ' + toAdd.length + ' 项', icon: 'none' });
  },
  clearOpened(e) {
    const index = Number(e.currentTarget.dataset.index);
    const next = this.data.rows.map((r, i) => {
      if (i !== index) return r;
      const copy = { ...r };
      delete copy.openedAt;
      return copy;
    });
    this.syncRows(next);
  },
  syncRows(rows, extra = {}, saveDraft = true) {
    const packed = packRows(rows);
    this.setData({ rows: packed.foods, rowSummary: packed.summary, ...extra });
    if (saveDraft) this.persist(packed.foods);
  },
  onShow() {
    return api.load(this, async auth => {
      this.auth = auth;
      const draft = wx.getStorageSync('add-draft-v2');
      const initial = draft && draft.uid === auth.user.id && draft.homeId === auth.user.homeId && Array.isArray(draft.rows) && draft.rows.length
        ? draft.rows
        : this.data.rows;
      this.syncRows(initial.length ? initial : [blank()], {}, false);
    }).then(() => {
      if (this._pendingScan) {
        this._pendingScan = false;
        this.scanBarcode();
      }
    });
  },
  persist(list) {
    if (!this.auth) return;
    const rows = (list || this.data.rows).map(r => ({
      name: r.name || '',
      quantity: r.quantity == null ? '' : r.quantity,
      unit: r.unit || '',
      unitChosen: Boolean(r.unitChosen),
      location: r.location || '冷藏',
      expiry: r.expiry || '',
      source: r.source || 'manual',
      ...(r.openedAt ? { openedAt: r.openedAt } : {}),
      ...(r.mediaId ? { mediaId: r.mediaId } : {}),
      ...(r.preserveName ? { preserveName: true } : {}),
      ...(r.barcode ? { barcode: r.barcode, barcodeOrigin: r.barcodeOrigin || '', barcodeHint: r.barcodeHint || '' } : {}),
    }));
    wx.setStorageSync('add-draft-v2', { uid: this.auth.user.id, homeId: this.auth.user.homeId, rows });
  },
  applyScannedCode(rawCode) {
    if (typeof barcodes.lookupBarcode !== 'function' || typeof barcodes.applyBarcodeToList !== 'function') return;
    const homeId = this.auth && this.auth.user ? this.auth.user.homeId : '';
    const match = barcodes.lookupBarcode(rawCode, homeId);
    if (!match) {
      this.setData({ error: '未识别到商品条形码（支持 EAN-13 / EAN-8 / UPC）。' });
      return;
    }
    const res = barcodes.applyBarcodeToList(this.data.rows, match);
    if (res.action === 'full') {
      this.setData({ error: '一次最多录入 20 项食材，请先保存当前列表。' });
      return;
    }
    this.syncRows(res.list, { error: '' });
    const title = res.action === 'incremented'
      ? (match.name || '条码商品') + ' 数量 +1'
      : match.origin === 'new'
        ? '已扫新条码，请填品名'
        : '已填入：' + match.name;
    wx.showToast({ title: title.slice(0, 14), icon: 'none' });
  },
  scanBarcode() {
    if (this.data.busy || this.data.loading) return;
    const runNativeScan = () => {
      if (typeof wx.scanCode !== 'function') {
        this.setData({ error: '当前环境不支持扫码，请手动输入食材名称。' });
        return;
      }
      wx.scanCode({
        onlyFromCamera: false,
        scanType: ['barCode'],
        success: res => this.applyScannedCode(res && res.result),
        fail: err => {
          if (err && /cancel/i.test(err.errMsg || '')) return;
          this.setData({ error: '无法打开扫码，请检查微信相机权限后重试。' });
        },
      });
    };
    if (typeof api.isDemo === 'function' && api.isDemo() && Array.isArray(barcodes.DEMO_BARCODES) && typeof wx.showActionSheet === 'function') {
      const items = [...barcodes.DEMO_BARCODES.map(b => b.label), '调用相机扫码'];
      wx.showActionSheet({
        itemList: items,
        success: r => {
          if (r.tapIndex < barcodes.DEMO_BARCODES.length) {
            this.applyScannedCode(barcodes.DEMO_BARCODES[r.tapIndex].code);
          } else {
            runNativeScan();
          }
        },
      });
      return;
    }
    runNativeScan();
  },
  chooseUnit(e) {
    const index = Number(e.currentTarget.dataset.index);
    const next = this.data.rows.map((r, i) => i === index ? { ...r, unit: units[Number(e.detail.value)], unitChosen: true } : r);
    this.syncRows(next, { error: '' });
  },
  input(e) {
    const index = Number(e.currentTarget.dataset.index);
    const field = e.currentTarget.dataset.field;
    const value = e.detail.value;
    const next = this.data.rows.map((r, i) => {
      if (i !== index) return r;
      const updated = { ...r, [field]: value };
      if (field === 'unit') updated.unitChosen = true;
      if (field === 'name' && !r.unitChosen) updated.unit = suggestedUnit(value);
      return updated;
    });
    this.syncRows(next, { error: '' });
  },
  pickLocation(e) {
    const index = Number(e.currentTarget.dataset.index);
    const location = e.currentTarget.dataset.location;
    const next = this.data.rows.map((r, i) => i === index ? { ...r, location } : r);
    this.syncRows(next);
  },
  pickSource(e) {
    const index = Number(e.currentTarget.dataset.index);
    const source = e.currentTarget.dataset.source;
    const next = this.data.rows.map((r, i) => i === index ? { ...r, source } : r);
    this.syncRows(next);
  },
  location(e) {
    const index = Number(e.currentTarget.dataset.index);
    const next = this.data.rows.map((r, i) => i === index ? { ...r, location: this.data.locations[+e.detail.value] } : r);
    this.syncRows(next);
  },
  source(e) {
    const index = Number(e.currentTarget.dataset.index);
    const next = this.data.rows.map((r, i) => i === index ? { ...r, source: ['manual', 'label', 'estimate'][+e.detail.value] } : r);
    this.syncRows(next);
  },
  clearDate(e) {
    const index = Number(e.currentTarget.dataset.index);
    const next = this.data.rows.map((r, i) => i === index ? { ...r, expiry: '' } : r);
    this.syncRows(next);
  },
  stepQty(e) {
    const index = Number(e.currentTarget.dataset.index);
    const delta = Number(e.currentTarget.dataset.delta);
    if (typeof stepQuantity !== 'function') return;
    const next = this.data.rows.map((r, i) => i === index ? { ...r, quantity: stepQuantity(r.quantity, delta, 1, r.unit) } : r);
    this.syncRows(next, { error: '' });
  },
  quickDate(e) {
    const index = Number(e.currentTarget.dataset.index);
    const days = Number(e.currentTarget.dataset.days);
    if (typeof addDaysIso !== 'function') return;
    const next = this.data.rows.map((r, i) => i === index ? { ...r, expiry: addDaysIso(days) } : r);
    this.syncRows(next);
  },
  estimateAll() {
    const next = this.data.rows.map(r => (r.expiry ? r : { ...r, source: 'estimate' }));
    this.syncRows(next);
    wx.showToast({ title: '已设为自动估算', icon: 'none' });
  },
  addRow() {
    if (this.data.rows.length >= 20) return;
    this.syncRows([...this.data.rows, blank()]);
  },
  remove(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const rows = this.data.rows.filter((_, i) => i !== idx);
    this.syncRows(rows.length ? rows : [blank()]);
  },
  clearDraft() {
    const count = (this.data.rows || []).length;
    wx.showModal({
      title: '清空录入草稿',
      content: '清空当前 ' + count + ' 项未提交的食材草稿？',
      confirmText: '确认清空',
      confirmColor: '#FF3B30',
      success: r => {
        if (!r.confirm) return;
        wx.removeStorageSync('add-draft-v2');
        this.syncRows([blank()], { error: '' }, false);
        wx.showToast({ title: '已清空草稿', icon: 'none' });
      },
    });
  },
  save() {
    return api.run(this, async () => {
      const items = this.data.rows.map((row, idx) => {
        const clean = stripRow(row);
        if (!clean.name || !(Number(clean.quantity) > 0) || !clean.unit) {
          throw Error('请补全第 ' + (idx + 1) + ' 项的名称、数量和单位（已标红）。');
        }
        return clean;
      });
      const rawRows = this.data.rows.slice();
      await api.write('item.add', { items });
      const homeId = this.auth && this.auth.user ? this.auth.user.homeId : '';
      if (typeof barcodes.rememberBarcode === 'function') {
        for (let i = 0; i < rawRows.length; i++) {
          if (rawRows[i] && rawRows[i].barcode && items[i]) {
            barcodes.rememberBarcode(homeId, {
              code: rawRows[i].barcode,
              name: items[i].name,
              unit: items[i].unit,
              location: items[i].location,
              expiry: items[i].expiry,
            });
          }
        }
      }
      wx.removeStorageSync('add-draft-v2');
      this.syncRows([blank()], {}, false);
      wx.showToast({ title: '已入库' });
      wx.switchTab({ url: '/pages/home/home' });
    });
  },
});
