"""Chinese shopping receipt preprocessing, line clustering, and structured parsing."""
from __future__ import annotations

import math
import re
import unicodedata
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageOps


MAX_RECEIPT_ITEMS = 20
MAX_SLICE_HEIGHT = 1400
SLICE_OVERLAP = 180
TARGET_WIDTH_MAX = 1280

STOP_LINE_RE = re.compile(
    r"^(?:合计|总计|小计|应付|实付|件数|购买商品数量|商品数量|数量合计|金额总计|优惠总计|原价|现价|总数|消费合计|"
    r"支付方式|支付类型|找零|收款金额|实收|实付金额|本小票为|"
    r"(?:total|subtotal|tax|discount|payment|cash|change|balance|amount|net|gross|service|bill|receipt|invoice|order|sub|1otal)\b)",
    re.IGNORECASE,
)
FOOTER_ANY_RE = re.compile(
    r"(?:^|\b)(?:sub\s*total|total|tax|discount|payment|cash|change|balance|edc|card|visa|master|debit|tendered|amount\s*due|invoice|receipt)\b",
    re.IGNORECASE,
)
PROMO_OR_NOTE_RE = re.compile(
    r"(?:条码优惠|满减|立减|抵现|抹零|积分|会员卡号|少冰|去冰|正常冰|微糖|半糖|全糖|七分甜|7分甜|更好喝|^[(\[（【][^)\]）】]{1,12}[)\]）】]\s*[-+]?\d)"
)
COUNT_LINE_RE = re.compile(
    r"^\s*(?:\d+(?:\.\d+)?\s*[xX×]\s*(?:@|\d|items?)(?:\s+[\d.,]+)?|[\d\s.,@xX×:()\-]+)\s*$",
    re.IGNORECASE,
)
HEADER_OR_META_RE = re.compile(
    r"^(?:收银|时间|消费时间|日期|门店|店铺号|电话|地址|机号|会员|单号|流水|微信|支付宝|优惠|折扣|积分|交易|订单|票号|欢迎光临|谢谢惠顾|全国客服|"
    r"cashier|server|table|date|time|phone|address|store|shop|member|point|promo|thank|welcome|no\b|edc\b|visa|master|debit|"
    r"qty|quantity|item|price|unit price|subtotal|tax|discount|total|cash|change|payment|balance|amount)",
    re.IGNORECASE,
)
TABLE_HEADER_RE = re.compile(r"(?:品名|商品名称|货号|数量|单价|金额|单价\s*[xX×]\s*数量)")
SKU_PREFIX_RE = re.compile(r"^((?:\d[\s.,:;'’〔〕?？-]*){4,})([\u3400-\u9fffA-Za-z].*)$")
ITEM_INDEX_PREFIX_RE = re.compile(r"^(?:\d{1,2}\s*[.、)\]]\s*|\d{1,2}\s+(?=[\u3400-\u9fff])|\d{1,2}(?=[\u3400-\u9fff]))")
BARCODE_NOISE_RE = re.compile(r"^[\d\s.,:\-]*[A-Za-z]?[\d\s.,:\-]{6,}(?:\s+[-+]?\d+(?:[.,]\d{1,3})?)*$")
PURE_NUMERIC_ROW_RE = re.compile(
    r"^[-+]?\d+(?:[.,]\d{1,3})?(?:\s*(?:kg|g|斤|两|个|袋|盒|瓶|包|份|块|颗|根|条|只|箱|听|罐|支|把))?(?:\s+[-+]?\d+(?:[.,]\d{1,3})?){1,3}$",
    re.IGNORECASE,
)
SKU_QTY_FOLLOWUP_RE = re.compile(
    r"^(?:[A-Za-z0-9]{4,}\s+)?(?:[¥￥]?\d+(?:[.,]\d{1,2})?\s*)?[xX×*]\s*(\d+(?:[.,]\d{1,3})?)(?:\s+[-+]?\d+(?:[.,]\d{1,2})?)*$",
    re.IGNORECASE,
)
SKU_PRICE_ONLY_RE = re.compile(r"^[A-Za-z0-9]{6,}(?:\s+(?:--+|[¥￥]?\d+(?:[.,]\d{1,2})?)){1,3}$")
PRICE_TOKEN_RE = re.compile(r"^[¥￥]?[-+]?\d+(?:[.,]\d{2,3})?\s*元?$")
TRAILING_QTY_UNIT_RE = re.compile(
    r"(?:^|\s)(\d+(?:[.,]\d{1,3})?)\s*(kg|g|斤|两|个|袋|盒|瓶|包|份|块|颗|根|条|只|箱|听|罐|支|把|件|枚|片|束|扎|千克|公斤|克|毫升|ml|升|l)\s*$",
    re.IGNORECASE,
)
MULTIPLIER_RE = re.compile(r"(?:^|\s)[xX×*]\s*(\d+(?:\.\d{1,3})?)\s*$")
SUFFIX_MULTIPLIER_RE = re.compile(r"(?:^|\s)(\d+(?:\.\d{1,3})?)\s*[xX×*]\s*$")

