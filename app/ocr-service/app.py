"""Private open-source OCR service (PP-OCRv5 via RapidOCR/PaddleOCR). No image persistence."""
from __future__ import annotations

import asyncio
import base64
import binascii
import hmac
import io
import json
import os
import time
from contextlib import asynccontextmanager
from typing import Any

import numpy as np
from fastapi import FastAPI, HTTPException, Request
from PIL import Image, ImageOps

from receipt import cluster_boxes_to_lines, parse_receipt_lines, prepare_receipt_slices

MAX_BYTES = 4 * 1024 * 1024
DEFAULT_MAX_QUEUE = 4
DEFAULT_QUEUE_TIMEOUT_SEC = 8.0
Image.MAX_IMAGE_PIXELS = 16_000_000
lock = asyncio.Lock()
_in_flight = 0
engine: Any = None
backend_name = "uninitialized"
rec_type = os.environ.get("OCR_REC_TYPE", "mobile").strip().lower() or "mobile"


def _max_queue() -> int:
    raw = os.environ.get("OCR_MAX_QUEUE", "").strip()
    if not raw:
        return DEFAULT_MAX_QUEUE
    try:
        value = int(raw)
    except ValueError:
        return DEFAULT_MAX_QUEUE
    return max(1, min(64, value))


def _queue_timeout() -> float:
    raw = os.environ.get("OCR_QUEUE_TIMEOUT_SEC", "").strip()
    if not raw:
        return DEFAULT_QUEUE_TIMEOUT_SEC
    try:
        value = float(raw)
    except ValueError:
        return DEFAULT_QUEUE_TIMEOUT_SEC
    return max(0.01, min(60.0, value))


def _build_engine():
    global backend_name
    requested = os.environ.get("OCR_BACKEND", "auto").strip().lower()
    if requested in ("auto", "rapidocr"):
        try:
            from rapidocr import LangRec, ModelType, OCRVersion, RapidOCR

            det_enum = ModelType.SERVER if os.environ.get("OCR_DET_TYPE", "mobile").strip().lower() == "server" else ModelType.MOBILE
            rec_enum = ModelType.SERVER if rec_type == "server" else ModelType.MOBILE
            backend_name = f"rapidocr-ppocrv5-{rec_type}"
            return RapidOCR(
                params={
                    "Global.use_cls": False,
                    "Det.ocr_version": OCRVersion.PPOCRV5,
                    "Det.model_type": det_enum,
                    "Rec.ocr_version": OCRVersion.PPOCRV5,
                    "Rec.model_type": rec_enum,
                    "Rec.lang_type": LangRec.CH,
                }
            )
        except ImportError:
            if requested == "rapidocr":
                raise
    from paddleocr import PaddleOCR

    backend_name = "paddleocr-ppocrv5-mobile"
    return PaddleOCR(
        lang="ch",
        ocr_version="PP-OCRv5",
        text_detection_model_name="PP-OCRv5_mobile_det",
        text_recognition_model_name="PP-OCRv5_mobile_rec",
        use_doc_orientation_classify=False,
        use_doc_unwarping=False,
        use_textline_orientation=False,
    )


@asynccontextmanager
async def lifespan(app):
    global engine
    token = os.environ.get("OCR_TOKEN", "")
    allow_local = os.environ.get("OCR_ALLOW_LOCAL", "") == "1"
    if not allow_local and len(token) < 32:
        raise RuntimeError("Set OCR_TOKEN to a random secret of at least 32 characters")
    engine = _build_engine()
    yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


def _run_engine_on_rgb(rgb: np.ndarray) -> list[tuple[Any, str, float]]:
    if backend_name.startswith("rapidocr"):
        bgr = rgb[:, :, ::-1].copy()
        res = engine(bgr)
        if not res or not getattr(res, "txts", None):
            return []
        boxes = getattr(res, "boxes", None)
        if boxes is None:
            boxes = [np.array([[0, 0], [10, 0], [10, 10], [0, 10]])] * len(res.txts)
        return list(zip(boxes, res.txts, res.scores))

    bgr = rgb[:, :, ::-1].copy()
    detections: list[tuple[Any, str, float]] = []
    for result in engine.predict(bgr):
        polys = result.get("rec_polys") or [np.array([[0, 0], [10, 0], [10, 10], [0, 10]])] * len(result["rec_texts"])
        for poly, text, score in zip(polys, result["rec_texts"], result["rec_scores"]):
            detections.append((poly, str(text), float(score)))
    return detections


def _open_image(raw: bytes) -> Image.Image:
    try:
        with Image.open(io.BytesIO(raw)) as source:
            if source.format not in {"JPEG", "PNG"} or source.width * source.height > 16_000_000:
                raise ValueError("image limits")
            return ImageOps.exif_transpose(source).convert("RGB")
    except Exception:
        raise HTTPException(400, "Invalid JPEG/PNG image")


def recognize(raw: bytes) -> dict[str, Any]:
    image = _open_image(raw)
    image.thumbnail((1920, 1920))
    rgb = np.asarray(image)
    lines = [
        str(text)[:200]
        for _, text, score in _run_engine_on_rgb(rgb)
        if float(score) >= 0.65 and str(text).strip()
    ]
    return {"lines": lines[:80]}


