// Only explicit printed expiry labels populate `expiry`.
// Never turn a production date or arbitrary number into `expiry`.
// When both a unique production date and unique shelf life exist, emit a separate
// deterministic `estimatedExpiry` + `expiryBasis` suggestion for explicit user confirmation.

const NAME_LABEL_RE = /^(?:产品名称|食品名称|商品名称|品名)\s*[:：]\s*(.*)$/;
const PROD_LABEL_RE = /(?:生产日期|制造日期|\b(?:MFG|PRD|PROD)\b)/i;
const EXP_LABEL_RE = /(?:有效期至|保质期至|到期日期|到期日|此日期前最佳|此日期前食用|赏味期限|\b(?:EXP|BBE)\b|BEST\s*BEFORE)/i;
const SHELF_LABEL_RE = /(?:保质期|保存期|有效期(?!至))/;
const SHELF_VALUE_RE = /(?:保质期|保存期|有效期(?!至))\s*[:：]?\s*(\d{1,4})\s*(天|日|周|星期|个月|月|年)/;
const STANDALONE_SHELF_RE = /^\s*(\d{1,4})\s*(天|日|周|星期|个月|月|年)\s*$/;
const ANY_HEADER_RE = /^(?:产品名称|食品名称|商品名称|品名|生产日期|制造日期|有效期至|保质期至|到期日期|到期日|此日期前最佳|此日期前食用|赏味期限|保质期|保存期|有效期|配料|净含量|贮存|储存|产地|生产者|MFG|PRD|PROD|EXP|BBE|BEST\s*BEFORE)\b/i;

function validIso(y, m, d) {
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  if (!Number.isInteger(year) || year < 2000 || year > 2099) return '';
  if (!Number.isInteger(month) || month < 1 || month > 12) return '';
  if (!Number.isInteger(day) || day < 1 || day > 31) return '';
  const iso = String(year) + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
  const stamp = new Date(iso + 'T00:00:00Z');
  return !Number.isNaN(stamp.getTime()) && stamp.toISOString().slice(0, 10) === iso ? iso : '';
}

function dateIn(value, allowShortYear = false) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const text = value.normalize('NFKC');
  const sep = text.match(/(20\d{2})\s*[年./\-]\s*(\d{1,2})\s*[月./\-]\s*(\d{1,2})\s*日?/);
  if (sep) return validIso(sep[1], sep[2], sep[3]);
  const spaced = text.match(/(?:^|[^\d])(20\d{2})\s+(\d{1,2})\s+(\d{1,2})(?:$|[^\d])/);
  if (spaced) return validIso(spaced[1], spaced[2], spaced[3]);
  const compact = text.match(/(?:^|[^\d])(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:$|[^\d])/);
  if (compact) return validIso(compact[1], compact[2], compact[3]);
  if (allowShortYear) {
    const shortSep = text.match(/(?:^|[^\d])(\d{2})\s*[./\-]\s*(\d{1,2})\s*[./\-]\s*(\d{1,2})(?:$|[^\d])/);
    if (shortSep) return validIso(2000 + Number(shortSep[1]), shortSep[2], shortSep[3]);
  }
  return '';
}

function addShelfLife(productionIso, shelfLife) {
  if (!productionIso || !shelfLife) return '';
  const m = String(shelfLife).match(/^(\d{1,4})\s*(天|日|周|星期|个月|月|年)$/);
  if (!m) return '';
  const amount = Number(m[1]);
  const unit = m[2];
  if (!Number.isInteger(amount) || amount <= 0) return '';
  const parts = productionIso.split('-').map(Number);
  if (parts.length !== 3) return '';
  const [year, month, day] = parts;
  if (unit === '天' || unit === '日') {
    if (amount > 3650) return '';
    const d = new Date(Date.UTC(year, month - 1, day + amount));
    return d.toISOString().slice(0, 10);
  }
  if (unit === '周' || unit === '星期') {
    if (amount > 520) return '';
    const d = new Date(Date.UTC(year, month - 1, day + amount * 7));
    return d.toISOString().slice(0, 10);
  }
  if (unit === '个月' || unit === '月') {
    if (amount > 120) return '';
    const totalMonths = (year * 12 + (month - 1)) + amount;
    const ny = Math.floor(totalMonths / 12);
    const nm = totalMonths % 12;
    const maxDay = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
    return validIso(ny, nm + 1, Math.min(day, maxDay));
  }
  if (unit === '年') {
    if (amount > 10) return '';
    const ny = year + amount;
    const maxDay = new Date(Date.UTC(ny, month, 0)).getUTCDate();
    return validIso(ny, month, Math.min(day, maxDay));
  }
  return '';
}

function parseLabel(rawLines) {
  const lines = Array.isArray(rawLines) ? rawLines.map(x => String(x || '')) : [];
  const trimmed = lines.map(line => line.normalize('NFKC').trim());
  const result = {
    name: '',
    production: '',
    shelfLife: '',
    expiry: '',
    estimatedExpiry: '',
    expiryBasis: '',
    text: lines.join('\n'),
  };
  const unique = values => [...new Set(values.filter(Boolean))];
  const names = [];
  const production = [];
  const expiry = [];
  const shelf = [];

  const nextValueLine = idx => {
    const next = trimmed[idx + 1];
    if (!next || ANY_HEADER_RE.test(next)) return '';
    return next;
  };

  for (let i = 0; i < trimmed.length; i++) {
    const line = trimmed[i];
    if (!line) continue;

    const nameMatch = line.match(NAME_LABEL_RE);
    if (nameMatch) {
      const inline = nameMatch[1].trim();
      const chosen = inline || nextValueLine(i);
      if (chosen && chosen.length <= 80) names.push(chosen);
    }

    if (PROD_LABEL_RE.test(line)) {
      const hit = dateIn(line, true) || dateIn(nextValueLine(i), true);
      if (hit) production.push(hit);
    }

    if (EXP_LABEL_RE.test(line)) {
      const hit = dateIn(line, true) || dateIn(nextValueLine(i), true);
      if (hit) expiry.push(hit);
    }

    const lifeInline = line.match(SHELF_VALUE_RE);
    if (lifeInline) {
      shelf.push(lifeInline[1] + lifeInline[2]);
    } else if (SHELF_LABEL_RE.test(line)) {
      const nextLife = nextValueLine(i).match(STANDALONE_SHELF_RE);
      if (nextLife) shelf.push(nextLife[1] + nextLife[2]);
    }
  }

  for (const [key, values] of Object.entries({ name: names, production, expiry, shelfLife: shelf })) {
    const candidates = unique(values);
    if (candidates.length === 1) result[key] = candidates[0];
  }

  if (!result.expiry && result.production && result.shelfLife) {
    const derived = addShelfLife(result.production, result.shelfLife);
    if (derived) {
      result.estimatedExpiry = derived;
      result.expiryBasis = result.production + ' + ' + result.shelfLife;
    }
  }
  return result;
}

parseLabel.dateIn = dateIn;
parseLabel.addShelfLife = addShelfLife;
module.exports = parseLabel;
