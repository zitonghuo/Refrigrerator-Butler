const config = require('../config');
const demoMod = require('./demo');
const demo = demoMod && typeof demoMod.handle === 'function' ? demoMod : null;
const labels = { expired: '已过期', urgent: '今天到期', soon: '3 天内', week: '7 天内', fresh: '7 天以上', unknown: '日期待补' };
const SESSION_TTL_MS = 60000;
const UNDO_TTL_MS = 8000;
const SNAPSHOT_PREFIX = 'snapshot-cache-v1-';
const SESSION_MUTATING = new Set([
  'profile.update', 'home.create', 'home.join', 'home.leave',
  'home.rotate', 'home.removeMember', 'home.transfer', 'account.delete',
]);
const ACTION_LABELS = {
  'item.add': '添加食材',
  'item.update': '修改资料',
  'item.change': '更新库存',
  'shopping.add': '加入采购',
  'shopping.set': '更新采购状态',
  'shopping.remove': '删除采购项',
  'profile.update': '修改称呼',
  'home.create': '创建家庭',
  'home.join': '加入家庭',
  'home.leave': '退出家庭',
  'home.rotate': '刷新邀请码',
  'home.removeMember': '移除成员',
  'home.transfer': '转让管理权',
  'alias.set': '保存别名规则',
  'alias.remove': '删除别名规则',
  'reminder.subscribe': '开启微信提醒',
  'reminder.cancel': '关闭微信提醒',
  'account.delete': '注销账号',
};

function fail(code, message, extra) {
  const error = new Error(message);
  error.code = code;
  if (extra && typeof extra === 'object') {
    if (extra.latest !== undefined) error.latest = extra.latest;
    if (extra.lastEvent !== undefined) error.lastEvent = extra.lastEvent;
    if (Array.isArray(extra.conflictFields)) error.conflictFields = extra.conflictFields;
  }
  return error;
}
function todayKey(nowMs = Date.now()) {
  return new Date(nowMs + 8 * 3600000).toISOString().slice(0, 10);
}
async function call(action, data = {}, key) {
  if (demo && demo.isEnabled()) return demo.handle(action, data, key);
  if (!config.cloudEnv) throw fail('NOT_CONFIGURED', '云服务尚未部署，请开发者先配置云环境。');
  let response;
  try {
    response = await wx.cloud.callFunction({
      name: config.functionName,
      data: { action, data, ...(key ? { key } : {}) },
      config: { env: config.cloudEnv },
      ...(action === 'vision.recognize' ? { slow: true } : {})
    });
  } catch (error) {
    if (action === 'vision.recognize') {
      const code = String(error && error.errCode);
      const detail = /^-?\d{1,10}$/.test(code) ? '（微信错误码 ' + code + '）' : '';
      const diagnostic = String(error && (error.errMsg || error.message) || '');
      const reason = /too large|exceed.*size|payload.*limit/i.test(diagnostic) ? '照片请求过大'
        : /time.?out|timed out|超时/i.test(diagnostic) ? '识别请求超时' : '未收到识别结果';
      const trace = diagnostic.match(/\b(?:callId|requestId)\s*[:=]\s*([A-Za-z0-9.-]{6,80})/i);
      throw fail('NETWORK', reason + detail + '。' + (trace ? '排查编号 ' + trace[1] : '请稍后重试。'));
    }
    throw fail('NETWORK', '连接未完成，请检查网络后重试。已提交的操作会按原请求核对。');
  }
  const result = response.result;
  if (!result || !result.ok) {
    const err = result && result.error;
    throw fail(err ? err.code : 'INTERNAL', err ? err.message : '服务返回异常', err);
  }
  return result.data;
}
function session(value) {
  const g = getApp().globalData;
  g.session = value;
  g.sessionAt = value ? Date.now() : 0;
  if (value && value.user) wx.setStorageSync('last-user-v2', value.user.id);
}
function invalidateSession() {
  getApp().globalData.sessionAt = 0;
}
function current() { return getApp().globalData.session; }
function activeUid() {
  const auth = current();
  return auth && auth.user ? auth.user.id : (wx.getStorageSync('last-user-v2') || '');
}