NON_FOOD_TERMS = (
    "购物袋", "塑料袋", "环保袋", "手提袋", "包装袋", "打包费", "包装费", "配送费",
    "餐具", "筷子", "纸巾", "抽纸", "卷纸", "湿巾", "垃圾袋", "洗洁精", "洗衣液",
    "肥皂", "香皂", "洗发水", "沐浴露", "牙膏", "牙刷", "电池", "保鲜膜", "保鲜袋",
    "会员卡", "储值卡", "优惠券", "满减", "代金券",
    "ticket", "receipt", "tax", "subtotal", "total", "discount", "payment", "cash",
    "change", "edc", "card", "visa", "master", "debit", "service charge",
)

STORAGE_RULES = [
    ("冷冻", ("速冻", "冷冻", "水饺", "饺子", "汤圆", "馄饨", "冰淇淋", "雪糕", "冷饮", "丸子", "虾仁", "牛排", "鸡翅", "鸡胸", "猪肉", "牛肉", "羊肉", "排骨", "五花肉", "肉馅", "鱼块")),
    ("常温", ("大米", "面粉", "挂面", "面条", "方便面", "食用油", "酱油", "生抽", "老抽", "醋", "料酒", "白糖", "食盐", "土豆", "红薯", "洋葱", "大蒜", "生姜", "干货", "木耳", "香菇干", "饼干", "面包")),
]

UNIT_RULES = [
    ("盒", ("豆腐", "盒装", "草莓", "蓝莓", "酸奶", "布丁")),
    ("袋", ("牛奶", "豆浆", "大米", "面粉", "挂面", "水饺", "饺子", "汤圆", "青豆", "豌豆", "速冻")),
    ("瓶", ("酱油", "生抽", "老抽", "醋", "料酒", "食用油", "饮料", "果汁", "可乐", "矿泉水", "啤酒")),
    ("把", ("青菜", "菠菜", "生菜", "油菜", "油菜苔", "小白菜", "韭菜", "香菜", "小葱", "空心菜", "芹菜")),
    ("根", ("黄瓜", "胡萝卜", "萝卜", "玉米", "丝瓜", "苦瓜", "山药", "香蕉", "香肠", "火腿肠")),
    ("颗", ("大蒜", "白菜", "大白菜", "卷心菜", "包菜", "花椰菜", "西兰花")),
    ("块", ("生姜", "姜", "牛排", "黄油", "奶酪")),
    ("kg", ("猪肉", "牛肉", "羊肉", "排骨", "五花肉", "肉馅", "鸡胸", "鱼")),
]


def suggest_unit(name: str) -> str:
    for unit, keywords in UNIT_RULES:
        if any(keyword in name for keyword in keywords):
            return unit
    return "个"


def suggest_location(name: str) -> str:
    for location, keywords in STORAGE_RULES:
        if any(keyword in name for keyword in keywords):
            return location
    return "冷藏"


