from __future__ import annotations

import argparse
import base64
import binascii
import json
import os
import secrets
import shutil
import traceback
from collections import defaultdict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from .hybrid import HybridFoodRecognizer
from . import catalog
from .service import DEFAULT_WEIGHTS, RUNTIME_CONFIG_DIR, SERVICE_ROOT, FoodRecognizer


GENERIC_LABELS = {"food", "food-drinks"}
# Keep the new DFV16 checkpoint as the preferred default, but fall back to the
# previous model when only the older download is present.
def _default_produce_weights() -> Path:
    candidates = [
        SERVICE_ROOT / "weights" / "fruits_vegetables_yolov8m_seg_expanded_v4.pt",
        SERVICE_ROOT / "weights" / "fruits_vegetables_yolov8m_seg_dfv16_v3.pt",
        SERVICE_ROOT / "weights" / "fruits_vegetables_yolov8m_seg_aicook_v1.pt",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return candidates[0]

# 运行期目录可用 FRIDGE_VISION_RUNTIME_DIR 指定，容器里挂载可写卷即可。
FRAME_ROOT = RUNTIME_CONFIG_DIR / "frames"
FRAME_ROOT.mkdir(parents=True, exist_ok=True)
MAX_REQUEST_BYTES = int(
    os.environ.get("FRIDGE_VISION_MAX_BYTES", str(28 * 1024 * 1024))
)
# 可选鉴权：面向公网部署时设置，小程序/后端在 Authorization 头里带上 Bearer。
SERVICE_TOKEN = os.environ.get("FRIDGE_VISION_TOKEN", "").strip()


def image_suffix(data: bytes) -> str:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if data.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return ".webp"
    if data.startswith(b"BM"):
        return ".bmp"
    return ".jpg"


def aggregate_candidates(
    detections: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Merge repeated labels while preserving the maximum simultaneous count."""
    if not detections:
        return []

    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for detection in detections:
        label = detection["label"]
        if label not in GENERIC_LABELS:
            grouped[detection["display_name"]].append(detection)

    candidates = []
    for name, items in grouped.items():
        best = max(items, key=lambda item: item["confidence"])
        catalog_item = catalog.find_class(best["label"]) or {}
        candidates.append(
            {
                "name": name,
                "quantity": len(items),
                "unit": catalog_item.get("default_unit", "个"),
                "location": catalog_item.get("default_storage", "冷藏"),
                "expiry": "",
                "confidence": best["confidence"],
                "bbox_xyxy": best["bbox_xyxy"],
                "canonical_id": catalog_item.get("id", best["label"]),
                "category": catalog_item.get("category", ""),
                "aliases_zh": catalog_item.get("aliases_zh", []),
                "storage_options": catalog_item.get("storage", ["冷藏"]),
                "shelf_life_days": catalog_item.get("shelf_life_days", {}),
                "countable": catalog_item.get("countable", True),
            }
        )
    return sorted(candidates, key=lambda item: item["confidence"], reverse=True)


def recognize_payload(
    recognizer: FoodRecognizer,
    payload: dict[str, Any],
    single=None,
    trained=None,
) -> dict[str, Any]:
    requested_model = payload.get("model")
    if requested_model not in (None, "trained"):
        raise ValueError("不支持的识别模型")
    if requested_model == "trained":
        if trained is None:
            raise ValueError("自训练模型尚未加载")
        if payload.get("kind") != "photo":
            raise ValueError("自训练模型入口目前支持照片识别")
        recognizer = trained
    kind = payload.get("kind")
    if kind == "single" and single is None:
        raise ValueError("当前服务未配置单品参考模型")
    if kind not in {"photo", "video", "single"}:
        raise ValueError("当前本地模型只支持照片和视频，小票识别尚未接入")

    images = payload.get("images")
    if not isinstance(images, list) or not images:
        raise ValueError("没有收到可识别的图片")
    if kind in {"photo", "single"} and len(images) != 1:
        raise ValueError("照片入口只能提交一张图片")

    per_frame: list[list[dict[str, Any]]] = []
    root = FRAME_ROOT / f"request-{secrets.token_hex(8)}"
    root.mkdir(parents=True, exist_ok=False)
    try:
        for index, encoded in enumerate(images):
            if not isinstance(encoded, str) or not encoded:
                raise ValueError("图片数据格式不正确")
            raw = base64.b64decode(encoded, validate=True)
            image_path = root / f"frame-{index:03d}{image_suffix(raw)}"
            image_path.write_bytes(raw)
            if kind == "single":
                return {"candidates": single.predict(image_path), "meta": {"frames": 1, "mode": "single"}}
            result = recognizer.predict_image(image_path)
            per_frame.append([candidate.__dict__ for candidate in result.candidates])
    finally:
        shutil.rmtree(root, ignore_errors=True)

    # For video frames, use the largest simultaneous count for each label.
    # This avoids multiplying one food item by the number of sampled frames.
    if kind == "video" and per_frame:
        combined: list[dict[str, Any]] = []
        all_names = {
            candidate["display_name"]
            for frame in per_frame
            for candidate in frame
            if candidate["label"] not in GENERIC_LABELS
        }
        for name in all_names:
            matching_frames: list[list[dict[str, Any]]] = []
            for frame in per_frame:
                matches = [
                    candidate
                    for candidate in frame
                    if candidate["display_name"] == name
                ]
                if matches:
                    matching_frames.append(matches)
            if not matching_frames:
                continue
            best_frame = max(matching_frames, key=len)
            combined.extend(best_frame)
        detections = combined
    else:
        detections = [candidate for frame in per_frame for candidate in frame]

    return {
        "candidates": aggregate_candidates(detections),
        "meta": {
            "engine": "trained" if requested_model == "trained" else "default",
            "model": str(recognizer.weights),
            "device": recognizer.device,
            "frames": len(images),
        },
    }


class VisionHandler(BaseHTTPRequestHandler):
    single = None
    trained = None
    recognizer: FoodRecognizer

    def log_message(self, *args: Any) -> None:
        return

    def send_json(
        self,
        status: int,
        payload: dict[str, Any],
        headers: dict[str, str] | None = None,
    ) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        if headers:
            for key, value in headers.items():
                self.send_header(key, value)
        self.end_headers()
        self.wfile.write(raw)

    def authorized(self) -> bool:
        if not SERVICE_TOKEN:
            return True
        header = self.headers.get("Authorization", "")
        if secrets.compare_digest(header, "Bearer " + SERVICE_TOKEN):
            return True
        self.send_json(401, {"error": "识别服务鉴权失败"})
        return False

    def do_GET(self) -> None:
        if self.path == "/health":
            # 健康检查保持开放，方便容器探针与后端自动发现。
            self.send_json(
                200,
                {
                    "status": "ok",
                    "model": str(self.recognizer.weights),
                    "device": self.recognizer.device,
                    "runtime": str(RUNTIME_CONFIG_DIR),
                    "auth_required": bool(SERVICE_TOKEN),
                },
            )
            return
        if self.path == "/":
            self.send_json(
                200,
                {
                    "service": "fridge-food-recognition",
                    "endpoints": ["GET /health", "GET /catalog", "POST /recognize"],
                    "kinds": ["photo", "video"],
                    "auth_required": bool(SERVICE_TOKEN),
                },
            )
            return
        if not self.authorized():
            return
        if self.path == "/catalog":
            self.send_json(200, catalog.export_catalog())
            return
        self.send_json(404, {"error": "接口不存在"})

    def do_POST(self) -> None:
        if os.environ.get('COUNT_ONLY') == 'true' and self.path != '/count':
            self.send_json(404, {'error': 'This service only provides instance counting'})
            return
        if self.path not in {"/recognize", "/count", "/count-video"}:
            self.send_json(404, {"error": "接口不存在"})
            return
        if not self.authorized():
            return

        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= MAX_REQUEST_BYTES:
                raise ValueError("文件过大，请使用 20 MB 以内的素材")
            payload = json.loads(self.rfile.read(size))
            if not isinstance(payload, dict):
                raise ValueError("请求必须是对象")
            if self.path == "/count":
                from .counting import count_batch_payload, count_payload
                if self.trained is None:
                    raise ValueError('Counting model is not loaded')
                if 'images' in payload and 'imageBase64' not in payload:
                    self.send_json(200, count_batch_payload(self.trained, payload))
                else:
                    self.send_json(200, count_payload(self.trained, payload))
            elif self.path == "/count-video":
                from .counting import count_batch_payload
                from .video import extract_video_bytes
                if self.trained is None:
                    raise ValueError('Counting model is not loaded')
                encoded_video = payload.get('videoBase64')
                if not isinstance(encoded_video, str) or not encoded_video:
                    raise ValueError('Expected videoBase64 payload')
                max_frames = payload.get('maxFrames')
                if max_frames is not None and (not isinstance(max_frames, int) or isinstance(max_frames, bool)):
                    raise ValueError('maxFrames must be an integer')
                extracted = extract_video_bytes(
                    base64.b64decode(encoded_video, validate=True),
                    max_frames=max_frames,
                )
                counted = count_batch_payload(
                    self.trained,
                    {'images': [f['imageBase64'] for f in extracted['frames']]},
                )
                for row, src in zip(counted['frames'], extracted['frames']):
                    row['timestamp_sec'] = src['timestamp_sec']
                    row['sharpness'] = src['sharpness']
                counted['videoMeta'] = extracted['meta']
                self.send_json(200, counted)
            else:
                self.send_json(200, recognize_payload(self.recognizer, payload, self.single, self.trained))
        except (ValueError, TypeError, binascii.Error, json.JSONDecodeError) as error:
            self.send_json(400, {"error": str(error) or "识别请求格式不正确"})
        except Exception as error:
            from .counting import BusyError
            if isinstance(error, BusyError):
                self.send_json(
                    503,
                    {"error": str(error) or "计数服务繁忙，请稍后重试"},
                    headers={"Retry-After": "2"},
                )
                return
            traceback.print_exc()
            self.send_json(500, {"error": "本地模型识别失败，请查看识别服务日志"})


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Local food recognition HTTP service.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--single-weights", type=Path)
    parser.add_argument("--single-references", type=Path)
    parser.add_argument("--port", type=int, default=8770)
    parser.add_argument("--weights", type=Path, default=DEFAULT_WEIGHTS)
    parser.add_argument("--scene-weights", type=Path,
                        help="Optional COCO detector for five produce classes in everyday photos (hybrid backend)")
    parser.add_argument(
        "--produce-weights",
        type=Path,
        default=_default_produce_weights(),
    )
    parser.add_argument(
        "--backend",
        choices=["trained", "hybrid", "general", "world"],
        default="hybrid",
    )
    parser.add_argument(
        "--world-weights",
        type=Path,
        default=SERVICE_ROOT / "weights" / "yolov8s-worldv2.pt",
    )
    parser.add_argument("--device", default="auto")
    parser.add_argument("--conf", type=float, default=0.35)
    parser.add_argument("--iou", type=float, default=0.5)
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--agnostic-nms", action="store_true")
    parser.add_argument("--augment", action="store_true")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.backend == "hybrid":
        recognizer = HybridFoodRecognizer(
            args.produce_weights,
            args.weights,
            scene_weights=args.scene_weights,
            device=args.device,
            produce_confidence=args.conf,
            general_confidence=0.25,
            iou_threshold=args.iou,
            image_size=args.imgsz,
            agnostic_nms=args.agnostic_nms,
            augment=args.augment,
        )
    elif args.backend == "world":
        from .open_vocab import OpenVocabularyRecognizer

        prompts, label_map = catalog.world_vocabulary()
        recognizer = OpenVocabularyRecognizer(
            args.world_weights,
            prompts=prompts,
            label_map=label_map,
            device=args.device,
            confidence_threshold=args.conf,
            iou_threshold=args.iou,
            image_size=args.imgsz,
        )
    else:
        recognizer = FoodRecognizer(
            args.produce_weights if args.backend == "trained" else args.weights,
            device=args.device,
            confidence_threshold=args.conf,
            iou_threshold=args.iou,
            image_size=args.imgsz,
            agnostic_nms=args.agnostic_nms,
            augment=args.augment,
        )
    VisionHandler.recognizer = recognizer
    if args.backend == "trained":
        VisionHandler.trained = recognizer
    elif args.backend == "hybrid":
        VisionHandler.trained = recognizer.produce
    else:
        VisionHandler.trained = None
    if bool(args.single_weights) != bool(args.single_references):
        raise ValueError("Specify both --single-weights and --single-references")
    if args.single_weights:
        from .single_food import SingleFoodRecognizer
        VisionHandler.single = SingleFoodRecognizer(args.single_weights, args.single_references)
    server = ThreadingHTTPServer((args.host, args.port), VisionHandler)
    print(
        f"Food recognition service ready on http://{args.host}:{args.port} "
        f"(device={recognizer.device}, runtime={RUNTIME_CONFIG_DIR}, "
        f"auth={'on' if SERVICE_TOKEN else 'off'})",
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
