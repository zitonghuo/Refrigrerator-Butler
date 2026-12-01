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