def _estimate_skew_angle(gray: np.ndarray) -> float:
    """Estimate small document skew angle in degrees within [-15, 15]."""
    blur = cv2.GaussianBlur(gray, (5, 5), 0)
    _, thresh = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (15, 3))
    dilated = cv2.dilate(thresh, kernel, iterations=1)
    coords = np.column_stack(np.where(dilated > 0))
    if len(coords) < 200:
        return 0.0
    rect = cv2.minAreaRect(coords[:, ::-1].astype(np.float32))
    angle = rect[-1]
    if angle < -45:
        angle += 90.0
    elif angle > 45:
        angle -= 90.0
    if abs(angle) < 1.2 or abs(angle) > 15.0:
        return 0.0
    return float(angle)


def _rotate_rgb(rgb: np.ndarray, angle: float) -> np.ndarray:
    h, w = rgb.shape[:2]
    center = (w / 2.0, h / 2.0)
    mat = cv2.getRotationMatrix2D(center, angle, 1.0)
    cos = abs(mat[0, 0])
    sin = abs(mat[0, 1])
    new_w = int(math.ceil(h * sin + w * cos))
    new_h = int(math.ceil(h * cos + w * sin))
    mat[0, 2] += new_w / 2.0 - center[0]
    mat[1, 2] += new_h / 2.0 - center[1]
    return cv2.warpAffine(rgb, mat, (new_w, new_h), flags=cv2.INTER_CUBIC, borderValue=(255, 255, 255))


def _enhance_contrast(rgb: np.ndarray) -> np.ndarray:
    lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB)
    l_chan, a_chan, b_chan = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    l_enhanced = clahe.apply(l_chan)
    merged = cv2.merge((l_enhanced, a_chan, b_chan))
    return cv2.cvtColor(merged, cv2.COLOR_LAB2RGB)


def prepare_receipt_slices(source: Image.Image, enhance: bool = True) -> list[tuple[int, np.ndarray]]:
    """Preprocess receipt image while preserving width and slicing tall strips."""
    image = ImageOps.exif_transpose(source).convert("RGB")
    w, h = image.size
    if w > TARGET_WIDTH_MAX:
        scale = TARGET_WIDTH_MAX / float(w)
        image = image.resize((TARGET_WIDTH_MAX, max(1, int(round(h * scale)))), Image.Resampling.LANCZOS)

    rgb = np.asarray(image)
    if enhance:
        gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
        angle = _estimate_skew_angle(gray)
        if angle != 0.0:
            rgb = _rotate_rgb(rgb, angle)
        rgb = _enhance_contrast(rgb)

    h, w = rgb.shape[:2]
    if h <= MAX_SLICE_HEIGHT or h / max(1, w) <= 2.4:
        return [(0, rgb)]

    slices: list[tuple[int, np.ndarray]] = []
    step = MAX_SLICE_HEIGHT - SLICE_OVERLAP
    y = 0
    while y < h:
        y_end = min(h, y + MAX_SLICE_HEIGHT)
        slices.append((y, rgb[y:y_end]))
        if y_end >= h:
            break
        y += step
    return slices


def _box_metrics(box: Any) -> tuple[float, float, float, float, float]:
    pts = np.asarray(box, dtype=np.float32).reshape(-1, 2)
    x_min = float(pts[:, 0].min())
    x_max = float(pts[:, 0].max())
    y_min = float(pts[:, 1].min())
    y_max = float(pts[:, 1].max())
    return x_min, y_min, x_max, y_max, max(1.0, y_max - y_min)


