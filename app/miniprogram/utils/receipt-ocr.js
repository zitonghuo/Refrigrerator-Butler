const { prepareFood } = require('./food-units');

const PRICE_TOKEN = /^[¥￥]?[-+]?\d+(?:[.,]\d{2,3})?\s*元?$/;
const QTY_UNIT = /(?:^|\s)(\d+(?:[.,]\d{1,3})?)\s*(kg|g|斤|两|个|袋|盒|瓶|包|份|块|颗|根|条|只|箱|听|罐|支|把|件|枚|片|束|扎|千克|公斤|克|毫升|ml|升|l)\s*$/i;

function normalizeUnit(unit) {
  const value = unit.trim().toLowerCase();
  if (value === '千克' || value === '公斤' || value === 'kg') return 'kg';
  if (value === '克' || value === 'g') return 'g';
  if (value === '毫升' || value === 'ml') return 'ml';
  if (value === '升' || value === 'l') return 'L';
  return unit;
}

function stripTrailingPrices(text) {
  const parts = text.trim().split(/\s+/);
  while (parts.length >= 2 && PRICE_TOKEN.test(parts[parts.length - 1])) {
    const numeric = parts.filter(part => /\d/.test(part)).length;
    const decimals = (parts[parts.length - 1].match(/[.,](\d{2,3})/) || [])[1];
    if (numeric <= 1 && decimals?.length !== 2) break;
    parts.pop();
  }
  return parts.join(' ').trim();
}

function splitNumericTail(text) {
  if (/[\u3400-\u9fff]\d+(?:[.,]\d{1,2})?(?:g|ml|m1|l|克|毫升|升)(?:\*\d+)?$/i.test(text)) return null;
  const match = text.match(/^(.*?[\u3400-\u9fffA-Za-z])(\s*\d.*)$/);
  if (!match) return null;
  const name = match[1].trim().replace(/[\s]*[xX×*]\s*$/, '');
  const tail = match[2].trim();
  const numbers = tail.match(/\d+(?:[.,]\d{1,3})?/g) || [];
  const hasUnit = /^\d+(?:[.,]\d{1,3})?\s*(kg|g|斤|两|个|袋|盒|瓶|包|份|块|颗|根|条|只|箱|听|罐|支|把|件|枚|片|束|扎|千克|公斤|克|毫升|ml|升|l)/i.test(tail);
  if (numbers.length < 2 && !hasUnit) return null;
  const qtyMatch = tail.match(/^(\d+(?:[.,]\d{1,3})?)\s*(kg|g|斤|两|个|袋|盒|瓶|包|份|块|颗|根|条|只|箱|听|罐|支|把|件|枚|片|束|扎|千克|公斤|克|毫升|ml|升|l)?/i);
  if (!qtyMatch) return null;
  const rawQty = qtyMatch[1].replace(',', '.');
  const value = Number(rawQty);
  if (!(value > 0 && value <= 10000)) return null;
  let quantity = Math.round(value * 1000) / 1000;
  let unit = qtyMatch[2] ? normalizeUnit(qtyMatch[2]) : null;
  if (!unit && rawQty.split('.')[1]?.length === 3) {
    if (quantity >= 10) return { name, quantity: null, unit: null };
    unit = 'kg';
  }
  return { name, quantity, unit };
}

function extractQtyAndUnit(text) {
  const concatenated = splitNumericTail(text);
  if (concatenated) return concatenated;
  let cleaned = stripTrailingPrices(text);
  let quantity = null;
  let unit = null;
  const withUnit = cleaned.match(QTY_UNIT);
  if (withUnit) {
    const value = Number(withUnit[1].replace(',', '.'));
    if (value > 0 && value <= 10000) {
      quantity = Math.round(value * 1000) / 1000;
      unit = normalizeUnit(withUnit[2]);
    }
    cleaned = cleaned.slice(0, withUnit.index).trim();
  } else {
    const multiplier = cleaned.match(/(?:^|\s)[xX×*]\s*(\d+(?:\.\d{1,3})?)\s*$/)
      || cleaned.match(/(?:^|\s)(\d+(?:\.\d{1,3})?)\s*[xX×*]\s*$/);
    if (multiplier) {
      const value = Number(multiplier[1]);
      if (value > 0 && value <= 10000) quantity = Math.round(value * 1000) / 1000;
      cleaned = cleaned.slice(0, multiplier.index).trim();
    } else {
      const bare = cleaned.match(/(?:^|\s)(\d+(?:[.,]\d{1,3})?)\s*$/);
      if (bare) {
        const value = Number(bare[1].replace(',', '.'));
        if (value > 0 && value <= 10000) quantity = Math.round(value * 1000) / 1000;
        cleaned = cleaned.slice(0, bare.index).trim();
      }
    }
  }
  return { name: cleaned.replace(/[.,。，]+$/, '').trim(), quantity, unit };
}

