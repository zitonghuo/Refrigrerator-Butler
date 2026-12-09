const PRICE_TOKEN = /^[¥￥]?[-+]?\d+(?:[.,]\d{2,3})?\s*元?$/;
const QTY_UNIT = /(?:^|\s)(\d+(?:[.,]\d{1,3})?)\s*(kg|g|斤|两|个|袋|盒|瓶|包|份|块|颗|根|条|只|箱|听|罐|支|把|件|枚|片|束|扎|千克|公斤|克|毫升|ml|升|l)\s*$/i;
const ECOMMERCE_SPEC_QTY = /^(.*?[\u3400-\u9fffA-Za-z])[\s(\[（【]*(?:约\s*)?\d+(?:[.,]\d{1,3})?\s*(?:kg|g|ml|l|斤|两|个|枚|粒|颗|根|片|块|克|毫升|升)\s*\/\s*(份|袋|盒|瓶|包|把|束|扎|箱|听|罐|桶|提|组|板|条|只|颗|根|个)[)\]）】]*\s*(?:[xX×*]\s*(\d+(?:[.,]\d{1,2})?))?\s*$/i;
const NON_FOOD_RE = /(?:购物袋|塑料袋|环保袋|手提袋|包装袋|打包袋|保温袋|冰袋|打包费|包装费|配送费|运费|跑腿费|准时宝|餐具|筷子|纸巾|抽纸|卷纸|湿巾|垃圾袋|洗洁精|洗衣液|除菌|拉绳|肥皂|香皂|洗发水|沐浴露|牙膏|牙刷|电池|保鲜膜|保鲜袋|充电线|会员卡|储值卡|优惠券|满减|代金券|意见反馈|发票开具|单价效量|单价数量|ticket|receipt|tax|subtotal|total|discount|payment|cash|change|edc|card|visa|master|debit|service charge)/i;
const CAMERA_WATERMARK_RE = /^(?:REDM[IL1]\b|XIAOMI\b|MI\s+\d|HUAWEI\b|HONOR\b|OPPO\b|VIVO\b|REALME\b|ONEPLUS\b|SAMSUNG\b|IPHONE\b|SHOT\s+ON\b|LEICA\b|ZEISS\b|HASSELBLAD\b)/i;
const REFUND_ONLY_RE = /^(?:已退款|已全额退款|退款成功|已退货)(?:\s*[¥￥]?\s*[-+]?\d+(?:[.,]\d{1,2})?)?$/;
const INLINE_MERGED_SKU_TAIL = /\s+\d{5,}\s+(?:[¥￥Y]?\d|\d+\.)[\s\S]*$/;
const INLINE_MERGED_PRICE_MULT_TAIL = /\s+[¥￥Y]\d+(?:[.,]\d{1,2})?\s*[xX×*]\s*\d+(?:[.,]\d{1,3})?(?:\s+[-+]?\d+(?:[.,]\d{1,2})?)*$/;
const DOUBLE_DOT_TAIL = /\s+\d+\.\d+\.\d[\d.\s]*$/;
const ORIG_PRICE_TAG = /\s*[(\[（【]?\s*(?:原价|原價|特价|促)[\d.,元]*\s*[)\]）】]?\s*$/;
const PRICING_UNIT_SUFFIX = /[.,，、。\s]*\/\s*(kg|g|斤|两|个|条|包|盒|袋|瓶|把|颗|根|份|板)\s*$/i;
const PAREN_UNIT_SUFFIX = /[(\[（【](包|盒|袋|瓶|把|颗|根|份|板|斤|条)[)\]）】]\s*$/;
const OCR_ML_TYPO = /(\d+(?:\.\d+)?)\s*m[l1I|](?=\s|$|[*xX×/(（\[,，。])/gi;

function normalizeUnit(unit) {
  const value = unit.trim().toLowerCase();
  if (value === '千克' || value === '公斤' || value === 'kg') return 'kg';
  if (value === '克' || value === 'g') return 'g';
  if (value === '毫升' || value === 'ml') return 'mL';
  if (value === '升' || value === 'l') return 'L';
  return unit.trim();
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
  const glued = !match[2].startsWith(' ');
  let quantity = Math.round(value * 1000) / 1000;
  let unit = qtyMatch[2] ? normalizeUnit(qtyMatch[2]) : null;
  if (!unit && /^\d+\.\d+\.\d/.test(tail)) return { name, quantity: null, unit: null };
  if (!unit && rawQty.split('.')[1]?.length === 3) {
    if (quantity >= 10) return { name, quantity: null, unit: null };
    unit = 'kg';
  }
  if (!unit && ((glued && quantity >= 50) || quantity > 99)) {
    return { name, quantity: null, unit: null };
  }
  return { name, quantity, unit };
}

function extractQtyAndUnit(text) {
  text = text
    .replace(INLINE_MERGED_SKU_TAIL, '')
    .replace(INLINE_MERGED_PRICE_MULT_TAIL, '')
    .replace(DOUBLE_DOT_TAIL, '')
    .trim();
  for (let i = 0; i < 3; i++) {
    const trimmed = text.replace(ORIG_PRICE_TAG, '').trim();
    if (trimmed === text || !trimmed) break;
    text = trimmed;
  }
  let pricingUnitHint = null;
  const pu = text.match(PRICING_UNIT_SUFFIX);
  if (pu && !ECOMMERCE_SPEC_QTY.test(stripTrailingPrices(text))) {
    const prefix = text.slice(0, pu.index).trim();
    if (prefix && !/\d\s*(?:g|kg|ml|l|枚|粒|个)$/i.test(prefix)) {
      pricingUnitHint = normalizeUnit(pu[1]);
      text = prefix;
    }
  }
  const parenU = text.match(PAREN_UNIT_SUFFIX);
  if (parenU && !pricingUnitHint) pricingUnitHint = normalizeUnit(parenU[1]);

  const stripped = stripTrailingPrices(text);
  const spec = stripped.match(ECOMMERCE_SPEC_QTY);
  if (spec) {
    const specName = spec[1].replace(/[.,。，(\[（【]+$/, '').trim();
    const specUnit = normalizeUnit(spec[2]);
    if (specName && spec[3]) {
      const val = Number(spec[3].replace(',', '.'));
      if (val > 0 && val <= 10000) {
        return { name: specName, quantity: Math.round(val * 1000) / 1000, unit: specUnit };
      }
    } else if (specName && stripped !== text.trim()) {
      return { name: specName, quantity: 1, unit: specUnit };
    }
  }
  const concatenated = splitNumericTail(text);
  if (concatenated) return { ...concatenated, unit: concatenated.unit || pricingUnitHint };
  let cleaned = stripped;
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
        if (value > 0 && value <= 99) quantity = Math.round(value * 1000) / 1000;
        cleaned = cleaned.slice(0, bare.index).trim();
      }
    }
  }
  return { name: cleaned.replace(/[.,。，、(\[（【]+$/, '').trim(), quantity, unit: unit || pricingUnitHint };
}

const STOP_LINE_RE = /^(?:合计|合計|总计|總計|小计|小計|应付|應付|应收|應收|实付|實付|件数|件數|购买商品数量|購買商品數量|售出商品数|售出商品數|售价商品数|售價商品數|商品数量|商品數量|数量合计|數量合計|数量\s*[:：]\s*\d|數量\s*[:：]\s*\d|金额总计|金額總計|总金额|總金額|优惠总计|優惠總計|优惠合计|優惠合計|原价|原價|现价|現價|总数|總數|消费合计|消費合計|为您节省|為您節省|共节省|正常额|特价额|商品总价|商品总额|订单总价|订单金额|实付金额|實付金額|实收金额|實收金額|实收人民币|共\s*\d+\s*件商品|支付方式|支付类型|找零|找回|回找|收款金额|收款总额|实收|實收|收\s*[:：]\s*(?:现金|微信|支付宝|银行卡)|[(（]含[)）]?\s*取整|意见反馈|发票开具|本小票为|此小票为|(?:total|subtotal|tax|discount|payment|cash|change|balance|amount|net|gross|service|bill|receipt|invoice|order|sub|1otal)\b)/i;
const TABLE_HEADER_RE = /(?:品名|商品名称|商品名稱|商品名|货号|貨號|数量|數量|单价|單價|金额|金額|单价\s*[xX×]\s*数量)/;
function isTableHeader(line) {
  return Boolean(line && !STOP_LINE_RE.test(line) && !/\d/.test(line) && TABLE_HEADER_RE.test(line));
}

const HEADER_OR_META_RE = /^(?:收银|收銀|时间|時間|食\s*時間|入座時間|消费时间|消費時間|日期|有效日期|门店|門店|店铺号|店鋪號|店号|工号|电话|電話|地址|机号|機號|机台号|会员|會員|APP会员|单号|單號|流水|检索号|微信|支付宝|支付寶|优惠|優惠|折扣|积分|積分|交易|订单|訂單|票号|商户|收款终端|付款状态|打印时间|操作店员|欢迎光临|歡迎光臨|谢谢惠顾|謝謝惠顧|全国客服|正價|正价|食品記錄|食品记录|顧客|顾客|職員|职员|經手人|经手人|净含量|淨含量|生产厂家|产地|营养成分|已完成|已送达|配送中|待收货|预计送达|收货地址|下单时间|支付时间|商家电话|联系商家|骑手|开发票|申请售后|再来一单|联系客服|客户联|cashier|server|table|date|time|phone|address|store|shop|member|point|promo|thank|welcome|edc|visa|master|debit|qty|quantity|item|price|unit price|no\b)/i;

function looksLikeProductLine(line) {
  if (!/[\u3400-\u9fffA-Za-z]/.test(line)) return false;
  if (CAMERA_WATERMARK_RE.test(line) || NON_FOOD_RE.test(line) || STOP_LINE_RE.test(line) || HEADER_OR_META_RE.test(line)) return false;
  if (isTableHeader(line)) return false;
  return /\d/.test(line) || /(?:kg|g|斤|两|个|袋|盒|瓶|包|份|块|颗|根|条|只|箱|听|罐|支|把|件|枚|片|束|扎)/i.test(line);
}

function parseFollowupQty(line) {
  const skuQty = line.match(/^(?:[A-Za-z0-9]{4,}\s+)?(?:[¥￥Y]?\d+(?:[.,]\d{1,2})?\s*)?[xX×*]\s*(\d+(?:[.,]\d{1,3})?)(?:\s+[-+]?\d+(?:[.,]\d{1,2})?)*$/i);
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
  const normalized = lines.map(raw => raw.normalize('NFKC').trim().replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '$1').replace(OCR_ML_TYPO, '$1mL'));
  const hasTableHeader = normalized.some(isTableHeader);
  const rows = [];
  let inTable = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = normalized[i];
    if (!line || CAMERA_WATERMARK_RE.test(line)) continue;
    if (line === '小计' || line === '小計') { if (rows.length) break; continue; }
    if (STOP_LINE_RE.test(line)) { if (rows.length || inTable) break; continue; }
    if (/(?:^|\b)(?:sub\s*total|total|tax|discount|payment|cash|change|balance|edc|card|visa|master|debit|tendered|amount\s*due|invoice|receipt)\b/i.test(line)) {
      if (rows.length) break;
      continue;
    }
    if (isTableHeader(line)) { inTable = true; continue; }
    if (hasTableHeader && !inTable) continue;
    if (!inTable && rows.length && REFUND_ONLY_RE.test(line)) { rows.pop(); continue; }
    if (HEADER_OR_META_RE.test(line)) continue;
    if (/(?:条码优惠|滿減|满减|立减|抵现|抵扣|抹零|积分|積分|会员卡号|會員卡號|已退款|退款成功|退款中|售后中|售后完成|无忧退|新人券|运费券|红包抵扣|首单立减|满\d+减\d+|^[(\[（【][^)\]）】]{1,12}[)\]）】]\s*[-+]?\d|電話\s*[:：]|电话\s*[:：]|QR\s*code|掃描|扫描|二維碼|二维码|開具發票|开具发票)/.test(line)) continue;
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
    const slashSku = line.match(/^(?:\d{1,2}\s*[.、)\]]\s*)?\d{4,}\s*\/\s*([\u3400-\u9fffA-Za-z].*)$/);
    const sku = slashSku ? null : line.match(/^((?:\d[\s.,:;'’〔〕?？-]*){4,})([\u3400-\u9fffA-Za-z].*)$/);
    const coded = Boolean(slashSku || sku);
    if (!coded && !inTable && !looksLikeProductLine(line)) continue;
    if (!coded && /^[^\u3400-\u9fffA-Za-z]*[?'’:]/.test(line)) continue;
    const candidateText = slashSku ? slashSku[1] : (sku ? sku[2] : line.replace(/^(?:\d{1,2}\s*[.、)\]]\s*|\d{1,2}\s+(?=[\u3400-\u9fff])|\d{1,2}(?=[\u3400-\u9fff]))/, '').trim());
    const parsed = extractQtyAndUnit(candidateText);
    const name = parsed.name;
    if (!/[\u3400-\u9fffA-Za-z]/.test(name) || name.length > 80 || /^[\d\s:.,?'-]+$/.test(name) || (name.length === 1 && /^[A-Za-z]$/.test(name))) continue;
    if (NON_FOOD_RE.test(name)) continue;
    rows.push({
      name,
      quantity: parsed.quantity,
      unit: parsed.unit || '个',
      unitChosen: true,
      preserveName: true,
      location: '冷藏',
      expiry: '',
      source: 'manual',
      receiptLine: raw.slice(0, 160),
    });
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