def cluster_boxes_to_lines(
    detections: list[tuple[Any, str, float]],
    min_score: float = 0.55,
    max_lines: int = 120,
) -> list[str]:
    """Deduplicate sliced detections and cluster boxes into physical left-to-right rows."""
    items: list[dict[str, Any]] = []
    for box, raw_text, score in detections:
        if float(score) < min_score:
            continue
        text = str(raw_text).strip()
        if not text:
            continue
        x1, y1, x2, y2, height = _box_metrics(box)
        items.append({
            "x1": x1,
            "y1": y1,
            "x2": x2,
            "y2": y2,
            "yc": 0.5 * (y1 + y2),
            "h": height,
            "text": text,
            "score": float(score),
        })

    if not items:
        return []

    # Deduplicate overlapping slice boxes (similar y-center and overlapping x-range).
    items.sort(key=lambda it: -it["score"])
    deduped: list[dict[str, Any]] = []
    for item in items:
        duplicate = False
        for kept in deduped:
            if abs(item["yc"] - kept["yc"]) <= 0.5 * min(item["h"], kept["h"]):
                inter_x = max(0.0, min(item["x2"], kept["x2"]) - max(item["x1"], kept["x1"]))
                min_w = max(1.0, min(item["x2"] - item["x1"], kept["x2"] - kept["x1"]))
                if inter_x / min_w >= 0.6:
                    duplicate = True
                    break
        if not duplicate:
            deduped.append(item)

    deduped.sort(key=lambda it: (it["yc"], it["x1"]))
    median_h = float(np.median([it["h"] for it in deduped]))
    y_tol = max(8.0, 0.55 * median_h)

    rows: list[list[dict[str, Any]]] = []
    for item in deduped:
        placed = False
        for row in reversed(rows):
            row_yc = sum(cell["yc"] for cell in row) / len(row)
            if abs(item["yc"] - row_yc) <= y_tol:
                row.append(item)
                placed = True
                break
        if not placed:
            rows.append([item])

    lines: list[str] = []
    for row in rows:
        row.sort(key=lambda cell: cell["x1"])
        parts: list[str] = []
        for idx, cell in enumerate(row):
            if idx > 0:
                gap = cell["x1"] - row[idx - 1]["x2"]
                prev_text = row[idx - 1]["text"]
                # Always separate numeric columns, even when OCR boxes touch.
                if gap > 0.35 * median_h or re.search(r"\d$", prev_text) or re.match(r"^\d", cell["text"]):
                    parts.append(" ")
            parts.append(cell["text"])
        joined = "".join(parts).strip()
        if joined:
            lines.append(joined[:200])
        if len(lines) >= max_lines:
            break
    return lines


def _normalize_line(raw: str) -> str:
    text = unicodedata.normalize("NFKC", raw).strip()
    return re.sub(r"([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])", r"\1", text)


def _is_non_food(name: str) -> bool:
    lowered = name.lower()
    return any(term in lowered for term in NON_FOOD_TERMS)


def _normalize_unit(raw: str) -> str:
    value = raw.strip().lower()
    if value in {"千克", "公斤", "kg"}:
        return "kg"
    if value in {"克", "g"}:
        return "g"
    if value in {"毫升", "ml"}:
        return "ml"
    if value in {"升", "l"}:
        return "L"
    return raw.strip()


def _strip_trailing_prices(text: str) -> str:
    """Drop receipt price columns without dropping the quantity column.

    Examples:
      "土豆 0.500kg 5.00 2.50" -> "土豆 0.500kg"
      "西红柿 2 3.50 7.00"     -> "西红柿 2"
      "牛奶 12.80"            -> "牛奶"
    """
    parts = text.split()
    while len(parts) >= 2 and PRICE_TOKEN_RE.match(parts[-1]):
        numeric = sum(1 for part in parts if re.search(r"\d", part))
        cents = re.search(r"[.,](\d{2,3})", parts[-1])
        if numeric <= 1 and not (cents and len(cents.group(1)) == 2):
            break
        parts.pop()
    return " ".join(parts).strip()


