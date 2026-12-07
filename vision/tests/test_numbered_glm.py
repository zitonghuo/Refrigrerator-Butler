from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest


SCRIPT_PATH = Path(__file__).resolve().parents[1] / "scripts" / "prototype_numbered_glm.py"
SPEC = importlib.util.spec_from_file_location("prototype_numbered_glm", SCRIPT_PATH)
assert SPEC is not None and SPEC.loader is not None
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def test_parse_glm_payload_tolerates_fenced_and_missing_bracket() -> None:
    payload = MODULE.parse_glm_payload('```json\n{"objects":[{"id":1,"name":"番茄"},{"id":2,"name":"无效"}}\n```')
    assert payload == {
        "objects": [{"id": 1, "name": "番茄"}, {"id": 2, "name": "无效"}],
        "unmarked": [],
    }


def test_parse_glm_payload_accepts_unmarked_only_and_rejects_garbage() -> None:
    payload = MODULE.parse_glm_payload('{"unmarked":["鸡蛋","盒装牛奶"]}')
    assert payload == {"objects": [], "unmarked": ["鸡蛋", "盒装牛奶"]}

    with pytest.raises(RuntimeError):
        MODULE.parse_glm_payload("没有返回 JSON")


def test_build_summary_filters_invalid_blocked_and_dedups_unmarked() -> None:
    payload = {
        "objects": [
            {"id": 1, "name": "番茄"},
            {"id": 2, "name": "番茄"},
            {"id": 3, "name": "无效（盘子）"},
            {"id": 4, "name": "重复"},
            {"id": 5, "name": "塔可"},
        ],
        "unmarked": ["鸡蛋", "番茄", "鸡蛋", "鹰嘴豆", "不确定", {"name": "盒装牛奶"}],
    }
    summary = MODULE.build_summary(6, payload, blocked_names=["塔可", "鹰嘴豆"])

    assert summary["mapping"] == {
        1: "番茄",
        2: "番茄",
        3: "无效（盘子）",
        4: "重复",
        5: "塔可",
        6: "不确定",
    }
    assert summary["counts"] == {"番茄": 2}
    assert summary["unmarked"] == ["鸡蛋", "盒装牛奶"]
    assert summary["valid_mask_count"] == 2
    assert summary["filtered_ids"] == [
        {"id": 3, "name": "无效（盘子）", "reason": "invalid_or_duplicate"},
        {"id": 4, "name": "重复", "reason": "invalid_or_duplicate"},
        {"id": 5, "name": "塔可", "reason": "blocked_household"},
        {"id": 6, "name": "不确定", "reason": "invalid_or_duplicate"},
    ]
    assert summary["candidates"] == [
        {"name": "番茄", "quantity": 2, "source": "local+glm"},
        {"name": "鸡蛋", "quantity": None, "source": "glm_unmarked"},
        {"name": "盒装牛奶", "quantity": None, "source": "glm_unmarked"},
    ]


def test_build_prompt_handles_zero_and_positive_counts() -> None:
    assert "unmarked" in MODULE.build_prompt(0)
    assert "1..0" not in MODULE.build_prompt(0)
    prompt = MODULE.build_prompt(4)
    assert "1..4" in prompt
    assert "无效" in prompt
    assert "unmarked" in prompt
