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
    assert [(row["name"], row["quantity"], row["unit"]) for row in rows] == [
        ("金针菇", 2, "袋"),
        ("土豆", 0.5, "kg"),
        ("牛奶", None, "袋"),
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
    assert [(r["name"], r["quantity"], r["unit"]) for r in rows] == [
        ("大白菜", 1, "颗"),
        ("白萝卜", 1, "根"),
        ("旺选专供-客家佬豆腐花280g", 1, "盒"),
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
    assert [(r["name"], r["quantity"], r["unit"]) for r in rows] == [
        ("海霸王白菜猪肉水饺600g", 1, "袋"),
        ("谷饲黄牛牛嫩肉称重", 0.364, "kg"),
        ("土豆", None, "个"),
    ]