// Offline/SWR snapshot cache scoped to (uid, homeId). Invite code is stripped before storage.
function sanitizeHomeForCache(home) {
  if (!home || typeof home !== 'object') return home;
  return { ...home, invite: '', inviteExpires: 0 };
}
function readCachedSnapshot() {
  const uid = activeUid();
  if (!uid) return null;
  const cached = wx.getStorageSync(SNAPSHOT_PREFIX + uid);
  if (!cached || cached.uid !== uid || !cached.data || typeof cached.data !== 'object') return null;
  const auth = current();
  const expectedHomeId = auth && auth.user ? auth.user.homeId : '';
  if (expectedHomeId && cached.homeId && cached.homeId !== expectedHomeId) return null;
  return cached;
}
function writeCachedSnapshot(data) {
  const uid = activeUid();
  if (!uid || !data || !data.home) return null;
  const savedAt = Date.now();
  const day = data.day || todayKey(savedAt);
  const entry = {
    uid,
    homeId: data.home.id || '',
    revision: Number.isInteger(data.revision) ? data.revision : -1,
    day,
    savedAt,
    data: {
      user: data.user || null,
      home: sanitizeHomeForCache(data.home),
      items: Array.isArray(data.items) ? data.items : [],
      shopping: Array.isArray(data.shopping) ? data.shopping : [],
      events: Array.isArray(data.events) ? data.events : [],
      revision: Number.isInteger(data.revision) ? data.revision : 0,
      day,
    },
  };
  try { wx.setStorageSync(SNAPSHOT_PREFIX + uid, entry); } catch { /* ignore storage quota errors */ }
  return entry;
}
async function fetchSnapshot(options = {}) {
  const force = Boolean(options && options.force);
  const cached = readCachedSnapshot();
  const canDiff = !force && cached && Number.isInteger(cached.revision) && cached.revision >= 0;
  const params = canDiff ? { sinceRevision: cached.revision, sinceDay: cached.day || todayKey() } : {};
  const res = await call('snapshot', params);
  if (res && res.unchanged && cached) {
    const merged = {
      ...cached.data,
      ...(res.user ? { user: res.user } : {}),
      ...(res.home ? { home: res.home } : {}),
      revision: Number.isInteger(res.revision) ? res.revision : cached.revision,
      day: res.day || cached.day || todayKey(),
    };
    const saved = writeCachedSnapshot(merged);
    if (res.user) session({ user: res.user, home: res.home || null });
    return { ...merged, _savedAt: saved ? saved.savedAt : Date.now(), _unchanged: true };
  }
  const saved = writeCachedSnapshot(res);
  if (res && res.user) session({ user: res.user, home: res.home || null });
  return { ...res, _savedAt: saved ? saved.savedAt : Date.now(), _unchanged: false };
}

