'use strict';
// All client collection permissions must be read:false/write:false.
// Only this server-side adapter reads the collections.

const RETRYABLE_CODES = new Set([
  112, // MongoDB WriteConflict
  251, // NoSuchTransaction
  '112',
  '251',
  'DATABASE_TRANSACTION_CONFLICT',
  'TRANSACTION_CONFLICT',
  'DATABASE_TRANSACTION_FAIL',
  'RESOURCE_BUSY',
  'WriteConflict',
  'TransientTransactionError',
]);

const RETRYABLE_MSG_RE = /WriteConflict|TransientTransactionError|transaction.*conflict|conflict.*transaction|lock.?timeout|deadlock|aborted due to/i;

const BUSINESS_CODES = new Set([
  'UNAUTHENTICATED', 'FORBIDDEN', 'INVALID', 'NOT_FOUND', 'EXPIRED_REQUEST',
  'CONSENT_REQUIRED', 'RATE_LIMITED', 'KEY_CONFLICT', 'DAILY_LIMIT',
  'NO_HOME', 'ALREADY_HOME', 'INVALID_INVITE', 'LIMIT', 'TRANSFER_REQUIRED',
  'CONFLICT', 'REMINDER_SETUP', 'MEDIA_SETUP', 'VISION_SETUP', 'RATE_LIMIT',
]);

function isRetryableTxError(error) {
  if (!error || typeof error !== 'object') return false;
  if (error.public === true || BUSINESS_CODES.has(error.code)) return false;
  if (RETRYABLE_CODES.has(error.code) || RETRYABLE_CODES.has(error.errCode)) return true;
  if (Array.isArray(error.errorLabels) && error.errorLabels.includes('TransientTransactionError')) return true;
  const text = String(error.errMsg || error.message || '');
  return RETRYABLE_MSG_RE.test(text);
}

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

exports.isRetryableTxError = isRetryableTxError;

exports.createStore = (db, options = {}) => {
  const maxRetries = Number.isInteger(options.maxRetries) && options.maxRetries >= 0 ? options.maxRetries : 3;
  const baseDelayMs = Number.isFinite(options.baseDelayMs) && options.baseDelayMs >= 0 ? options.baseDelayMs : 40;
  const sleep = options.sleep || defaultSleep;
  const random = options.random || Math.random;

  return {
    async read(collection, id) {
      const result = await db.collection(collection).doc(id).get();
      // CloudBase returns either data: obj, data: [obj], or data: null depending on SDK call.
      if (Array.isArray(result?.data)) return result.data[0] || null;
      return result?.data || null;
    },
    async transaction(run) {
      for (let attempt = 0; ; attempt++) {
        try {
          return await db.runTransaction(async transaction => run({
            async get(collection, id) {
              const result = await transaction.collection(collection).doc(id).get();
              // CloudBase transactions return data:null for missing documents.
              return result.data || null;
            },
            async put(collection, id, value) {
              const data = { ...value }; delete data._id;
              await transaction.collection(collection).doc(id).set({ data });
            },
            async remove(collection, id) { await transaction.collection(collection).doc(id).remove(); }
          }));
        } catch (error) {
          if (attempt >= maxRetries || !isRetryableTxError(error)) throw error;
          const jitter = Math.round(random() * baseDelayMs);
          const delay = baseDelayMs * (1 << attempt) + jitter;
          if (delay > 0) await sleep(delay);
        }
      }
    }
  };
};
