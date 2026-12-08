"""Detect instances, number their contours/boxes, and deliberately discard class labels."""
import base64
from contextlib import contextmanager
import io
import os
import threading
import numpy as np
from PIL import Image, ImageDraw, ImageOps

DEFAULT_COUNT_CONF = 0.25
DEFAULT_MAX_QUEUE = 4
DEFAULT_QUEUE_TIMEOUT_SEC = 5.0
MASK_IOU_THRESHOLD = 0.45
MASK_CONTAIN_THRESHOLD = 0.85
_lock = threading.Lock()


class BusyError(RuntimeError):
    """Raised when the counting inference queue is full or wait times out."""


def _int_env(name: str, default: int, minimum: int = 1, maximum: int = 64) -> int:
    raw = os.environ.get(name, '').strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return max(minimum, min(maximum, value))


def _float_env(name: str, default: float, minimum: float = 0.01, maximum: float = 60.0) -> float:
    raw = os.environ.get(name, '').strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError:
        return default
    return max(minimum, min(maximum, value))


_queue_limit = _int_env('COUNT_MAX_QUEUE', DEFAULT_MAX_QUEUE)
_queue_sem = threading.BoundedSemaphore(_queue_limit)


def configure_queue(max_queue: int | None = None) -> int:
    """Reinitialize the bounded request gate from argument or COUNT_MAX_QUEUE."""
    global _queue_limit, _queue_sem
    limit = _int_env('COUNT_MAX_QUEUE', DEFAULT_MAX_QUEUE) if max_queue is None else max(1, min(64, int(max_queue)))
    _queue_limit = limit
    _queue_sem = threading.BoundedSemaphore(limit)
    return limit


@contextmanager
def _inference_slot():
    sem = _queue_sem
    if not sem.acquire(blocking=False):
        raise BusyError('计数服务繁忙，请稍后重试')
    try:
        yield
    finally:
        sem.release()


def _count_conf() -> float:
    raw = os.environ.get('COUNT_CONF', '').strip()
    if not raw:
        return DEFAULT_COUNT_CONF
    try:
        value = float(raw)
    except ValueError:
        return DEFAULT_COUNT_CONF
    return value if 0.05 <= value <= 0.95 else DEFAULT_COUNT_CONF


def _box_overlap(a, b) -> float:
    ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])
    ix2, iy2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    aa = max(1e-9, (a[2] - a[0]) * (a[3] - a[1]))
    bb = max(1e-9, (b[2] - b[0]) * (b[3] - b[1]))
    return inter / (aa + bb - inter + 1e-9)


def _select_instances(result):
    if result.boxes is None:
        return []
    boxes = result.boxes.xyxy.cpu().tolist()
    confs_attr = getattr(result.boxes, 'conf', None)
    confs = confs_attr.cpu().tolist() if confs_attr is not None else [1.0] * len(boxes)
    masks_obj = getattr(result, 'masks', None)
    masks = (masks_obj.data.cpu().numpy() > 0.5) if masks_obj is not None and getattr(masks_obj, 'data', None) is not None else [None] * len(boxes)
    polys = masks_obj.xy if masks_obj is not None and getattr(masks_obj, 'xy', None) is not None else [None] * len(boxes)

    order = sorted(range(len(boxes)), key=lambda i: -float(confs[i]))
    kept = []
    for idx in order:
        box, mask, poly = boxes[idx], masks[idx], polys[idx]
        duplicate = False
        for k_box, k_mask, _ in kept:
            if mask is not None and k_mask is not None and _box_overlap(box, k_box) > 0.02:
                inter = float(np.logical_and(mask, k_mask).sum())
                if inter > 0:
                    union = float(np.logical_or(mask, k_mask).sum())
                    min_area = float(min(mask.sum(), k_mask.sum()))
                    if (union > 0 and inter / union >= MASK_IOU_THRESHOLD) or (min_area > 0 and inter / min_area >= MASK_CONTAIN_THRESHOLD):
                        duplicate = True
                        break
        if not duplicate:
            kept.append((box, mask, poly))
    kept.sort(key=lambda item: (item[0][1], item[0][0]))
    return kept