// Persist the exact request before sending. Retrying after timeout/app restart
// reuses the same key and payload instead of creating a second inventory batch.
async function write(action, data) {
  const auth = current();
  if (!auth || !auth.user) throw fail('UNAUTHENTICATED', '请先登录');
  const storageKey = 'pending-v2-' + auth.user.id;
  let pending = wx.getStorageSync(storageKey);
  if (pending) {
    if (pending.action !== action || JSON.stringify(pending.data) !== JSON.stringify(data)) throw fail('PENDING', '还有一笔操作未确认，请先恢复或放弃该笔提交后再继续。');
  } else {
    pending = { action, data, key: Date.now() + '-' + Math.random().toString(36).slice(2) + '-' + Math.random().toString(36).slice(2) };
    wx.setStorageSync(storageKey, pending);
  }
  try {
    const result = await call(pending.action, pending.data, pending.key);
    wx.removeStorageSync(storageKey);
    if (SESSION_MUTATING.has(action)) invalidateSession();
    return result;
  } catch (error) {
    if (!['NETWORK', 'INTERNAL'].includes(error.code)) wx.removeStorageSync(storageKey);
    throw error;
  }
}
async function resume() {
  const auth = current(); const pending = auth && wx.getStorageSync('pending-v2-' + auth.user.id);
  if (!pending) return false;
  await write(pending.action, pending.data); return pending.action;
}
function hasPending() { const auth = current(); return !!(auth && wx.getStorageSync('pending-v2-' + auth.user.id)); }
function pendingInfo() {
  const uid = activeUid();
  if (!uid) return null;
  const pending = wx.getStorageSync('pending-v2-' + uid);
  if (!pending || !pending.action) return null;
  const issued = Number(String(pending.key || '').split('-')[0]);
  return {
    action: pending.action,
    label: ACTION_LABELS[pending.action] || '未确认操作',
    createdAt: Number.isFinite(issued) && issued > 0 ? issued : 0,
  };
}
function discardPending() {
  const uid = activeUid();
  if (!uid) return false;
  const key = 'pending-v2-' + uid;
  const existed = !!wx.getStorageSync(key);
  wx.removeStorageSync(key);
  return existed;
}

// Short-lived in-memory undo buffer shared across pages (e.g. detail navigateBack -> home/today).
function setUndo(entry) {
  const auth = current();
  if (!auth || !auth.user || !entry) return null;
  const record = {
    ...entry,
    uid: auth.user.id,
    homeId: auth.user.homeId || '',
    expiresAt: Date.now() + UNDO_TTL_MS,
  };
  getApp().globalData.lastUndo = record;
  return record;
}
function peekUndo() {
  const g = getApp().globalData;
  const record = g.lastUndo;
  if (!record) return null;
  const auth = current();
  const uid = auth && auth.user ? auth.user.id : activeUid();
  const homeId = auth && auth.user ? (auth.user.homeId || '') : '';
  if (Date.now() >= record.expiresAt || (uid && record.uid !== uid) || (homeId && record.homeId && record.homeId !== homeId)) {
    g.lastUndo = null;
    return null;
  }
  return record;
}
function clearUndo() {
  getApp().globalData.lastUndo = null;
}
async function performUndo(record) {
  if (!record) return false;
  try {
    if (record.mode === 'restore-partial') {
      await write('item.change', {
        id: record.id,
        version: record.nextVersion,
        kind: '盘点',
        quantity: record.prevQuantity,
      });
    } else if (record.mode === 'restore-items' && Array.isArray(record.items) && record.items.length) {
      for (let i = 0; i < record.items.length; i += 20) {
        await write('item.add', { items: record.items.slice(i, i + 20) });
      }
    } else {
      clearUndo();
      return false;
    }
    clearUndo();
    return true;
  } catch (error) {
    if (error && (error.code === 'CONFLICT' || error.code === 'NOT_FOUND')) clearUndo();
    throw error;
  }
}

function isDemo() {
  return Boolean(demo && demo.isEnabled());
}
function enterDemo(reset = false) {
  if (!demo) throw fail('NOT_CONFIGURED', '本地演示模块不可用。');
  wx.setStorageSync('consent-v2', config.policyVersion);
  const auth = demo.enable(reset);
  wx.removeStorageSync(SNAPSHOT_PREFIX + demo.DEMO_UID);
  wx.removeStorageSync('pending-v2-' + demo.DEMO_UID);
  wx.removeStorageSync('add-draft-v2');
  wx.removeStorageSync('reconcile-draft-v1');
  session(auth);
  clearUndo();
  return auth;
}
function resetDemo() {
  return enterDemo(true);
}
function exitDemo() {
  clearLocal();
  if (demo) demo.disable();
}
function demoSample(kind) {
  return demo && typeof demo.getVisionSample === 'function' ? demo.getVisionSample(kind) : null;
}
function demoTriggerReminder(nowMs) {
  return isDemo() && demo && typeof demo.triggerReminder === 'function' ? demo.triggerReminder(nowMs) : null;
}

