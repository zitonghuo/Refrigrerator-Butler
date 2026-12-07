"""OpenCV video keyframe extraction with blur rejection, scene dedup, and size budgeting."""
from __future__ import annotations

import base64
import io
import secrets
import shutil
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image

from .service import RUNTIME_CONFIG_DIR

MAX_VIDEO_BYTES = 12 * 1024 * 1024
MAX_VIDEO_DURATION_SEC = 31.0
MAX_KEYFRAMES = 5
DEFAULT_FRAME_MAX_B64 = 90 * 1024
DEFAULT_TOTAL_MAX_B64 = 450 * 1024
DEFAULT_SAMPLE_COUNT = 16
MIN_SHARPNESS_FLOOR = 12.0
MAX_ADAPTIVE_BLUR_THRESHOLD = 48.0
ENCODE_PRESETS = (
    (960, 78),
    (896, 72),
    (768, 66),
    (640, 58),
    (512, 48),
    (384, 38),
    (320, 30),
    (256, 24),
)


def target_frame_count(duration_sec: float, max_frames: int = MAX_KEYFRAMES) -> int:
    """Choose an adaptive frame budget (2-5 frames) from video duration."""
    cap = max(1, min(int(max_frames), MAX_KEYFRAMES))
    if duration_sec <= 0:
        return min(3, cap)
    if duration_sec < 3.0:
        return min(2, cap)
    if duration_sec < 6.0:
        return min(3, cap)
    if duration_sec < 10.0:
        return min(4, cap)
    return cap