def _split_numeric_tail(text: str) -> tuple[str, float | None, str | None] | None:
    """Split OCR-concatenated product columns such as '莲藕0.3784.761.80'.

    Do NOT split package net-weight specs glued onto a name with no trailing
    price columns (e.g. '豆腐花280g', '水饺600g', '鲜牛奶946ml', '牛乳200ml*3').
    """
    if re.search(r"[\u3400-\u9fff]\d+(?:[.,]\d{1,2})?(?:g|ml|m1|l|克|毫升|升)(?:\*\d+)?$", text, re.IGNORECASE):
        return None
    match = re.match(r"^(.*?[\u3400-\u9fffA-Za-z])(\s*\d.*)$", text)
    if not match:
        return None
    name, tail = match.group(1).strip().rstrip("xX×*").strip(), match.group(2).strip()
    numeric = re.findall(r"\d+(?:[.,]\d{1,3})?", tail)
    has_unit = re.search(
        r"^\d+(?:[.,]\d{1,3})?\s*(?:kg|g|斤|两|个|袋|盒|瓶|包|份|块|颗|根|条|只|箱|听|罐|支|把|件|枚|片|束|扎|千克|公斤|克|毫升|ml|升|l)",
        tail,
        re.IGNORECASE,
    )
    if len(numeric) < 2 and not has_unit:
        return None
    qty_match = re.match(
        r"^(\d+(?:[.,]\d{1,3})?)\s*(kg|g|斤|两|个|袋|盒|瓶|包|份|块|颗|根|条|只|箱|听|罐|支|把|件|枚|片|束|扎|千克|公斤|克|毫升|ml|升|l)?",
        tail,
        re.IGNORECASE,
    )
    if not qty_match:
        return None
    raw_qty = qty_match.group(1).replace(",", ".")
    qty = float(raw_qty)
    if not (0 < qty <= 10000):
        return None
    qty = int(qty) if qty.is_integer() else round(qty, 3)
    unit = _normalize_unit(qty_match.group(2)) if qty_match.group(2) else None
    if unit is None and len(raw_qty.split(".")[-1]) == 3:
        if qty >= 10:
            # Concatenated columns such as "32.006.00" are ambiguous; do not guess.
            return name, None, None
        unit = "kg"
    return name, qty, unit


def _extract_qty_and_unit(text: str) -> tuple[str, float | None, str | None]:
    """Extract quantity/unit from a product line before the price columns.

    Handles "鸡蛋 1盒", "土豆 0.500kg", "苹果 x2", "苹果 2x", "牛奶*3",
    and receipt rows such as "莲藕 0.378 4.76 1.80".
    """
    concatenated = _split_numeric_tail(text)
    if concatenated is not None:
        return concatenated
    cleaned = _strip_trailing_prices(text)
    qty: float | None = None
    unit: str | None = None

    unit_match = TRAILING_QTY_UNIT_RE.search(cleaned)
    if unit_match:
        val = float(unit_match.group(1).replace(",", "."))
        if 0 < val <= 10000:
            qty = round(val, 3)
            unit = _normalize_unit(unit_match.group(2))
        cleaned = cleaned[:unit_match.start()].strip()
    else:
        multiplier = MULTIPLIER_RE.search(cleaned) or SUFFIX_MULTIPLIER_RE.search(cleaned)
        if multiplier:
            val = float(multiplier.group(1))
            if 0 < val <= 10000:
                qty = round(val, 3)
            cleaned = cleaned[:multiplier.start()].strip()
        else:
            # A trailing bare number is a quantity only when no unit is present.
            bare = re.search(r"(?:^|\s)(\d+(?:[.,]\d{1,3})?)\s*$", cleaned)
            if bare:
                val = float(bare.group(1).replace(",", "."))
                if 0 < val <= 10000:
                    qty = round(val, 3)
                cleaned = cleaned[:bare.start()].strip()

    cleaned = re.sub(r"[.,。，]+$", "", cleaned).strip()
    if qty is not None and float(qty).is_integer():
        qty = int(qty)
    return cleaned, qty, unit


def _looks_like_product_line(line: str) -> bool:
    if not re.search(r"[\u3400-\u9fffA-Za-z]", line):
        return False
    if _is_non_food(line) or STOP_LINE_RE.match(line) or HEADER_OR_META_RE.match(line):
        return False
    if TABLE_HEADER_RE.search(line) and not re.search(r"\d{4}", line):
        return False
    return bool(re.search(r"\d", line) or re.search(r"(?:kg|g|斤|两|个|袋|盒|瓶|包|份|块|颗|根|条|只|箱|听|罐|支|把|件|枚|片|束|扎)", line, re.IGNORECASE))


