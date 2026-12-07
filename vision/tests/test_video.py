from __future__ import annotations

import base64
import io
from pathlib import Path
from types import SimpleNamespace

import cv2
import numpy as np
import pytest
from PIL import Image

from food_recognition.counting import count_batch_payload
from food_recognition.video import (
    DEFAULT_FRAME_MAX_B64,
    DEFAULT_TOTAL_MAX_B64,
    extract_video_bytes,
    extract_video_keyframes,
    frame_signature,
    is_supported_video_bytes,
    laplacian_sharpness,
    select_keyframes,
    target_frame_count,
)


def _make_scene(seed: int, color: tuple[int, int, int], pattern: str) -> np.ndarray:
    canvas = np.full((360, 480, 3), color, dtype=np.uint8)
    rng = np.random.default_rng(seed)
    if pattern == "circles":
        for _ in range(18):
            cx, cy = int(rng.integers(40, 440)), int(rng.integers(40, 320))
            r = int(rng.integers(14, 38))
            cv2.circle(canvas, (cx, cy), r, (20, 40, 220), -1)
            cv2.circle(canvas, (cx, cy), r, (255, 255, 255), 3)
    elif pattern == "bars":
        for x in range(16, 464, 34):
            cv2.rectangle(canvas, (x, 28), (x + 16, 332), (30, 170, 40), -1)
            cv2.rectangle(canvas, (x, 28), (x + 16, 332), (10, 10, 10), 2)
    else:
        for y in range(20, 340, 42):
            cv2.line(canvas, (15, y), (465, y), (220, 180, 20), 6)
        cv2.rectangle(canvas, (160, 90), (340, 270), (20, 20, 20), 4)
        cv2.putText(canvas, f"SCENE-{seed}", (95, 200), cv2.FONT_HERSHEY_SIMPLEX, 1.4, (250, 250, 250), 4)
    return canvas


def _write_mp4(path: Path, frames: list[np.ndarray], fps: float = 5.0) -> None:
    h, w = frames[0].shape[:2]
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), fps, (w, h))
    assert writer.isOpened(), "OpenCV mp4v VideoWriter unavailable"
    for frame in frames:
        writer.write(frame)
    writer.release()


def test_target_frame_count_scales_with_duration() -> None:
    assert target_frame_count(2.0) == 2
    assert target_frame_count(4.5) == 3
    assert target_frame_count(8.0) == 4
    assert target_frame_count(15.0) == 5
    assert target_frame_count(25.0, max_frames=3) == 3


def test_select_keyframes_rejects_blur_and_duplicates() -> None:
    s1 = _make_scene(1, (240, 235, 225), "circles")
    s1_blur = cv2.GaussianBlur(s1, (31, 31), 12)
    s2 = _make_scene(2, (35, 55, 85), "bars")
    s3 = _make_scene(3, (120, 40, 150), "grid")

    raw = [
        (0.5, s1),
        (1.0, s1),        # static duplicate
        (1.8, s1_blur),   # heavy motion blur
        (3.0, s2),
        (4.0, s2),        # static duplicate
        (5.2, s1),        # revisited scene 1
        (7.0, s3),
    ]
    candidates = [
        {"timestamp_sec": ts, "sharpness": laplacian_sharpness(img), "signature": frame_signature(img), "tag": idx}
        for idx, (ts, img) in enumerate(raw)
    ]
    selected, stats = select_keyframes(candidates, max_frames=5)
    assert len(selected) == 3
    assert stats["rejected_blur"] == 1
    assert stats["rejected_dup"] >= 3
    assert [c["timestamp_sec"] for c in selected] == sorted(c["timestamp_sec"] for c in selected)
    assert all(c["tag"] != 2 for c in selected)


def test_extract_video_keyframes_from_real_mp4_respects_budget(tmp_path: Path) -> None:
    s1 = _make_scene(10, (240, 235, 225), "circles")
    s2 = _make_scene(20, (40, 70, 110), "bars")
    s3 = _make_scene(30, (130, 50, 120), "grid")
    blur = cv2.GaussianBlur(s2, (35, 35), 14)

    # 12 seconds at 5 fps = 60 frames with 3 distinct sharp scenes + blurry transitions
    seq = [s1] * 15 + [blur] * 8 + [s2] * 15 + [blur] * 7 + [s3] * 15
    mp4 = tmp_path / "fridge_scan.mp4"
    _write_mp4(mp4, seq, fps=5.0)

    out = extract_video_keyframes(mp4)
    assert 3 <= out["meta"]["selected"] <= 5
    assert out["meta"]["rejected_blur"] >= 1
    assert out["meta"]["total_b64_bytes"] <= DEFAULT_TOTAL_MAX_B64
    for frame in out["frames"]:
        assert frame["b64_bytes"] <= DEFAULT_FRAME_MAX_B64
        decoded = Image.open(io.BytesIO(base64.b64decode(frame["imageBase64"])))
        assert decoded.format == "JPEG"

    # Also test extract_video_bytes validation and end-to-end execution
    raw_bytes = mp4.read_bytes()
    assert is_supported_video_bytes(raw_bytes) is True
    via_bytes = extract_video_bytes(raw_bytes)
    assert via_bytes["meta"]["selected"] == out["meta"]["selected"]

    with pytest.raises(ValueError):
        extract_video_bytes(b"not a real video payload")


