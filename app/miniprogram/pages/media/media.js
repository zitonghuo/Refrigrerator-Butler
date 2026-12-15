const { units, suggestedUnit, prepareFood, summarizeFoods, sortFoodsForReview, stepQuantity, addDaysIso } = require('../../utils/food-units');
const emptyFoodSummary = () => ({ total: 0, missing: 0, uncertain: 0, ready: 0, attention: 0, noDate: 0 });
const api = require('../../utils/api');
const config = require('../../config');
const parseLabel = require('../../utils/label-parser');
const barcodes = require('../../utils/barcodes');

const invoke = (method, options) => new Promise((resolve, reject) => wx[method]({ ...options, success: resolve, fail: reject }));
Page({
  data: { units, locations: ['冷藏','冷冻','常温'], dayPresets: [3, 7, 14, 30], cloudEnabled: config.mediaCloudEnabled === true, demoMode: false, loading: false, busy: false, error: '', items: [], local: null, selected: '', preview: null, suggestion: null, foods: null, foodSummary: emptyFoodSummary(), missingQtyCount: 0, hasCollapsedFoods: false, attentionOnly: false, confirmed: false, itemId: '', status: '', videoFrames: [], videoSource: '', videoDecodeError: '', videoProgress: '' },
  setFoods(list, extra = {}, sort = false) {
    if (list == null) {
      this.setData({ foods: null, foodSummary: emptyFoodSummary(), missingQtyCount: 0, hasCollapsedFoods: false, attentionOnly: false, ...extra });
      return;
    }
    const ordered = sort && typeof sortFoodsForReview === 'function' ? sortFoodsForReview(list) : list;
    const packed = typeof summarizeFoods === 'function'
      ? summarizeFoods(ordered)
      : { foods: ordered, summary: { total: ordered.length, missing: 0, uncertain: 0, ready: ordered.length, attention: 0, noDate: 0 } };
    const decorated = packed.foods.map(row => {
      const state = row._ui ? row._ui.reviewState : 'ready';
      const defaultOpen = state !== 'ready';
      const open = sort ? defaultOpen : (row._expanded !== undefined ? row._expanded : defaultOpen);
      return { ...row, _expanded: open };
    });
    const nextAttentionOnly = packed.summary.attention > 0
      ? (extra.attentionOnly !== undefined ? extra.attentionOnly : this.data.attentionOnly)
      : false;
    const missingQtyCount = decorated.filter(r => r._ui && r._ui.missingQty).length;
    const hasCollapsedFoods = decorated.some(r => !r._expanded);
    this.setData({ ...extra, foods: decorated, foodSummary: packed.summary, missingQtyCount, hasCollapsedFoods, attentionOnly: nextAttentionOnly });
  },
  toggleFoodExpand(e) {
    const index = Number(e.currentTarget.dataset.index);
    const list = (this.data.foods || []).map((row, i) => i === index ? { ...row, _expanded: !row._expanded } : row);
    this.setFoods(list);
  },
  collapseReadyFoods() {
    const list = (this.data.foods || []).map(row => ({
      ...row,
      _expanded: row._ui ? row._ui.reviewState !== 'ready' : false,
    }));
    this.setFoods(list);
  },
  expandAllFoods() {
    const list = (this.data.foods || []).map(row => ({ ...row, _expanded: true }));
    this.setFoods(list);
  },
  fillMissingQtyOne() {
    const foods = this.data.foods || [];
    if (!foods.length) return;
    let filled = 0;
    const updated = foods.map(row => {
      const missingQty = row._ui
        ? row._ui.missingQty
        : (row.quantity === '' || row.quantity == null || !(Number(row.quantity) > 0));
      if (!missingQty) return row;
      filled++;
      return { ...row, quantity: 1 };
    });
    if (!filled) return;
    this.setFoods(updated, {
      confirmed: false,
      error: '',
      status: '已为 ' + filled + ' 项缺数量的食材补填 1，请核对数量与存放位置后入库。',
    });
    wx.showToast({ title: '已补填 ' + filled + ' 项', icon: 'none' });
  },
  cycleFoodLocation(e) {
    const index = Number(e.currentTarget.dataset.index);
    const locs = this.data.locations || ['冷藏', '冷冻', '常温'];
    const list = (this.data.foods || []).map((row, i) => {
      if (i !== index) return row;
      const cur = locs.indexOf(row.location);
      return { ...row, location: locs[(cur + 1) % locs.length] };
    });
    this.setFoods(list, { confirmed: false, error: '' });
  },
  toggleAttentionOnly() {
    this.setData({ attentionOnly: !this.data.attentionOnly });
  },
  prioritizeFoods() {
    if (!this.data.foods || !this.data.foods.length) return;
    this.setFoods(this.data.foods, { status: '已将缺必填项与待确认食材置顶显示。' }, true);
  },
  scrollToAttention() {
    if (!this.data.foodSummary || !this.data.foodSummary.attention) return;
    if (typeof wx.pageScrollTo === 'function') {
      wx.pageScrollTo({ selector: '.state-card.is-missing, .state-card.is-uncertain', duration: 240 });
    }
  },
  noop() {},
  setFoodQty(e) {
    const index = Number(e.currentTarget.dataset.index);
    const value = String(e.currentTarget.dataset.value || '').trim();
    if (!value) return;
    const list = (this.data.foods || []).map((row, i) => i === index ? { ...row, quantity: value } : row);
    this.setFoods(list, { confirmed: false, error: '' });
  },
  stepFoodQty(e) {
    const index = Number(e.currentTarget.dataset.index);
    const delta = Number(e.currentTarget.dataset.delta);
    if (typeof stepQuantity !== 'function') return;
    const list = (this.data.foods || []).map((row, i) => i === index ? { ...row, quantity: stepQuantity(row.quantity, delta, 1, row.unit) } : row);
    this.setFoods(list, { confirmed: false, error: '' });
  },
  quickFoodDate(e) {
    const index = Number(e.currentTarget.dataset.index);
    const days = Number(e.currentTarget.dataset.days);
    if (typeof addDaysIso !== 'function') return;
    const list = (this.data.foods || []).map((row, i) => i === index ? { ...row, expiry: addDaysIso(days) } : row);
    this.setFoods(list, { confirmed: false, error: '' });
  },
  applyScannedCode(rawCode) {
    if (typeof barcodes.lookupBarcode !== 'function' || typeof barcodes.applyBarcodeToList !== 'function') return;
    const auth = typeof api.current === 'function' ? api.current() : null;
    const homeId = auth && auth.user ? auth.user.homeId : '';
    const match = barcodes.lookupBarcode(rawCode, homeId);
    if (!match) {
      this.setData({ error: '未识别到商品条形码（支持 EAN-13 / EAN-8 / UPC）。' });
      return;
    }
    const res = barcodes.applyBarcodeToList(this.data.foods || [], match);
    if (res.action === 'full') {
      this.setData({ error: '单次最多待核对 20 项食材，请先入库后再继续扫码。' });
      return;
    }
    const status = res.action === 'incremented'
      ? '条码 ' + match.code + ' 已累加数量，请核对后入库。'
      : match.origin === 'new'
        ? '已扫新条码 ' + match.code + '，请补全品名；本次入库后将自动记住。'
        : '条码 ' + match.code + ' 命中' + match.originLabel + '：' + match.name + '，请核对后入库。';
    this.setFoods(res.list, { confirmed: false, error: '', status }, true);
    wx.showToast({ title: (res.action === 'incremented' ? '数量 +1' : match.name || '请补全品名').slice(0, 14), icon: 'none' });
  },
  scanBarcode() {
    if (this.data.busy || this.data.loading) return;
    const runNativeScan = () => {
      if (typeof wx.scanCode !== 'function') {
        this.setData({ error: '当前环境不支持扫码，可手动添加或拍小票。' });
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
    if (this.data.demoMode && Array.isArray(barcodes.DEMO_BARCODES) && typeof wx.showActionSheet === 'function') {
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
  onLoad(query) { this.setData({ itemId: query.itemId || '' }); },
  onShow() {
    this.setData({ demoMode: typeof api.isDemo === 'function' && api.isDemo() });
    this.refresh();
  },
  packVideoFrames(frames) {
    const list = Array.isArray(frames) ? frames : [];
    this._videoFrameBase64 = list.map(f => (f && f.base64) || '');
    return list.map(({ base64, ...ui }) => ui);
  },
  clearVideoFrames() {
    this._videoFrameBase64 = [];
  },
  demoRecognize(e) {
    if (this.data.busy || typeof api.demoSample !== 'function') return;
    const kind = e.currentTarget.dataset.sample || 'photo';
    const sample = api.demoSample(kind);
    if (!sample) return;
    const foods = (sample.candidates || []).map(prepareFood);
    const desc = kind === 'video'
      ? '演示模式 · 已模拟综合 ' + (sample.frames || 3) + ' 帧扫拍视频去重计数，共识别 ' + foods.length + ' 项食材。'
      : kind === 'receipt'
        ? '演示模式 · 已模拟解析购物小票明细，共提取 ' + foods.length + ' 项食材。'
        : kind === 'single'
          ? '演示模式 · 已模拟辨认单个食材主体并给出备选名称。'
          : '演示模式 · 已模拟冰箱整图识别与编号计数，共找到 ' + foods.length + ' 项食材。';
    this.clearVideoFrames();
    this.setFoods(foods, {
      local: null,
      videoFrames: [],
      videoSource: '',
      videoDecodeError: '',
      suggestion: null,
      selected: '',
      confirmed: false,
      error: '',
      attentionOnly: false,
      status: desc + ' 可直接核对、加入库存或发起盘点对账。',
    }, true);
  },
  onHide() { this.setData({ preview: null }); },
  onPullDownRefresh() { this.refresh(); },
  refresh() {
    if (!this.data.cloudEnabled) {
      this.setData({ loading: false, error: '', items: [] });
      wx.stopPullDownRefresh();
      return;
    }
    return api.load(this, () => this.fetch());
  },
  async fetch() { const result = await api.call('media.list', { itemId: this.data.itemId }); this.setData({ items: result.items }); },
  capture(e) {
    const kind = e.currentTarget.dataset.kind;
    return api.run(this, async () => {
      try {
        if (wx.requirePrivacyAuthorize) await invoke('requirePrivacyAuthorize', {});
        const result = await invoke('chooseMedia', { count: 1, mediaType: [kind], sourceType: ['camera', 'album'], maxDuration: 30, sizeType: ['compressed'], camera: 'back' });
        const f = result.tempFiles[0];
        if (!f || f.size > (kind === 'image' ? 4 : 12) * 1024 * 1024 || (kind === 'video' && f.duration > 30.5)) throw Error('照片最多 4 MB；视频最多 30 秒、12 MB，请缩短或压缩后选择。');
        this.uploadTask = null;
        this.clearVideoFrames();
        this.setData({
          local: { path: f.tempFilePath, size: f.size, kind, duration: f.duration || 0, thumbPath: f.thumbTempFilePath || '' },
          preview: null, suggestion: null, foods: null, foodSummary: emptyFoodSummary(), attentionOnly: false, confirmed: false, selected: '',
          videoFrames: [], videoSource: '', videoDecodeError: '', videoProgress: '',
          status: kind === 'video'
            ? '已选好视频，点击“提取关键帧”在本机抽帧预览，确认无隐私画面后再发送识别。'
            : (this.data.cloudEnabled ? '已选择，点击上传保存。' : '已选好，可以在此查看。当前为临时预览，不会上传或自动保存。')
        });
      } catch (error) {
        if (/cancel/.test(error.errMsg || '')) return;
        throw Error(error.message || '无法使用相机或相册，请检查微信权限后重试。');
      }
    });
  },
  saveLocal() {
    const local=this.data.local;if(!local)return;
    return api.run(this,async()=>{try {await invoke(local.kind==='image'?'saveImageToPhotosAlbum':'saveVideoToPhotosAlbum',{filePath:local.path});this.setData({status:'已保存到手机相册，退出页面后仍可在相册查看。'});wx.showToast({title:'已保存到相册'});}catch(e){throw Error(/auth|deny|denied/.test(e.errMsg||'')?'未获得相册保存权限，请在微信设置中允许后重试。':'保存未完成，请重试；原照片或视频不受影响。');}});
  },
  clearLocal() {
    if (this.data.busy) return;
    this.uploadTask = null;
    this.clearVideoFrames();
    this.setData({ local: null, foods: null, foodSummary: emptyFoodSummary(), attentionOnly: false, suggestion: null, confirmed: false, selected: '', error: '', status: '', videoFrames: [], videoSource: '', videoDecodeError: '', videoProgress: '' });
  },
  extractFrames() {
    const local = this.data.local;
    if (!local || local.kind !== 'video') return;
    return api.run(this, async () => {
      this.clearVideoFrames();
      this.setData({ videoFrames: [], videoSource: '', videoDecodeError: '', videoProgress: '正在准备抽帧…', foods: null, suggestion: null, confirmed: false, status: '正在本机提取清晰关键帧，不会上传原视频…' });
      try {
        const result = await require('../../utils/video-frames').extractVideoFrames(
          local.path,
          local.duration || 0,
          text => this.setData({ videoProgress: text })
        );
        const m = result.meta;
        this.setData({
          videoFrames: this.packVideoFrames(result.frames),
          videoSource: 'video',
          videoDecodeError: '',
          videoProgress: '',
          status: '已从 ' + m.sampled + ' 张采样画面中选出 ' + m.selected + ' 张关键帧（过滤模糊 ' + m.rejectedBlur + ' 张、重复 ' + m.rejectedDup + ' 张，共约 ' + m.totalKb + ' KB）。请检查并移除含隐私或模糊的画面后发送识别。',
        });
      } catch (error) {
        this.clearVideoFrames();
        this.setData({
          videoFrames: [],
          videoSource: '',
          videoProgress: '',
          videoDecodeError: (error && error.message) || '本机视频抽帧失败，未自动改用封面帧。请改选 2–5 张照片或仅识别封面帧。',
          status: '',
        });
      }
    });
  },
  pickMultiPhotos() {
    return api.run(this, async () => {
      try {
        if (wx.requirePrivacyAuthorize) await invoke('requirePrivacyAuthorize', {});
        const result = await invoke('chooseMedia', { count: 5, mediaType: ['image'], sourceType: ['camera', 'album'], sizeType: ['compressed'], camera: 'back' });
        const files = (result.tempFiles || []).slice(0, 5);
        if (!files.length) return;
        this.setData({ videoProgress: '正在压缩已选照片…', videoDecodeError: '', foods: null, suggestion: null, confirmed: false });
        const frames = await require('../../utils/video-frames').preparePhotoFrames(files.map(f => f.tempFilePath), '照片');
        const totalKb = frames.reduce((sum, f) => sum + f.sizeKb, 0);
        this.setData({
          videoFrames: this.packVideoFrames(frames),
          videoSource: 'photos',
          videoDecodeError: '',
          videoProgress: '',
          status: '已准备 ' + frames.length + ' 张多角度照片（共约 ' + totalKb + ' KB），可移除不需要的画面后一并识别去重。',
        });
      } catch (error) {
        this.setData({ videoProgress: '' });
        if (/cancel/.test(error && error.errMsg ? error.errMsg : '')) return;
        throw Error((error && error.message) || '选择多张照片失败，请检查微信权限后重试。');
      }
    });
  },
  useVideoThumb() {
    const local = this.data.local;
    if (!local || local.kind !== 'video' || !local.thumbPath) return;
    return api.run(this, async () => {
      this.setData({ videoProgress: '正在准备封面帧…', foods: null, suggestion: null, confirmed: false });
      try {
        const frames = await require('../../utils/video-frames').preparePhotoFrames([local.thumbPath], '封面帧');
        this.setData({
          videoFrames: this.packVideoFrames(frames),
          videoSource: 'thumb',
          videoDecodeError: '',
          videoProgress: '',
          status: '仅使用视频封面 1 帧，不代表整段视频。如需完整扫拍请改选 2–5 张照片。',
        });
      } finally {
        this.setData({ videoProgress: '' });
      }
    });
  },
  previewVideoFrame(e) {
    const frames = this.data.videoFrames || [];
    const idx = Number(e.currentTarget.dataset.index);
    if (!frames[idx]) return;
    wx.previewImage({ current: frames[idx].path, urls: frames.map(f => f.path) });
  },
  removeVideoFrame(e) {
    if (this.data.busy) return;
    const idx = Number(e.currentTarget.dataset.index);
    const frames = (this.data.videoFrames || []).filter((_, i) => i !== idx);
    if (Array.isArray(this._videoFrameBase64)) {
      this._videoFrameBase64 = this._videoFrameBase64.filter((_, i) => i !== idx);
    }
    this.setData({
      videoFrames: frames,
      videoSource: frames.length ? this.data.videoSource : '',
      status: frames.length ? '已移除该帧，剩余 ' + frames.length + ' 帧待识别。' : '已移除全部待识别关键帧。',
    });
  },
  recognizeVideo() {
    const frames = this.data.videoFrames || [];
    if (!frames.length) return;
    const blobs = frames.map((f, i) => (Array.isArray(this._videoFrameBase64) && this._videoFrameBase64[i]) || f.base64 || '').filter(Boolean);
    if (blobs.length !== frames.length) return;
    return api.run(this, async () => {
      if (!await api.ensure()) return;
      const ready = await api.call('vision.status');
      if (!ready.ready) throw Error('智谱照片识别尚未配置，暂时可以手动录入。');
      if (!ready.videoConsentVersion) throw Error('请先部署新版 fridgeApi 云函数，以启用视频多帧识别。');
      const sourceNote = this.data.videoSource === 'thumb'
        ? '注意：当前仅发送视频封面 1 帧，无法覆盖整段视频。'
        : '本次仅发送已保留的 ' + frames.length + ' 张压缩关键帧（不上传原视频）。';
      const consent = await invoke('showModal', {
        title: '发送 ' + frames.length + ' 张关键帧识别',
        content: sourceNote + '图片将经微信云函数交给智谱跨帧去重识别；如已开通计数服务，会先发送到小满冰箱计数服务器检测并编号（数量取单帧最多可见目标）。整次仅消耗 1 次今日识别额度。请确认已移除含人脸、快递单等隐私的画面。识别和计数都可能出错，入库前需人工核对。是否发送？',
        confirmText: '同意发送',
      });
      if (!consent.confirm) return;
      this.setData({ foods: null, suggestion: null, selected: '', confirmed: false, status: '正在综合分析 ' + frames.length + ' 帧画面，最多等待约半分钟…' });
      let response;
      try {
        response = await require('../../utils/glm-vision').recognizeFrames(blobs, ready.videoConsentVersion, true);
      } catch (error) {
        this.setData({ status: '' });
        throw error instanceof Error ? error : Error('多帧识别失败，请稍后重试。');
      }
      const foods = (response.candidates || []).map(prepareFood);
      const thumbPrefix = this.data.videoSource === 'thumb' ? '仅识别了封面 1 帧；' : '已综合 ' + response.frames + ' 帧去重识别；';
      const countTail = response.countingStatus === 'available'
        ? '数量按单帧最多可见目标估算，待确认与缺项已自动置顶。'
        : response.countingStatus === 'glm_estimated'
          ? '已按画面自动估算可数食材个数，请核对后入库。'
          : '计数暂不可用，请手动补充标红数量。';
      this.setFoods(foods, {
        attentionOnly: false,
        status: foods.length ? thumbPrefix + '共找到 ' + foods.length + ' 项食材。' + countTail : thumbPrefix + '未识别到明确食材，可重新提取关键帧或改选多张照片。',
      }, true);
    });
  },
  previewLocal() {
    const local = this.data.local;
    if (local && local.kind === 'image') wx.previewImage({ current: local.path, urls: [local.path] });
  },
  localError() { this.setData({ error: '这份临时文件无法预览，请重新拍摄或选择。' }); },
  manual() { wx.navigateTo({ url: '/pages/add/add' }); },
  quickVoice() { wx.navigateTo({ url: '/pages/add/add?voice=1' }); },
  upload() {
    if (!this.data.cloudEnabled) return;
    return api.run(this, async () => {
      const local = this.data.local; if (!local) return;
      // Keep one prepare key and fileID for retries in this page. Never re-upload after commit ambiguity.
      if (!this.uploadTask) this.uploadTask = { key: Date.now() + '-' + Math.random().toString(36).slice(2) };
      const task = this.uploadTask;
      if (!task.id) Object.assign(task, await api.call('media.prepare', { kind: local.kind, size: local.size, itemId: this.data.itemId }, task.key));
      this.setData({ status: '正在上传，请保持页面打开…' });
      if (!task.fileID) {
        const result = await wx.cloud.uploadFile({ cloudPath: task.path, filePath: local.path, config: { env: config.cloudEnv } });
        task.fileID = result.fileID;
      }
      const record = await api.call('media.commit', { id: task.id, fileID: task.fileID });
      this.setData({ local: null, selected: record.id, status: '已保存到家庭附件。', suggestion: null });
      this.uploadTask = null; await this.fetch();
    });
  },
  view(e) {
    return api.run(this, async () => {
      const id = e.currentTarget.dataset.id; const item = this.data.items.find(i => i.id === id);
      const result = await api.call('media.url', { id });
      this.setData({ preview: { ...item, url: result.url } });
    });
  },
  previewError() { this.setData({ preview: null, error: '预览链接可能已过期，请重新点击查看。' }); },
  recognize(e) {
    if (!this.data.cloudEnabled) return;
    return api.run(this, async () => {
      const id = e.currentTarget.dataset.id;
      this.setData({ selected: id, status: '正在识别包装文字…', suggestion: null, foods: null, confirmed: false });
      const result = await api.call('media.ocr', { id });
      this.setData({ suggestion: parseLabel(result.lines), status: '请对照包装核对。空白或冲突字段不会自动填写。' });
    });
  },
  applyEstimatedExpiry() {
    const sug = this.data.suggestion;
    if (!sug || !sug.estimatedExpiry || this.data.busy) return;
    this.setData({ 'suggestion.expiry': sug.estimatedExpiry, confirmed: false });
  },
  recognizeFood(e) {
    if (!this.data.cloudEnabled) return;
    return api.run(this, async () => {
      const id = e.currentTarget.dataset.id;
      this.setData({ selected: id, status: '正在识别画面里的食材…', suggestion: null, foods: null, confirmed: false });
      const result = await api.call('media.recognize', { id });
      this.setFoods(result.candidates.map(prepareFood), { attentionOnly: false, status: result.candidates.length ? '识别完成，待确认与缺项已置顶高亮，请在下方核对。' : '没有识别到食材，可以手动填写或换一张照片。' }, true);
    });
  },
  onUnload() {
    this.receiptPageClosed = true;
    clearInterval(this.receiptTimer);
  },
  async timedReceipt(stage, work) {
    const start = Date.now();
    const seconds = () => ((Date.now() - start) / 1000).toFixed(1);
    const refresh = () => this.setData({ receiptProgress: stage + ' · ' + seconds() + ' 秒' });
    refresh();
    this.receiptTimer = setInterval(refresh, 1000);
    try {
      const rows = await work();
      return { rows, elapsed: seconds() };
    } finally {
      clearInterval(this.receiptTimer);
      if (!this.receiptPageClosed) this.setData({ receiptProgress: '' });
    }
  },
  recognizeGlm(event) {
    const receipt = event?.currentTarget?.dataset?.kind === 'receipt';
    const single = event?.currentTarget?.dataset?.kind === 'single';
    const local=this.data.local;if(!local||local.kind!=='image')return;
    return api.run(this,async()=>{
      if (receipt) {
        this.setData({ foods:null, suggestion:null, selected:'', confirmed:false, status:'正在读取小票原文…' });
        let rows = [], elapsed;
        try {
          ({ rows, elapsed } = await this.timedReceipt('本机读票', () => require('../../utils/receipt-ocr').recognizeReceipt(local.path)));
        } catch { /* Offer cloud recognition below. */ }
        if (this.receiptPageClosed) return;
        if (rows.length) {
          this.setFoods(rows, { attentionOnly: false, status:'本机读票用时 ' + elapsed + ' 秒，读到 ' + rows.length + ' 项。待确认与缺数量项已置顶高亮。' }, true);
          return;
        }
        this.setData({ status:'本机未读到商品行，可继续尝试云端转录。' });
      }
      if(!await api.ensure())return;
      const ready=await api.call('vision.status');if(!ready.ready)throw Error('智谱照片识别尚未配置，暂时可以手动录入。');
      const consent=await invoke('showModal',{title:receipt ? '识别小票商品名' : '使用智谱识别照片',content:(receipt ? '建议仅保留商品明细，遮住会员号和支付信息。' : '') + (receipt ? '本次压缩照片将经微信云函数发送给智谱处理。' : '本次压缩照片将经微信云函数交给智谱判断种类；如已开通计数服务，还会发送到小满冰箱计数服务器检测目标并编号。') + '请避开个人信息。识别和计数都可能出错，入库前需核对。是否发送？',confirmText:'同意发送'});
      if(!consent.confirm)return;
      this.setData({foods:null,suggestion:null,selected:'',confirmed:false,status:'正在识别，最多等待约半分钟…'});
      let foods, elapsed;
      try {
        const recognize = () => require('../../utils/glm-vision').recognize(local.path, receipt ? ready.consentVersion : ready.countConsentVersion, receipt ? 'receipt' : single ? 'single' : 'photo', !receipt);
        if (receipt) ({ rows: foods, elapsed } = await this.timedReceipt('云端读票', recognize));
        else foods = await recognize();
      } catch (error) {
        this.setData({ status: '' });
        throw error instanceof Error ? error : Error('照片处理失败，请重新选择照片。');
      }
      const prepared = receipt
        ? foods.map(row => prepareFood({ ...row, unit: row.unit || '个', location: row.location || '冷藏', unitChosen: true, preserveName: true }))
        : foods.map(prepareFood);
      const countedCount = prepared.filter(f => f.quantity != null && Number(f.quantity) > 0).length;
      const photoStatus = !prepared.length
        ? '未读到明确名称，可裁剪后再试。'
        : receipt
          ? '云端读票用时 ' + elapsed + ' 秒。待确认与缺项已自动置顶高亮，请核对后入库。'
          : countedCount === prepared.length
            ? '已识别 ' + prepared.length + ' 项并全部自动计数，可直接点 +/- 微调后入库。'
            : countedCount > 0
              ? '已识别 ' + prepared.length + ' 项（已自动计数 ' + countedCount + ' 项），缺数量项已置顶，点数字可一键补填。'
              : '已识别 ' + prepared.length + ' 项，请点下方快捷数字或 +/- 补充数量后入库。';
      this.setFoods(prepared, { attentionOnly: false, status: photoStatus }, true);
    });
  },
  chooseUnit(e) {
    const index = Number(e.currentTarget.dataset.index);
    const list = (this.data.foods || []).map((row, i) => i === index ? { ...row, unit: units[Number(e.detail.value)], unitChosen: true } : row);
    this.setFoods(list, { confirmed: false, error: '' });
  },
  pickFoodLocation(e) {
    const index = Number(e.currentTarget.dataset.index);
    const location = e.currentTarget.dataset.location;
    const list = (this.data.foods || []).map((row, i) => i === index ? { ...row, location } : row);
    this.setFoods(list, { confirmed: false, error: '' });
  },
  changeFood(e) {
    const index = Number(e.currentTarget.dataset.index);
    const field = e.currentTarget.dataset.field;
    const value = field === 'location' ? this.data.locations[Number(e.detail.value)] : e.detail.value;
    const list = (this.data.foods || []).map((row, i) => {
      if (i !== index) return row;
      const next = { ...row, [field]: value };
      if (field === 'unit') next.unitChosen = true;
      if (field === 'name' && !row.unitChosen) next.unit = suggestedUnit(value);
      return next;
    });
    this.setFoods(list, { confirmed: false, error: '' });
  },
  clearFoodDate(e) {
    const index = Number(e.currentTarget.dataset.index);
    const list = (this.data.foods || []).map((row, i) => i === index ? { ...row, expiry: '' } : row);
    this.setFoods(list, { confirmed: false });
  },
  toggleFoodEstimate(e) {
    const index = Number(e.currentTarget.dataset.index);
    const list = (this.data.foods || []).map((row, i) => i === index ? { ...row, source: row.source === 'estimate' ? 'manual' : 'estimate' } : row);
    this.setFoods(list, { confirmed: false });
  },
  estimateAllFoods() {
    const foods = this.data.foods || [];
    if (!foods.length) return;
    const updated = foods.map(f => (f.expiry ? f : { ...f, source: 'estimate' }));
    this.setFoods(updated, { confirmed: false, status: '已为未填日期的食材开启“参考保质期估算”（入库时按品类与存放位置自动填入，仅供参考）。' });
  },
  reconcileFoods() {
    const foods = this.data.foods || [];
    if (!foods.length) return;
    const auth = api.current();
    wx.setStorageSync('reconcile-draft-v1', {
      uid: auth && auth.user ? auth.user.id : '',
      homeId: auth && auth.user ? auth.user.homeId : '',
      from: 'media',
      rows: foods.map(f => ({
        name: (f.name || '').trim(),
        quantity: f.quantity == null || f.quantity === '' ? '' : f.quantity,
        unit: (f.unit || '').trim() || '个',
        location: f.location || '冷藏',
        expiry: f.expiry || '',
        source: f.source || 'manual',
      })),
    });
    wx.navigateTo({ url: '/pages/reconcile/reconcile' });
  },
  chooseAlternative(e) {
    const index = Number(e.currentTarget.dataset.index);
    const name = e.currentTarget.dataset.name;
    const food = this.data.foods && this.data.foods[index];
    if (!food?.alternatives?.includes(name)) return;
    const list = this.data.foods.map((row, i) => {
      if (i !== index) return row;
      return {
        ...row,
        name,
        unit: row.unitChosen ? row.unit : suggestedUnit(name),
        alternatives: [food.name],
      };
    });
    this.setFoods(list, { confirmed: false, error: '' });
  },
  removeFood(e) {
    const foods = this.data.foods.filter((_, index) => index !== Number(e.currentTarget.dataset.index));
    this.setFoods(foods, { confirmed: false, error: '', status: foods.length ? '' : '已移除全部候选食材。' });
  },
  useFoods() {
    return api.run(this, async () => {
      const foods = this.data.foods || [];
      if (!foods.length || !this.data.confirmed) return;
      const photo = this.data.items.find(item => item.id === this.data.selected);
      const items = foods.map((food, index) => {
        const name = (food.name || '').trim();
        if (!name || !(Number(food.quantity) > 0) || !(food.unit || '').trim()) {
          throw Error('请在本页补全第 ' + (index + 1) + ' 项的名称、数量和单位。');
        }
        return { name, quantity: food.quantity, unit: food.unit.trim(), location: food.location,
          expiry: food.expiry || '', source: food.source || 'manual',
          ...(food.receiptLine || food.preserveName ? { preserveName: true } : {}),
          ...(index === 0 && photo && !photo.itemId ? { mediaId: photo.id } : {}) };
      });
      if (!await api.ensure()) return;
      await api.write('item.add', { items });
      const auth = typeof api.current === 'function' ? api.current() : null;
      const homeId = auth && auth.user ? auth.user.homeId : '';
      if (typeof barcodes.rememberBarcode === 'function') {
        for (let i = 0; i < foods.length; i++) {
          if (foods[i] && foods[i].barcode && items[i]) {
            barcodes.rememberBarcode(homeId, {
              code: foods[i].barcode,
              name: items[i].name,
              unit: items[i].unit,
              location: items[i].location,
              expiry: items[i].expiry,
            });
          }
        }
      }
      this.setFoods(null, { confirmed: false, status: '已将 ' + items.length + ' 项食材加入冰箱。' });
      wx.showToast({ title: '已入库' });
    });
  },
  field(e) { this.setData({ ['suggestion.' + e.currentTarget.dataset.field]: e.detail.value, confirmed: false }); },
  agreement(e) { this.setData({ confirmed: e.detail.value.includes('checked') }); },
  use() {
    if (!this.data.confirmed) { this.setData({ error: '请先对照包装确认识别结果。' }); return; }
    const auth = api.current(); if (!auth || !this.data.suggestion) return;
    const s = this.data.suggestion;
    const existing = wx.getStorageSync('add-draft-v2');
    let rows = existing && existing.uid === auth.user.id && existing.homeId === auth.user.homeId ? existing.rows : [];
    rows = rows.filter(row => (row.name || row.mediaId) && row.mediaId !== this.data.selected);
    if (rows.length >= 20) { this.setData({ error: '草稿已满 20 项，请先保存已有食材。' }); return; }
    // Existing item photos are for reference; only unbound photos can become new batches.
    const photo = this.data.items.find(i => i.id === this.data.selected);
    rows.push({ name: s.name, quantity: '1', unit: suggestedUnit(s.name), location: '冷藏', expiry: s.expiry, source: 'label', ...(photo && !photo.itemId ? { mediaId: photo.id } : {}) });
    wx.setStorageSync('add-draft-v2', { uid: auth.user.id, homeId: auth.user.homeId, rows });
    wx.redirectTo({ url: '/pages/add/add' });
  },
  remove(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({ title: '删除附件', content: '从家庭照片与视频中移除该附件？', success: r => {
      if (r.confirm) api.run(this, async () => { await api.call('media.remove', { id }); this.setData({ preview: null, suggestion: null }); await this.fetch(); });
    } });
  }
});
