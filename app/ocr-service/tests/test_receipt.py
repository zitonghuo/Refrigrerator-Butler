from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from receipt import cluster_boxes_to_lines, parse_receipt_lines  # noqa: E402


def test_parses_sku_rows_and_weight_followup():
    rows = parse_receipt_lines([
        "品名 数量 单价 金额",
        "22014100 1804 莲藕",
        "0.378 4.76 1.80",
        "2201176005709油菜苔",
        "2201120006509黄瓜",
        "合计 82.10",
    ])
    assert [row["name"] for row in rows] == ["莲藕", "油菜苔", "黄瓜"]
    assert rows[0]["quantity"] == 0.378
    assert rows[0]["unit"] == "kg"


def test_parses_weight_and_quantity_without_a_table_header():
    rows = parse_receipt_lines([
        "金针菇 2袋 5.00 10.00",
        "土豆 0.500kg 5.00 2.50",
        "牛奶 12.80",
    ])
    assert [(row["name"], row["quantity"], row["unit"], row["location"]) for row in rows] == [
        ("金针菇", 2, "袋", "冷藏"),
        ("土豆", 0.5, "kg", "冷藏"),
        ("牛奶", None, "个", "冷藏"),
    ]


def test_parses_currency_and_multiplier_and_skips_non_food():
    rows = parse_receipt_lines([
        "有机胡萝卜 2袋 ￥5.00 ￥10.00",
        "苹果 x2 3.50 7.00",
        "购物袋 1 0.50 0.50",
        "实付 10.00",
    ])
    assert [(row["name"], row["quantity"], row["unit"]) for row in rows] == [
        ("有机胡萝卜", 2, "袋"),
        ("苹果", 2, "个"),
    ]


def test_stops_at_total_and_ignores_membership_discount():
    rows = parse_receipt_lines([
        "品名 数量 单价 金额",
        "胡萝卜 3 2.00 6.00",
        "会员优惠 -1.00",
        "合计 5.00",
        "苹果 1 3.00 3.00",
    ])
    assert [row["name"] for row in rows] == ["胡萝卜"]


def test_touching_numeric_columns_are_separated_before_parsing():
    def box(x1, x2):
        return [[x1, 0], [x2, 0], [x2, 20], [x1, 20]]

    lines = cluster_boxes_to_lines([
        (box(0, 50), "黄瓜", 0.99),
        (box(52, 64), "3", 0.99),
        (box(66, 100), "2.00", 0.99),
        (box(102, 136), "6.00", 0.99),
    ])
    assert lines == ["黄瓜 3 2.00 6.00"]
    assert parse_receipt_lines(lines)[0]["quantity"] == 3


def test_real_supermarket_aeon_format_with_index_sku_qty_and_promos():
    rows = parse_receipt_lines([
        "深圳宝安店",
        "深圳市宝安中心区N5区宏发领域花园3、4",
        "全国客服热线：4001628766",
        "商品名称 数量 单价 金额",
        "1大白菜",
        "00839198 X1.0 7.0 7.0",
        "2 白萝卜",
        "00423854 X1.0 2.9 2.9",
        "[条码优惠] -1.2",
        "6 旺选专供-客家佬豆腐花280g",
        "11700982 X1.0 2.9 2.9",
        "购买商品数量：6 件",
        "应付总计：27.2",
        "实付总计：20.2",
    ])
    assert [(r["name"], r["quantity"], r["unit"], r["location"]) for r in rows] == [
        ("大白菜", 1, "个", "冷藏"),
        ("白萝卜", 1, "个", "冷藏"),
        ("旺选专供-客家佬豆腐花280g", 1, "个", "冷藏"),
    ]


def test_real_supermarket_seven_fresh_and_barcode_typo_lines():
    rows = parse_receipt_lines([
        "品名 单价x数量 小计",
        "海霸王白菜猪肉水饺600g",
        "170583 ¥9.90x1 9.90",
        "谷饲黄牛牛嫩肉称重",
        "379522 ¥99.80x0.364 36.32",
        "1.土豆",
        "2100001J08703 8.70",
        "合计：3件 54.92",
    ])
    assert [(r["name"], r["quantity"], r["unit"], r["location"]) for r in rows] == [
        ("海霸王白菜猪肉水饺600g", 1, "个", "冷藏"),
        ("谷饲黄牛牛嫩肉称重", 0.364, "kg", "冷藏"),
        ("土豆", None, "个", "冷藏"),
    ]


def test_normalizes_ml_to_mL_and_parses_fresh_ecommerce_order_lines():
    rows = parse_receipt_lines([
        "已完成",
        "预计送达 10:30",
        "有机菠菜 约300g/份 x2 ¥9.80",
        "速冻虾仁水饺 500g/袋 ×2 29.80",
        "车厘子 约250g/盒 x1 39.90",
        "已退款 ¥39.90",
        "鲜榨橙汁 500ml 12.00",
        "保温袋 1个 1.00",
        "骑手配送费 3.00",
        "共4件商品",
        "实付金额 55.60",
    ])
    assert [(r["name"], r["quantity"], r["unit"], r["location"]) for r in rows] == [
        ("有机菠菜", 2, "份", "冷藏"),
        ("速冻虾仁水饺", 2, "袋", "冷藏"),
        ("鲜榨橙汁", 500, "mL", "冷藏"),
    ]


def test_real_receipt_defects_watermarks_ocr_typos_pricing_suffixes_and_glued_numbers():
    # Covers defects observed across 20 real Wikimedia Commons Chinese receipts.
    rows = parse_receipt_lines([
        "微信支付",
        "总金额：35.00",
        "实收金额：35.00",
        "品名 单价X数量",
        "小计",
        "379522 李锦记蒸鱼豉油410m1 ￥99.80x0.364 36.32",
        "102537 Y10.80x1 10.80",
        "1.01147/特价蔬菜 5.02",
        "老豆腐/斤（原价4.98)",
        "油麦菜./KG",
        "6932009600629谷金绿豆沙3001 3.50",
        "润之家苏打饼干(芝麻味)400g 1.09.99 9.99",
        "韩式炸鸡 6907992107622 13.9 1 13.9",
        "为您节省12.13",
        "正常额25.3特价额18.",
        "售出商品数：6件，合计：35.00",
        "REDMl Note 13 Pro 2026.10.18 17:59",
    ])
    assert [(r["name"], r["quantity"], r["unit"], r["location"]) for r in rows] == [
        ("李锦记蒸鱼豉油410mL", 1, "个", "冷藏"),
        ("特价蔬菜", None, "个", "冷藏"),
        ("老豆腐", None, "斤", "冷藏"),
        ("油麦菜", None, "kg", "冷藏"),
        ("谷金绿豆沙", None, "个", "冷藏"),
        ("润之家苏打饼干(芝麻味)400g", None, "个", "冷藏"),
        ("韩式炸鸡", None, "个", "冷藏"),
    ]

    # Empty table followed by total must NOT leak nutrition table lines below.
    empty_rows = parse_receipt_lines([
        "商品名称",
        "6924686501047 单价 效量 金额 晨光",
        "应付 9.9",
        "营养成分表",
        "蛋白质 1.2克 2%",
        "脂肪 1.5克 2%",
    ])
    assert empty_rows == []