def _place_badge(box, badge_w, badge_h, img_w, img_h, placed):
    x1, y1, x2, y2 = box
    candidates = [
        (x1, y1 - badge_h),
        (x1, y1),
        (x2 - badge_w, y1 - badge_h),
        (x2 - badge_w, y1),
        (x1, y2),
        (0.5 * (x1 + x2 - badge_w), 0.5 * (y1 + y2 - badge_h)),
    ]
    best_rect = None
    best_overlap = float('inf')
    for cx, cy in candidates:
        rx1 = max(0, min(int(round(cx)), max(0, img_w - badge_w)))
        ry1 = max(0, min(int(round(cy)), max(0, img_h - badge_h)))
        rect = (rx1, ry1, rx1 + badge_w, ry1 + badge_h)
        overlap = sum(
            max(0, min(rect[2], p[2]) - max(rect[0], p[0])) * max(0, min(rect[3], p[3]) - max(rect[1], p[1]))
            for p in placed
        )
        if overlap == 0:
            return rect
        if overlap < best_overlap:
            best_overlap = overlap
            best_rect = rect
    return best_rect


MAX_BATCH_FRAMES = 5


def _render_counted_frame(recognizer, encoded, max_input_b64=700000, max_output_b64=None):
    if not isinstance(encoded, str) or not encoded or len(encoded) > max_input_b64:
        raise ValueError('Expected a compressed image')
    raw = base64.b64decode(encoded, validate=True)
    with Image.open(io.BytesIO(raw)) as opened:
        if opened.width * opened.height > 16000000:
            raise ValueError('Image dimensions too large')
        image = ImageOps.exif_transpose(opened).convert('RGB')
    image.thumbnail((1280, 1280))
    # Class-agnostic NMS prevents differently named overlapping boxes being counted twice.
    timeout = _float_env('COUNT_QUEUE_TIMEOUT_SEC', DEFAULT_QUEUE_TIMEOUT_SEC)
    if not _lock.acquire(timeout=timeout):
        raise BusyError('计数服务排队超时，请稍后重试')
    try:
        result = recognizer.model.predict(image, conf=_count_conf(), iou=0.5,
            agnostic_nms=True, max_det=40, device=recognizer.device,
            imgsz=640, verbose=False)[0]
    finally:
        _lock.release()
    instances = _select_instances(result)
    draw = ImageDraw.Draw(image)
    scale = max(0.6, max(image.width, image.height) / 960.0)
    line_w = max(2, int(round(3 * scale)))
    font_size = max(14, min(32, int(round(20 * scale))))
    pad_x = max(4, int(round(5 * scale)))
    pad_y = max(2, int(round(3 * scale)))
    placed = []
    objects = []
    for index, (box, _, poly) in enumerate(instances, 1):
        if poly is not None and len(poly) >= 3:
            pts = [(float(p[0]), float(p[1])) for p in poly]
            pts.append(pts[0])
            draw.line(pts, fill='#00ff00', width=line_w, joint='curve')
        else:
            draw.rectangle(box, outline='#00ff00', width=line_w)
        label = str(index)
        tb = draw.textbbox((0, 0), label, font_size=font_size)
        tw, th = tb[2] - tb[0], tb[3] - tb[1]
        badge_w = tw + pad_x * 2
        badge_h = th + pad_y * 2
        rect = _place_badge(box, badge_w, badge_h, image.width, image.height, placed)
        placed.append(rect)
        draw.rectangle(rect, fill='black', outline='#00ff00', width=max(1, line_w // 2))
        draw.text((rect[0] + pad_x - tb[0], rect[1] + pad_y - tb[1]), label, fill='#00ff00', font_size=font_size)
        objects.append({'id': index})

    out_b64 = None
    qualities = (85,) if max_output_b64 is None else (80, 68, 56, 44, 34)
    for q in qualities:
        buffer = io.BytesIO()
        image.save(buffer, 'JPEG', quality=q)
        out_b64 = base64.b64encode(buffer.getvalue()).decode('ascii')
        if max_output_b64 is None or len(out_b64) <= max_output_b64:
            break
    return objects, out_b64


def count_payload(recognizer, payload):
    with _inference_slot():
        objects, out_b64 = _render_counted_frame(recognizer, payload.get('imageBase64'))
        return {'engine': 'instance-counter', 'objects': objects, 'imageBase64': out_b64}


def count_batch_payload(recognizer, payload):
    images = payload.get('images')
    if not isinstance(images, list) or not (1 <= len(images) <= MAX_BATCH_FRAMES):
        raise ValueError(f'Expected 1 to {MAX_BATCH_FRAMES} compressed images')
    total_in = sum(len(item) for item in images if isinstance(item, str))
    if total_in > 700000:
        raise ValueError('Total batch image payload too large')
    with _inference_slot():
        frames = []
        for index, encoded in enumerate(images, 1):
            objects, out_b64 = _render_counted_frame(
                recognizer, encoded, max_input_b64=240000, max_output_b64=260000
            )
            frames.append({'frame': index, 'objects': objects, 'imageBase64': out_b64})
        return {'engine': 'instance-counter-batch', 'frames': frames}