function looksLikeProductLine(line) {
  if (!/[\u3400-\u9fffA-Za-z]/.test(line)) return false;
  if (/(?:购物袋|塑料袋|环保袋|手提袋|包装袋|打包费|包装费|配送费|餐具|筷子|纸巾|抽纸|卷纸|湿巾|垃圾袋|洗洁精|洗衣液|肥皂|香皂|洗发水|沐浴露|牙膏|牙刷|电池|保鲜膜|保鲜袋|会员卡|储值卡|优惠券|满减|代金券|ticket|receipt|tax|subtotal|total|discount|payment|cash|change|edc|card|visa|master|debit|service charge)/i.test(line)) return false;
  if (/^(?:合计|总计|小计|应付|实付|件数|支付方式|找零|收款金额|实收|实付金额|收银|时间|日期|门店|电话|地址|机号|会员|单号|流水|微信|支付宝|优惠|折扣|积分|交易|订单|票号|欢迎光临|谢谢惠顾|total|subtotal|tax|discount|payment|cash|change|balance|amount|net|gross|service|bill|receipt|invoice|order|cashier|server|table|date|time|phone|address|store|shop|member|point|promo|thank|welcome|edc|visa|master|debit|qty|quantity|item|price|unit price)/i.test(line)) return false;
  if (/(?:品名|商品名称|数量|单价|金额)/.test(line) && !/\d{4}/.test(line)) return false;
  return /\d/.test(line) || /(?:kg|g|斤|两|个|袋|盒|瓶|包|份|块|颗|根|条|只|箱|听|罐|支|把|件|枚|片|束|扎)/i.test(line);
}

function parseFollowupQty(line) {
  const skuQty = line.match(/^(?:[A-Za-z0-9]{4,}\s+)?(?:[¥￥]?\d+(?:[.,]\d{1,2})?\s*)?[xX×*]\s*(\d+(?:[.,]\d{1,3})?)(?:\s+[-+]?\d+(?:[.,]\d{1,2})?)*$/i);
  if (skuQty) {
    const raw = skuQty[1].replace(',', '.');
    const val = Number(raw);
    if (!(val > 0 && val <= 10000)) return null;
    return { quantity: Math.round(val * 1000) / 1000, unit: raw.split('.')[1]?.length === 3 ? 'kg' : null };
  }
  if (/^[-+]?\d+(?:[.,]\d{1,3})?(?:\s*(?:kg|g|斤|两|个|袋|盒|瓶|包|份|块|颗|根|条|只|箱|听|罐|支|把))?(?:\s+[-+]?\d+(?:[.,]\d{1,3})?){1,3}$/i.test(line)) {
    const m = line.match(/^(\d+(?:[.,]\d{1,3})?)\s*(kg|g|斤|两|个|袋|盒|瓶|包|份|块|颗|根|条|只|箱|听|罐|支|把)?/i);
    if (!m) return null;
    const raw = m[1].replace(',', '.');
    const val = Number(raw);
    if (!(val > 0 && val <= 10000)) return null;
    return { quantity: Math.round(val * 1000) / 1000, unit: m[2] ? normalizeUnit(m[2]) : raw.split('.')[1]?.length === 3 ? 'kg' : null };
  }
  return null;
}