def _parse_numeric_followup(line: str) -> tuple[float | None, str | None] | None:
    sku_qty = SKU_QTY_FOLLOWUP_RE.match(line)
    if sku_qty:
        raw_num = sku_qty.group(1).replace(",", ".")
        val = float(raw_num)
        if not (0 < val <= 10000):
            return None
        unit = "kg" if ("." in raw_num and len(raw_num.split(".")[1]) == 3) else None
        qty: float | int = int(val) if val.is_integer() else round(val, 3)
        return qty, unit

    if not PURE_NUMERIC_ROW_RE.match(line):
        return None
    m = re.match(
        r"^(\d+(?:[.,]\d{1,3})?)\s*(kg|g|斤|两|个|袋|盒|瓶|包|份|块|颗|根|条|只|箱|听|罐|支|把)?\b",
        line,
        re.IGNORECASE,
    )
    if not m:
        return None
    raw_num = m.group(1).replace(",", ".")
    val = float(raw_num)
    if not (0 < val <= 10000):
        return None
    explicit_unit = m.group(2)
    if explicit_unit:
        u = "kg" if explicit_unit.lower() == "kg" else "g" if explicit_unit.lower() == "g" else explicit_unit
    elif "." in raw_num and len(raw_num.split(".")[1]) == 3:
        u = "kg"
    else:
        u = None
    qty = int(val) if val.is_integer() else round(val, 3)
    return qty, u


def parse_receipt_lines(lines: list[str]) -> list[dict[str, Any]]:
    """Parse Chinese receipt text lines into editable fridge candidate items."""
    normalized_lines = [_normalize_line(raw) for raw in lines]
    has_table_header = any(
        bool(l and TABLE_HEADER_RE.search(l) and not re.search(r"\d{4}", l))
        for l in normalized_lines
    )

    rows: list[dict[str, Any]] = []
    in_table = False

    for raw, line in zip(lines, normalized_lines):
        if not line:
            continue
        if rows and line == "小计":
            break
        if STOP_LINE_RE.match(line):
            if rows or in_table:
                break
            continue
        if FOOTER_ANY_RE.search(line):
            if rows:
                break
            continue
        if TABLE_HEADER_RE.search(line) and not re.search(r"\d{4}", line):
            in_table = True
            continue
        if has_table_header and not in_table:
            continue
        if HEADER_OR_META_RE.match(line) or PROMO_OR_NOTE_RE.search(line):
            continue

        # Check if this row is the quantity/weight/price follow-up for the previous product row.
        if rows and rows[-1]["quantity"] is None:
            followup = _parse_numeric_followup(line)
            if followup is not None:
                qty, explicit_unit = followup
                rows[-1]["quantity"] = qty
                if explicit_unit:
                    rows[-1]["unit"] = explicit_unit
                rows[-1]["receiptLine"] = (rows[-1]["receiptLine"] + " | " + raw)[:160]
                continue

        if COUNT_LINE_RE.match(line) or SKU_PRICE_ONLY_RE.match(line) or BARCODE_NOISE_RE.match(line):
            continue

        # Short wrapped tail like "大)" belongs to previous item name rather than a new item.
        if rows and re.match(r"^(?:大|中|小|热|冷|冰)[)）]?$", line):
            rows[-1]["name"] = (rows[-1]["name"].rstrip(" (（") + "(" + line.rstrip(")）") + ")")[:80]
            rows[-1]["receiptLine"] = (rows[-1]["receiptLine"] + " " + raw)[:160]
            continue

        sku = SKU_PREFIX_RE.match(line)
        coded = sku is not None
        if not coded and not in_table and not _looks_like_product_line(line):
            continue
        if not coded and re.match(r"^[^\u3400-\u9fffA-Za-z]*[?'’:]", line):
            continue

        candidate_text = sku.group(2) if sku else ITEM_INDEX_PREFIX_RE.sub("", line).strip()
        name, qty, explicit_unit = _extract_qty_and_unit(candidate_text)
        name = name.rstrip(" (（").strip()
        if not re.search(r"[\u3400-\u9fffA-Za-z]", name) or len(name) > 80:
            continue
        if len(name) == 1 and name.isascii():
            continue
        if re.match(r"^[\d\s:.,?'-]+$", name) or _is_non_food(name):
            continue

        rows.append({
            "name": name,
            "quantity": qty,
            "unit": explicit_unit or suggest_unit(name),
            "location": suggest_location(name),
            "expiry": "",
            "source": "manual",
            "receiptLine": raw[:160],
        })
        if len(rows) >= MAX_RECEIPT_ITEMS:
            break

    return rows