function clearLocal() {
  const auth = current();
  const uid = auth ? auth.user.id : wx.getStorageSync('last-user-v2');
  if (uid) {
    wx.removeStorageSync('pending-v2-' + uid);
    wx.removeStorageSync(SNAPSHOT_PREFIX + uid);
  }
  if (demo && demo.isEnabled()) demo.disable();
  wx.removeStorageSync('last-user-v2');
  wx.removeStorageSync('consent-v2');
  wx.removeStorageSync('add-draft-v2');
  wx.removeStorageSync('reconcile-draft-v1');
  wx.removeStorageSync('recipe-exclude-v1');
  clearUndo();
  session(null);
}
async function ensure(home = true, options = {}) {
  if (wx.getStorageSync('consent-v2') !== config.policyVersion) { wx.reLaunch({ url: '/pages/login/login' }); return false; }
  const g = getApp().globalData;
  const uid = activeUid();
  const pending = uid && wx.getStorageSync('pending-v2-' + uid);
  const mustReconcileDelete = Boolean(pending && pending.action === 'account.delete');
  if (!options.force && !mustReconcileDelete && g.session && g.sessionAt && (Date.now() - g.sessionAt) < SESSION_TTL_MS) {
    if (home && !g.session.home) { wx.reLaunch({ url: '/pages/onboarding/onboarding' }); return false; }
    return g.session;
  }
  let value;
  try { value = await call('session'); }
  catch (error) {
    if (error.code === 'UNAUTHENTICATED' && mustReconcileDelete) {
      clearLocal(); wx.reLaunch({ url: '/pages/login/login' }); return false;
    }
    throw error;
  }
  session(value);
  if (home && !value.home) { wx.reLaunch({ url: '/pages/onboarding/onboarding' }); return false; }
  return value;
}
function decorate(item) { return { ...item, label: labels[item.band] || '日期待补' }; }
function message(page, error) {
  if (['UNAUTHENTICATED', 'CONSENT_REQUIRED'].includes(error.code)) { session(null); wx.reLaunch({ url: '/pages/login/login' }); }
  else if (error.code === 'NO_HOME') { invalidateSession(); wx.reLaunch({ url: '/pages/onboarding/onboarding' }); }
  else page.setData({ error: error.message });
}
async function load(page, callback, home = true, options = {}) {
  if (page.data.loading || page.data.busy) return;
  const seq = (page._loadSeq = (page._loadSeq || 0) + 1);
  page.setData({ loading: true, error: '' });
  try {
    const auth = await ensure(home, options);
    if (auth && page._loadSeq === seq) await callback(auth);
  } catch (error) {
    if (page._loadSeq === seq) {
      const transient = error && (error.code === 'NETWORK' || error.code === 'INTERNAL');
      if (transient && typeof options.onOffline === 'function' && options.onOffline(error) === true) {
        // Handled cleanly via cached offline snapshot.
      } else {
        message(page, error);
      }
    }
  } finally {
    if (page._loadSeq === seq) page.setData({ loading: false });
    wx.stopPullDownRefresh();
  }
}
async function run(page, callback) {
  if (page.data.busy || page.data.loading) return;
  page.setData({ busy: true, error: '' });
  try { await callback(); }
  catch (error) { message(page, error); }
  finally { page.setData({ busy: false }); }
}
module.exports = {
  call, write, resume, hasPending, pendingInfo, discardPending,
  session, invalidateSession, current, clearLocal, ensure,
  readCachedSnapshot, writeCachedSnapshot, fetchSnapshot,
  setUndo, peekUndo, clearUndo, performUndo,
  isDemo, enterDemo, resetDemo, exitDemo, demoSample, demoTriggerReminder,
  decorate, message, load, run,
  SESSION_TTL_MS, UNDO_TTL_MS,
};