// Keep the printed text beside the editable candidate. Never expand an uncertain word.
function receiptRows(lines) {
  const normalized = lines.map(raw => raw.normalize('NFKC').trim().replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '$1'));
  const hasTableHeader = normalized.some(line => /(?:品名|商品名称|数量|单价|金额|单价\s*[xX×]\s*数量)/.test(line) && !/\d{4}/.test(line));
  const rows = [];
  let inTable = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = normalized[i];
    if (!line) continue;
    if (rows.length && (line === '小计' || /^(?:合计|总计|小计|应付|实付|件数|购买商品数量|商品数量|数量合计|金额总计|优惠总计|原价|现价|总数|消费合计|支付方式|支付类型|找零|收款金额|实收|实付金额|本小票为|(?:total|subtotal|tax|discount|payment|cash|change|balance|amount|net|gross|service|bill|receipt|invoice|order|sub|1otal)\b)/i.test(line))) break;
    if (/(?:^|\b)(?:sub\s*total|total|tax|discount|payment|cash|change|balance|edc|card|visa|master|debit|tendered|amount\s*due|invoice|receipt)\b/i.test(line)) {
      if (rows.length) break;
      continue;
    }
    if (/(?:品名|商品名称|数量|单价|金额|单价\s*[xX×]\s*数量)/.test(line) && !/\d{4}/.test(line)) { inTable = true; continue; }
    if (hasTableHeader && !inTable) continue;
    if (/^(?:收银|时间|消费时间|日期|门店|店铺号|电话|地址|机号|会员|优惠|折扣|积分|单号|流水|微信|支付宝|交易|订单|票号|欢迎光临|谢谢惠顾|全国客服|cashier|server|table|date|time|phone|address|store|shop|member|point|promo|thank|welcome|edc|visa|master|debit|qty|quantity|item|price|unit price|no\b)/i.test(line)) continue;
    if (/(?:条码优惠|满减|立减|抵现|抹零|积分|会员卡号|^[(\[（【][^)\]）】]{1,12}[)\]）】]\s*[-+]?\d)/.test(line)) continue;
    if (rows.length && rows[rows.length - 1].quantity == null) {
      const followup = parseFollowupQty(line);
      if (followup) {
        rows[rows.length - 1].quantity = followup.quantity;
        if (followup.unit) rows[rows.length - 1].unit = followup.unit;
        rows[rows.length - 1].receiptLine = (rows[rows.length - 1].receiptLine + ' | ' + raw).slice(0, 160);
        continue;
      }
    }
    if (/^\s*(?:\d+(?:\.\d+)?\s*[xX×]\s*(?:@|\d|items?)(?:\s+[\d.,]+)?|[\d\s.,@xX×:()\-]+)\s*$/i.test(line)) continue;
    if (/^[A-Za-z0-9]{6,}(?:\s+(?:--+|[¥￥]?\d+(?:[.,]\d{1,2})?)){1,3}$/.test(line) || /^[\d\s.,:\-]*[A-Za-z]?[\d\s.,:\-]{6,}(?:\s+[-+]?\d+(?:[.,]\d{1,3})?)*$/.test(line)) continue;
    // OCR may insert punctuation or spaces inside a SKU. Only strip a numeric
    // prefix when it contains enough digits to be an item code.
    const sku = line.match(/^((?:\d[\s.,:;'’〔〕?？-]*){4,})([\u3400-\u9fffA-Za-z].*)$/);
    const coded = Boolean(sku);
    if (!coded && !inTable && !looksLikeProductLine(line)) continue;
    if (!coded && /^[^\u3400-\u9fffA-Za-z]*[?'’:]/.test(line)) continue;
    const candidateText = coded ? sku[2] : line.replace(/^(?:\d{1,2}\s*[.、)\]]\s*|\d{1,2}\s+(?=[\u3400-\u9fff])|\d{1,2}(?=[\u3400-\u9fff]))/, '').trim();
    const parsed = extractQtyAndUnit(candidateText);
    const name = parsed.name;
    if (!/[\u3400-\u9fffA-Za-z]/.test(name) || name.length > 80 || /^[\d\s:.,?'-]+$/.test(name) || (name.length === 1 && /^[A-Za-z]$/.test(name))) continue;
    if (/(?:购物袋|塑料袋|环保袋|手提袋|包装袋|打包费|包装费|配送费|餐具|筷子|纸巾|抽纸|卷纸|湿巾|垃圾袋|洗洁精|洗衣液|肥皂|香皂|洗发水|沐浴露|牙膏|牙刷|电池|保鲜膜|保鲜袋|会员卡|储值卡|优惠券|满减|代金券|ticket|receipt|tax|subtotal|total|discount|payment|cash|change|edc|card|visa|master|debit|service charge)/i.test(name)) continue;
    rows.push({ ...prepareFood({ name, quantity: parsed.quantity, unit: parsed.unit, location: '冷藏', expiry: '', source: 'manual' }), receiptLine: raw.slice(0,160) });
    if (rows.length === 20) break;
  }
  return rows;
}

async function recognizeReceipt(path) {
  if (typeof wx.createVKSession !== 'function' || typeof wx.createOffscreenCanvas !== 'function') {
    throw Error('OCR unavailable');
  }
  const canvas = wx.createOffscreenCanvas({ type: '2d', width: 1, height: 1 });
  const img = canvas.createImage();
  await new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(Error('Image decode timeout')), 4000);
    img.onload = () => { clearTimeout(timer); resolve(); };
    img.onerror = err => { clearTimeout(timer); reject(err); };
    img.src = path;
  });
  const scale = Math.min(1.5, 2200/Math.max(img.width,img.height));
  const width = canvas.width = Math.max(1,Math.round(img.width*scale));
  const height = canvas.height = Math.max(1,Math.round(img.height*scale));
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img,0,0,width,height);
  const pixels = ctx.getImageData(0,0,width,height).data;
  const gl = wx.createOffscreenCanvas({type:'webgl',width:1,height:1}).getContext('webgl');
  const session = wx.createVKSession({version:'v1',track:{OCR:{mode:2}},gl});
  return new Promise((resolve,reject) => {
    let done = false;
    const finish = (error,rows) => {
      if(done)return;
      done=true; clearTimeout(timer);
      try { session.stop(); } catch {}
      try { session.destroy(); } catch {}
      if(error)reject(error); else resolve(rows);
    };
    const timer = setTimeout(()=>finish(Error('OCR timeout')),12000);
    session.start(err=>{
      if(done)return;
      if(err)return finish(Error('OCR unavailable'));
      try {
        session.on('updateAnchors',anchors=>{
          if(done)return;
          try {
            const text=anchors.map(a=>a.text || '').filter(Boolean);
            const lines = text.join('\n').split(/\r?\n/);
            finish(null,receiptRows(lines));
          } catch(error){finish(error);}
        });
        session.runOCR({frameBuffer:pixels.buffer,width,height});
      } catch(error){finish(error);}
    });
  });
}
module.exports = { recognizeReceipt, receiptRows };