def test_extract_video_rejects_over_30_seconds(tmp_path: Path) -> None:
    s1 = _make_scene(1, (200, 200, 200), "circles")
    mp4 = tmp_path / "too_long.mp4"
    # 33 seconds at 2 fps = 66 frames
    _write_mp4(mp4, [s1] * 66, fps=2.0)
    with pytest.raises(ValueError, match="30 秒"):
        extract_video_keyframes(mp4)


def test_count_batch_payload_numbers_each_frame_and_validates_limits() -> None:
    buf = io.BytesIO()
    Image.new("RGB", (120, 90), "white").save(buf, "JPEG")
    img_b64 = base64.b64encode(buf.getvalue()).decode("ascii")

    counts_per_call = [2, 1, 0]
    def predict(image, **kwargs):
        n = counts_per_call.pop(0)
        if n == 0:
            return [SimpleNamespace(boxes=None)]
        coords = [[10 + i * 30, 10, 35 + i * 30, 40] for i in range(n)]
        xyxy = SimpleNamespace(cpu=lambda: SimpleNamespace(tolist=lambda: coords))
        return [SimpleNamespace(boxes=SimpleNamespace(xyxy=xyxy))]

    recognizer = SimpleNamespace(device="cpu", model=SimpleNamespace(predict=predict))
    result = count_batch_payload(recognizer, {"images": [img_b64, img_b64, img_b64]})
    assert result["engine"] == "instance-counter-batch"
    assert [len(f["objects"]) for f in result["frames"]] == [2, 1, 0]
    assert [f["frame"] for f in result["frames"]] == [1, 2, 3]
    for f in result["frames"]:
        assert Image.open(io.BytesIO(base64.b64decode(f["imageBase64"]))).format == "JPEG"

    with pytest.raises(ValueError):
        count_batch_payload(recognizer, {"images": []})
    with pytest.raises(ValueError):
        count_batch_payload(recognizer, {"images": [img_b64] * 6})


def test_http_count_batch_and_count_only_gate(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import json
    import threading
    import urllib.error
    import urllib.request
    from http.server import ThreadingHTTPServer
    from food_recognition import server as srv

    buf = io.BytesIO()
    Image.new("RGB", (120, 90), "white").save(buf, "JPEG")
    img_b64 = base64.b64encode(buf.getvalue()).decode("ascii")

    def predict(image, **kwargs):
        coords = [[12, 12, 48, 48]]
        xyxy = SimpleNamespace(cpu=lambda: SimpleNamespace(tolist=lambda: coords))
        return [SimpleNamespace(boxes=SimpleNamespace(xyxy=xyxy))]

    fake_trained = SimpleNamespace(device="cpu", model=SimpleNamespace(predict=predict))

    class TestHandler(srv.VisionHandler):
        trained = fake_trained
        def log_message(self, format: str, *args) -> None:  # noqa: A002
            return

    monkeypatch.setattr(srv, "SERVICE_TOKEN", "unit-token")
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), TestHandler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()

    def post(path: str, body: dict) -> tuple[int, dict]:
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}{path}",
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json", "Authorization": "Bearer unit-token"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read().decode("utf-8"))

    try:
        # 1. COUNT_ONLY=true allows batch POST /count and blocks POST /count-video
        monkeypatch.setenv("COUNT_ONLY", "true")
        status, data = post("/count", {"images": [img_b64, img_b64]})
        assert status == 200
        assert data["engine"] == "instance-counter-batch"
        assert len(data["frames"]) == 2
        assert len(data["frames"][0]["objects"]) == 1

        status_blocked, _ = post("/count-video", {"videoBase64": "AAAA"})
        assert status_blocked == 404

        # 2. Full mode accepts POST /count-video with real MP4
        monkeypatch.delenv("COUNT_ONLY", raising=False)
        s1 = _make_scene(7, (240, 235, 225), "circles")
        s2 = _make_scene(8, (35, 55, 85), "bars")
        mp4 = tmp_path / "mini.mp4"
        _write_mp4(mp4, [s1] * 8 + [s2] * 8, fps=4.0)
        vid_b64 = base64.b64encode(mp4.read_bytes()).decode("ascii")
        v_status, v_data = post("/count-video", {"videoBase64": vid_b64, "maxFrames": 3})
        assert v_status == 200
        assert v_data["engine"] == "instance-counter-batch"
        assert len(v_data["frames"]) >= 2
        assert "timestamp_sec" in v_data["frames"][0]
        assert "videoMeta" in v_data
    finally:
        httpd.shutdown()
        httpd.server_close()
