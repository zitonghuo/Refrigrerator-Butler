const { units, suggestedUnit, summarizeFoods, stepQuantity } = require('../../utils/food-units');
const api = require('../../utils/api');

const DRAFT_KEY = 'reconcile-draft-v1';
const blank = () => ({ name: '', quantity: '1', unit: '个', unitChosen: false, location: '冷藏', expiry: '', source: 'manual' });
const statusLabel = { same: '一致', more: '增多', less: '减少' };
const packReconcileRows = rows => typeof summarizeFoods === 'function'
  ? summarizeFoods(rows, { allowZero: true })
  : { foods: rows, summary: { total: rows.length, missing: 0, uncertain: 0, ready: rows.length, attention: 0, noDate: 0 } };

function readDraft() {
  const draft = wx.getStorageSync(DRAFT_KEY);
  if (!draft || !Array.isArray(draft.rows) || !draft.rows.length) return null;
  return draft;
}

Page({
  data: {
    units,
    loading: false,
    busy: false,
    error: '',
    status: '',
    rows: [blank()],
    rowSummary: { total: 1, missing: 1, uncertain: 0, ready: 0, attention: 1, noDate: 1 },
    sourceHint: '',
    result: null,
    doneKeys: {},
    showUnmentioned: false,
  },
  syncRows(rows, extra = {}) {
    const packed = packReconcileRows(rows);
    this.setData({ rows: packed.foods, rowSummary: packed.summary, ...extra });
  },
  onShow() {
    const draft = readDraft();
    if (draft) {
      const auth = api.current();
      const authHomeId = auth && auth.user ? auth.user.homeId : '';
      const sameOwner = !draft.uid || !auth || !auth.user || (draft.uid === auth.user.id && draft.homeId === authHomeId);
      if (sameOwner) {
        const rows = draft.rows.slice(0, 50).map(r => ({
          name: String(r.name || '').trim(),
          quantity: r.quantity == null || r.quantity === '' ? '' : String(r.quantity),
          unit: (r.unit || '').trim() || suggestedUnit(r.name || ''),
          unitChosen: Boolean(r.unit),
          location: r.location || '冷藏',
          expiry: r.expiry || '',
          source: r.source || 'manual',
        }));
        wx.removeStorageSync(DRAFT_KEY);
        this.syncRows(rows.length ? rows : [blank()], {
          sourceHint: draft.from === 'media' ? '已带入刚识别的 ' + rows.length + ' 项食材，标红项请补全实盘数量后开始比对。' : '',
          result: null,
          doneKeys: {},
          error: '',
          status: '',
        });
      }
    } else if (this.data.rows.length && !this.data.rows[0]._ui) {
      this.syncRows(this.data.rows);
    }
  },
  openMedia() {
    wx.navigateTo({ url: '/pages/media/media' });
  },
  loadCurrent() {
    return api.run(this, async () => {
      if (!await api.ensure()) return;
      const snap = await api.call('snapshot');
      const merged = new Map();
      for (const item of snap.items || []) {
        const key = item.name + '\u0000' + item.unit;
        const prev = merged.get(key);
        if (prev) prev.quantity = Math.round((prev.quantity + Number(item.quantity)) * 1e6) / 1e6;
        else merged.set(key, { name: item.name, unit: item.unit, quantity: Number(item.quantity), location: item.location || '冷藏' });
      }
      const rows = [...merged.values()].slice(0, 50).map(x => ({
        name: x.name,
        quantity: String(x.quantity),
        unit: x.unit,
        unitChosen: true,
        location: x.location,
        expiry: '',
        source: 'manual',
      }));
      this.syncRows(rows.length ? rows : [blank()], {
        sourceHint: rows.length ? '已载入当前账面 ' + rows.length + ' 组食材，直接修改实盘数量（可填 0 表示已用完）后比对。' : '当前冰箱暂无在库食材。',
        result: null,
        doneKeys: {},
        status: '',
      });
    });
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
    this.syncRows(next, { result: null, error: '' });
  },
  chooseUnit(e) {
    const index = Number(e.currentTarget.dataset.index);
    const next = this.data.rows.map((r, i) => i === index ? { ...r, unit: units[Number(e.detail.value)], unitChosen: true } : r);
    this.syncRows(next, { result: null });
  },
  stepQty(e) {
    const index = Number(e.currentTarget.dataset.index);
    const delta = Number(e.currentTarget.dataset.delta);
    if (typeof stepQuantity !== 'function') return;
    const next = this.data.rows.map((r, i) => i === index ? { ...r, quantity: stepQuantity(r.quantity, delta, 0, r.unit) } : r);
    this.syncRows(next, { result: null, error: '' });
  },
  addRow() {
    if (this.data.rows.length >= 50) return;
    this.syncRows([...this.data.rows, blank()], { result: null });
  },
  removeRow(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const next = this.data.rows.filter((_, i) => i !== idx);
    this.syncRows(next.length ? next : [blank()], { result: null });
  },
  async runCompare(statusText) {
    const items = [];
    for (let i = 0; i < this.data.rows.length; i++) {
      const row = this.data.rows[i];
      const name = (row.name || '').trim();
      const unit = (row.unit || '').trim();
      const rawQty = row.quantity === '' || row.quantity == null ? '' : String(row.quantity).trim();
      if (!name && !rawQty) continue;
      const qty = Number(rawQty);
      if (!name || !unit || rawQty === '' || !Number.isFinite(qty) || qty < 0) {
        throw Error('请补全第 ' + (i + 1) + ' 项的名称、单位和非负实盘数量（已用完可填 0）。');
      }
      items.push({ name, unit, quantity: qty });
    }
    if (!items.length) throw Error('请至少填写 1 项盘点食材。');
    if (items.length > 50) throw Error('单次最多比对 50 项食材。');
    if (!await api.ensure()) return;
    const res = await api.call('inventory.reconcile', { items });
    const groups = (res.groups || []).map(g => ({
      ...g,
      key: g.name + '::' + g.unit,
      statusText: statusLabel[g.status] || g.status,
      deltaText: g.delta > 0 ? '+' + g.delta : String(g.delta),
    }));
    const newGroups = (res.newGroups || []).map(g => ({
      ...g,
      key: 'new::' + g.name + '::' + g.unit,
    }));
    const unmentioned = (res.unmentioned || []).map(g => ({
      ...g,
      key: 'miss::' + g.name + '::' + g.unit,
    }));
    this.setData({
      result: { ...res, groups, newGroups, unmentioned },
      doneKeys: {},
      showUnmentioned: false,
      status: statusText || '比对完成（尚未修改库存）。请在下方按需确认调整。',
    });
  },
  compare() {
    return api.run(this, () => this.runCompare());
  },
  toggleUnmentioned() {
    this.setData({ showUnmentioned: !this.data.showUnmentioned });
  },
  applyGroup(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const group = this.data.result?.groups?.[idx];
    if (!group || group.batches.length !== 1 || group.status === 'same') return;
    const batch = group.batches[0];
    wx.showModal({
      title: '确认按实盘更新',
      content: '将「' + group.name + '」当前库存从 ' + group.currentQuantity + ' ' + group.unit + ' 盘点调整为 ' + group.inputQuantity + ' ' + group.unit + (group.inputQuantity === 0 ? '（归零后将移出在库列表）' : '') + '？',
      confirmText: '确认调整',
      success: r => {
        if (!r.confirm) return;
        api.run(this, async () => {
          const version = Number.isInteger(batch.version)
            ? batch.version
            : (await api.call('item.get', { id: batch.itemId })).item.version;
          try {
            await api.write('item.change', {
              id: batch.itemId,
              version,
              kind: '盘点',
              quantity: group.inputQuantity,
            });
          } catch (err) {
            if (err && (err.code === 'CONFLICT' || err.code === 'NOT_FOUND')) {
              await this.runCompare('「' + group.name + '」在比对后已被家人修改，已自动重新比对，请核对最新账面后再确认。');
              wx.showToast({ title: '库存已变动，已重新比对', icon: 'none' });
              return;
            }
            throw err;
          }
          this.setData({
            doneKeys: { ...this.data.doneKeys, [group.key]: true },
            status: '已将「' + group.name + '」盘点更新为 ' + group.inputQuantity + ' ' + group.unit + '。',
          });
          wx.showToast({ title: '已盘点' });
        });
      },
    });
  },
  addNewItem(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const entry = this.data.result?.newGroups?.[idx];
    if (!entry || !(entry.inputQuantity > 0)) {
      this.setData({ error: '新增入库数量必须大于 0。' });
      return;
    }
    const matchedRow = this.data.rows.find(r => (r.name || '').trim() === entry.name && (r.unit || '').trim() === entry.unit);
    wx.showModal({
      title: '新增入库',
      content: '将「' + entry.name + '」' + entry.inputQuantity + ' ' + entry.unit + ' 加入冰箱库存？',
      confirmText: '确认入库',
      success: r => {
        if (!r.confirm) return;
        api.run(this, async () => {
          await api.write('item.add', {
            items: [{
              name: entry.name,
              quantity: entry.inputQuantity,
              unit: entry.unit,
              location: (matchedRow && matchedRow.location) || '冷藏',
              expiry: (matchedRow && matchedRow.expiry) || '',
              source: (matchedRow && matchedRow.source) || 'manual',
            }],
          });
          this.setData({
            doneKeys: { ...this.data.doneKeys, [entry.key]: true },
            status: '已将「' + entry.name + '」加入冰箱库存。',
          });
          wx.showToast({ title: '已入库' });
        });
      },
    });
  },
  addAllNew() {
    const pending = (this.data.result?.newGroups || []).filter(g => !this.data.doneKeys[g.key] && g.inputQuantity > 0);
    if (!pending.length) return;
    const batch = pending.slice(0, 20);
    wx.showModal({
      title: '批量新增入库',
      content: '将 ' + batch.length + ' 项冰箱新增食材加入库存？' + (pending.length > 20 ? '（单次最多入库 20 项，其余可再次点击）' : ''),
      confirmText: '全部入库',
      success: r => {
        if (!r.confirm) return;
        api.run(this, async () => {
          await api.write('item.add', {
            items: batch.map(entry => {
              const matchedRow = this.data.rows.find(x => (x.name || '').trim() === entry.name && (x.unit || '').trim() === entry.unit);
              return {
                name: entry.name,
                quantity: entry.inputQuantity,
                unit: entry.unit,
                location: (matchedRow && matchedRow.location) || '冷藏',
                expiry: (matchedRow && matchedRow.expiry) || '',
                source: (matchedRow && matchedRow.source) || 'manual',
              };
            }),
          });
          const nextDone = { ...this.data.doneKeys };
          for (const g of batch) nextDone[g.key] = true;
          this.setData({ doneKeys: nextDone, status: '已批量入库 ' + batch.length + ' 项新增食材。' });
          wx.showToast({ title: '已入库' });
        });
      },
    });
  },
  clearUnmentioned(e) {
    const { itemId, name, unit, qty, version: rawVersion } = e.currentTarget.dataset;
    const findCapturedVersion = () => {
      const parsed = rawVersion === undefined || rawVersion === '' ? NaN : Number(rawVersion);
      if (Number.isInteger(parsed)) return parsed;
      for (const g of this.data.result?.unmentioned || []) {
        const hit = (g.batches || []).find(b => b.itemId === itemId);
        if (hit && Number.isInteger(hit.version)) return hit.version;
      }
      return null;
    };
    wx.showModal({
      title: '标记为已用完',
      content: '确认将「' + name + '」（当前 ' + qty + ' ' + unit + '）盘点为 0 并移出在库列表？仅在确认已吃完或丢弃时操作。',
      confirmText: '确认归零',
      confirmColor: '#a33542',
      success: r => {
        if (!r.confirm) return;
        api.run(this, async () => {
          const captured = findCapturedVersion();
          const version = Number.isInteger(captured)
            ? captured
            : (await api.call('item.get', { id: itemId })).item.version;
          try {
            await api.write('item.change', {
              id: itemId,
              version,
              kind: '盘点',
              quantity: 0,
            });
          } catch (err) {
            if (err && (err.code === 'CONFLICT' || err.code === 'NOT_FOUND')) {
              await this.runCompare('「' + name + '」在比对后已被家人修改，已自动重新比对，请核对最新账面后再确认。');
              wx.showToast({ title: '库存已变动，已重新比对', icon: 'none' });
              return;
            }
            throw err;
          }
          this.setData({
            doneKeys: { ...this.data.doneKeys, ['batch_' + itemId]: true },
            status: '已将「' + name + '」盘点归零。',
          });
          wx.showToast({ title: '已归零' });
        });
      },
    });
  },
  openDetail(e) {
    wx.navigateTo({ url: '/pages/detail/detail?id=' + encodeURIComponent(e.currentTarget.dataset.id) });
  },
});