def _detect_receipt_slices(image: Image.Image) -> tuple[list[tuple[Any, str, float]], int]:
    slices = prepare_receipt_slices(image, enhance=True)
    all_detections: list[tuple[Any, str, float]] = []
    for y_offset, slice_rgb in slices:
        for box, text, score in _run_engine_on_rgb(slice_rgb):
            shifted = np.asarray(box, dtype=np.float32).copy()
            shifted[:, 1] += float(y_offset)
            all_detections.append((shifted, text, score))
    return all_detections, len(slices)


def _is_sideways(detections: list[tuple[Any, str, float]]) -> bool:
    vertical = 0
    total = 0
    for box, text, score in detections:
        if float(score) < 0.55 or len(str(text).strip()) < 2:
            continue
        pts = np.asarray(box, dtype=np.float32).reshape(-1, 2)
        w = float(pts[:, 0].max() - pts[:, 0].min())
        h = float(pts[:, 1].max() - pts[:, 1].min())
        total += 1
        if h > w * 1.3:
            vertical += 1
    return total >= 4 and (vertical / total) >= 0.55


def recognize_receipt(raw: bytes) -> dict[str, Any]:
    started = time.perf_counter()
    image = _open_image(raw)
    all_detections, slice_count = _detect_receipt_slices(image)
    rotated = 0
    if _is_sideways(all_detections):
        best = None
        for deg, transpose in ((90, Image.Transpose.ROTATE_90), (270, Image.Transpose.ROTATE_270)):
            cand_det, cand_slices = _detect_receipt_slices(image.transpose(transpose))
            cand_lines = cluster_boxes_to_lines(cand_det, min_score=0.55, max_lines=120)
            cand_items = parse_receipt_lines(cand_lines)
            mean_score = sum(float(s) for _, _, s in cand_det) / max(1, len(cand_det))
            rank = (len(cand_items), mean_score, len(cand_lines))
            if best is None or rank > best[0]:
                best = (rank, deg, cand_slices, cand_lines, cand_items)
        if best is not None:
            _, rotated, slice_count, lines, items = best
        else:
            lines = cluster_boxes_to_lines(all_detections, min_score=0.55, max_lines=120)
            items = parse_receipt_lines(lines)
    else:
        lines = cluster_boxes_to_lines(all_detections, min_score=0.55, max_lines=120)
        items = parse_receipt_lines(lines)

    elapsed_ms = int(round((time.perf_counter() - started) * 1000))
    return {
        "lines": lines,
        "items": items,
        "meta": {
            "backend": backend_name,
            "slices": slice_count,
            "rotated": rotated,
            "ms": elapsed_ms,
        },
    }


def _authorize(request: Request) -> None:
    token = os.environ.get("OCR_TOKEN", "")
    if not token and os.environ.get("OCR_ALLOW_LOCAL", "") == "1":
        return
    expected = "Bearer " + token
    if not hmac.compare_digest(request.headers.get("authorization", ""), expected):
        raise HTTPException(401, "Unauthorized")


async def _read_image_bytes(request: Request) -> bytes:
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > MAX_BYTES:
            raise HTTPException(413, "Image too large")
    raw = bytes(body)
    content_type = request.headers.get("content-type", "").lower()
    if "application/json" in content_type:
        try:
            payload = json.loads(raw.decode("utf-8"))
        except Exception:
            raise HTTPException(400, "Invalid JSON payload")
        b64 = payload.get("imageBase64") or payload.get("image")
        if not isinstance(b64, str) or not b64.strip():
            raise HTTPException(400, "Missing imageBase64")
        if "," in b64 and b64.startswith("data:"):
            b64 = b64.split(",", 1)[1]
        try:
            decoded = base64.b64decode(b64, validate=True)
        except (binascii.Error, ValueError):
            raise HTTPException(400, "Invalid base64 image")
        if len(decoded) > MAX_BYTES:
            raise HTTPException(413, "Image too large")
        return decoded
    return raw


async def _run_queued(request: Request, worker):
    global _in_flight
    _authorize(request)
    if _in_flight >= _max_queue():
        raise HTTPException(
            status_code=503,
            detail="OCR service busy, retry later",
            headers={"Retry-After": "2"},
        )
    _in_flight += 1
    try:
        raw = await _read_image_bytes(request)
        try:
            await asyncio.wait_for(lock.acquire(), timeout=_queue_timeout())
        except asyncio.TimeoutError:
            raise HTTPException(
                status_code=503,
                detail="OCR service busy, retry later",
                headers={"Retry-After": "2"},
            )
        try:
            return await asyncio.to_thread(worker, raw)
        finally:
            lock.release()
    finally:
        _in_flight -= 1


@app.post("/recognize")
async def ocr(request: Request):
    return await _run_queued(request, recognize)


@app.post("/recognize-receipt")
async def ocr_receipt(request: Request):
    return await _run_queued(request, recognize_receipt)


@app.get("/health")
def health():
    return {"ready": engine is not None, "backend": backend_name, "rec_type": rec_type}