def laplacian_sharpness(bgr: np.ndarray) -> float:
    """Scale-normalized Laplacian variance for blur detection."""
    h, w = bgr.shape[:2]
    scale = min(1.0, 480.0 / float(max(h, w, 1)))
    small = (
        cv2.resize(
            bgr,
            (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
            interpolation=cv2.INTER_AREA,
        )
        if scale < 1.0
        else bgr
    )
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    return float(cv2.Laplacian(gray, cv2.CV_64F).var())


def frame_signature(bgr: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Build a compact (histogram, 16x16 luma grid) signature for scene comparison."""
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    hist = cv2.calcHist([gray], [0], None, [32], [0, 256]).flatten().astype(np.float32)
    hist_sum = float(hist.sum())
    if hist_sum > 0:
        hist /= hist_sum
    grid = cv2.resize(gray, (16, 16), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
    return hist, grid


def signature_distance(
    sig_a: tuple[np.ndarray, np.ndarray],
    sig_b: tuple[np.ndarray, np.ndarray],
) -> float:
    """Combined histogram L1 + spatial grid MAD distance in [0, 1]."""
    hist_a, grid_a = sig_a
    hist_b, grid_b = sig_b
    hist_dist = 0.5 * float(np.abs(hist_a - hist_b).sum())
    grid_dist = float(np.abs(grid_a - grid_b).mean())
    return 0.5 * hist_dist + 0.5 * grid_dist


def select_keyframes(
    candidates: list[dict[str, Any]],
    max_frames: int = MAX_KEYFRAMES,
    min_sharpness_ratio: float = 0.20,
    min_diff: float = 0.055,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Filter blurry and near-duplicate frames, returning sharpest scene representatives in time order."""
    if not candidates:
        return [], {"sharp_candidates": 0, "rejected_blur": 0, "rejected_dup": 0}

    cap = max(1, min(int(max_frames), MAX_KEYFRAMES))
    ordered = sorted(candidates, key=lambda item: float(item["timestamp_sec"]))
    sharpness_vals = [float(item["sharpness"]) for item in ordered]
    # Use a capped upper-middle percentile instead of max() so lingering on a high-texture shelf
    # (e.g. wire racks or dense labels) never falsely discards a crisp plain shelf.
    ref_sharpness = float(np.percentile(sharpness_vals, 65))
    blur_threshold = max(
        MIN_SHARPNESS_FLOOR,
        min(ref_sharpness * min_sharpness_ratio, MAX_ADAPTIVE_BLUR_THRESHOLD),
    )

    sharp = [item for item in ordered if float(item["sharpness"]) >= blur_threshold]
    if not sharp:
        # Whole video is soft/dark: keep the sharpest available frame(s) instead of returning empty.
        sharp = [max(ordered, key=lambda item: float(item["sharpness"]))]
    rejected_blur = len(ordered) - len(sharp)

    # Deduplicate both adjacent and revisited scenes, keeping the sharpest frame per distinct view.
    representatives: list[dict[str, Any]] = []
    for item in sharp:
        matched_idx = None
        best_dist = float("inf")
        for idx, rep in enumerate(representatives):
            dist = signature_distance(item["signature"], rep["signature"])
            if dist < min_diff and dist < best_dist:
                best_dist = dist
                matched_idx = idx
        if matched_idx is None:
            representatives.append(item)
        elif float(item["sharpness"]) > float(representatives[matched_idx]["sharpness"]):
            representatives[matched_idx] = item

    # For a slow single-scene pan, include one extra angled frame if clearly distinct enough.
    if len(representatives) == 1 and cap >= 2 and len(sharp) >= 2:
        anchor = representatives[0]
        farthest = max(
            (item for item in sharp if item is not anchor),
            key=lambda item: signature_distance(item["signature"], anchor["signature"]),
        )
        if signature_distance(farthest["signature"], anchor["signature"]) >= min_diff * 0.55:
            representatives.append(farthest)

    representatives.sort(key=lambda item: float(item["timestamp_sec"]))
    rejected_dup = max(0, len(sharp) - len(representatives))

    if len(representatives) > cap:
        # Evenly cover the timeline across distinct scene clusters.
        indices = np.linspace(0, len(representatives) - 1, num=cap)
        chosen_idxs = sorted({int(round(pos)) for pos in indices})
        selected = [representatives[idx] for idx in chosen_idxs]
    else:
        selected = representatives

    return selected, {
        "sharp_candidates": len(sharp),
        "rejected_blur": rejected_blur,
        "rejected_dup": rejected_dup,
    }


def encode_frame_jpeg_b64(
    bgr: np.ndarray,
    max_b64_bytes: int = DEFAULT_FRAME_MAX_B64,
) -> tuple[str, int, int, int]:
    """Encode BGR frame into a JPEG Base64 string guaranteed within max_b64_bytes when possible."""
    rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
    base = Image.fromarray(rgb)
    w, h = base.size
    last: tuple[str, int, int, int] | None = None
    for max_side, quality in ENCODE_PRESETS:
        scale = min(1.0, float(max_side) / float(max(w, h, 1)))
        resized = (
            base.resize((max(1, int(round(w * scale))), max(1, int(round(h * scale)))), Image.Resampling.LANCZOS)
            if scale < 1.0
            else base
        )
        buf = io.BytesIO()
        resized.save(buf, format="JPEG", quality=quality)
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        last = (b64, resized.size[0], resized.size[1], quality)
        if len(b64) <= max_b64_bytes:
            return last
    assert last is not None
    raise ValueError("视频关键帧压缩后仍超出体积限制")


def is_supported_video_bytes(raw: bytes) -> bool:
    if len(raw) < 12 or len(raw) > MAX_VIDEO_BYTES:
        return False
    # MP4 / MOV ISO BMFF
    if raw[4:8] == b"ftyp":
        return True
    # WebM / MKV EBML
    if raw.startswith(b"\x1a\x45\xdf\xa3"):
        return True
    # AVI RIFF
    if raw.startswith(b"RIFF") and raw[8:12] == b"AVI ":
        return True
    return False


def extract_video_keyframes(
    video_path: Path,
    max_frames: int | None = None,
    max_frame_b64: int = DEFAULT_FRAME_MAX_B64,
    max_total_b64: int = DEFAULT_TOTAL_MAX_B64,
    sample_count: int = DEFAULT_SAMPLE_COUNT,
    enforce_duration: bool = True,
) -> dict[str, Any]:
    """Extract up to 5 sharp, distinct keyframes from a video file using OpenCV."""
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise ValueError("无法打开视频文件，请确认格式为 MP4")
    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        if fps <= 0 or fps > 240:
            fps = 25.0
        duration_sec = (total_frames / fps) if total_frames > 0 else 0.0
        if enforce_duration and duration_sec > MAX_VIDEO_DURATION_SEC:
            raise ValueError("视频时长不能超过 30 秒")

        target_samples = max(2, min(int(sample_count), 30))
        candidates: list[dict[str, Any]] = []
        if total_frames > 0:
            sample_indices = sorted({int(round(i)) for i in np.linspace(0, max(0, total_frames - 1), num=min(target_samples, total_frames))})
            sample_set = set(sample_indices)
            last_idx = sample_indices[-1]
            frame_idx = 0
            while frame_idx <= last_idx:
                ok, frame = cap.read()
                if not ok:
                    break
                if frame_idx in sample_set and frame is not None and frame.size > 0:
                    candidates.append({
                        "frame_idx": frame_idx,
                        "timestamp_sec": round(frame_idx / fps, 2),
                        "sharpness": laplacian_sharpness(frame),
                        "signature": frame_signature(frame),
                        "bgr": frame,
                    })
                frame_idx += 1
        else:
            # Fallback when container metadata omits frame count: read sequentially with cap.
            raw_frames: list[tuple[int, np.ndarray]] = []
            idx = 0
            while idx < int(fps * MAX_VIDEO_DURATION_SEC) + 10:
                ok, frame = cap.read()
                if not ok:
                    break
                raw_frames.append((idx, frame))
                idx += 1
            if raw_frames:
                duration_sec = len(raw_frames) / fps
                if enforce_duration and duration_sec > MAX_VIDEO_DURATION_SEC:
                    raise ValueError("视频时长不能超过 30 秒")
                picks = sorted({int(round(i)) for i in np.linspace(0, len(raw_frames) - 1, num=min(target_samples, len(raw_frames)))})
                for p in picks:
                    f_idx, frame = raw_frames[p]
                    candidates.append({
                        "frame_idx": f_idx,
                        "timestamp_sec": round(f_idx / fps, 2),
                        "sharpness": laplacian_sharpness(frame),
                        "signature": frame_signature(frame),
                        "bgr": frame,
                    })
    finally:
        cap.release()

    if not candidates:
        raise ValueError("未能从视频中读取有效画面")

    budget = target_frame_count(duration_sec, max_frames if max_frames is not None else MAX_KEYFRAMES)
    selected, stats = select_keyframes(candidates, max_frames=budget)

    per_frame_cap = min(max_frame_b64, max_total_b64 // max(1, len(selected)))
    encoded_rows: list[dict[str, Any]] = []
    for order, item in enumerate(selected, 1):
        b64, w, h, quality = encode_frame_jpeg_b64(item["bgr"], max_b64_bytes=max_frame_b64)
        encoded_rows.append({
            "index": order,
            "timestamp_sec": item["timestamp_sec"],
            "sharpness": round(float(item["sharpness"]), 1),
            "width": w,
            "height": h,
            "quality": quality,
            "b64_bytes": len(b64),
            "imageBase64": b64,
            "_bgr": item["bgr"],
        })

    if sum(row["b64_bytes"] for row in encoded_rows) > max_total_b64:
        for row in encoded_rows:
            b64, w, h, quality = encode_frame_jpeg_b64(row["_bgr"], max_b64_bytes=per_frame_cap)
            row["width"] = w
            row["height"] = h
            row["quality"] = quality
            row["b64_bytes"] = len(b64)
            row["imageBase64"] = b64

    for row in encoded_rows:
        row.pop("_bgr", None)

    return {
        "frames": encoded_rows,
        "meta": {
            "duration_sec": round(duration_sec, 2),
            "budget": budget,
            "sampled": len(candidates),
            "sharp_candidates": stats["sharp_candidates"],
            "selected": len(encoded_rows),
            "rejected_blur": stats["rejected_blur"],
            "rejected_dup": stats["rejected_dup"],
            "total_b64_bytes": sum(row["b64_bytes"] for row in encoded_rows),
        },
    }


def extract_video_bytes(raw: bytes, max_frames: int | None = None) -> dict[str, Any]:
    """Validate raw video bytes, extract keyframes in an isolated temp dir, and clean up."""
    if not is_supported_video_bytes(raw):
        raise ValueError("只支持 12 MB 以内的 MP4/WebM/AVI 视频文件")
    root = RUNTIME_CONFIG_DIR / "frames" / f"video-{secrets.token_hex(8)}"
    root.mkdir(parents=True, exist_ok=False)
    try:
        suffix = ".webm" if raw.startswith(b"\x1a\x45\xdf\xa3") else ".avi" if raw.startswith(b"RIFF") else ".mp4"
        path = root / f"input{suffix}"
        path.write_bytes(raw)
        return extract_video_keyframes(path, max_frames=max_frames)
    finally:
        shutil.rmtree(root, ignore_errors=True)
