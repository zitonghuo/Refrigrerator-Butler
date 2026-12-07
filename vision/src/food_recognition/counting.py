"""Detect instances, number their boxes, and deliberately discard class labels."""
import base64
import io
import os
import threading
from PIL import Image, ImageDraw, ImageOps

DEFAULT_COUNT_CONF = 0.25
_lock = threading.Lock()


def _count_conf() -> float:
    raw = os.environ.get('COUNT_CONF', '').strip()
    if not raw:
        return DEFAULT_COUNT_CONF
    try:
        value = float(raw)
    except ValueError:
        return DEFAULT_COUNT_CONF
    return value if 0.05 <= value <= 0.95 else DEFAULT_COUNT_CONF


def count_payload(recognizer, payload):
    encoded = payload.get('imageBase64')
    if not isinstance(encoded, str) or len(encoded) > 700000:
        raise ValueError('Expected a compressed image')
    raw = base64.b64decode(encoded, validate=True)
    with Image.open(io.BytesIO(raw)) as opened:
        if opened.width * opened.height > 16000000:
            raise ValueError('Image dimensions too large')
        image = ImageOps.exif_transpose(opened).convert('RGB')
    image.thumbnail((1280, 1280))
    # Class-agnostic NMS prevents differently named overlapping boxes being counted twice.
    with _lock:
        result = recognizer.model.predict(image, conf=_count_conf(), iou=0.5,
            agnostic_nms=True, max_det=40, device=recognizer.device,
            imgsz=640, verbose=False)[0]
    boxes = [] if result.boxes is None else result.boxes.xyxy.cpu().tolist()
    boxes.sort(key=lambda box: (box[1], box[0]))
    draw = ImageDraw.Draw(image)
    objects = []
    for index, box in enumerate(boxes, 1):
        x1, y1, x2, y2 = box
        draw.rectangle(box, outline='#00ff00', width=3)
        label = str(index)
        draw.rectangle((x1, y1, min(image.width, x1+35), min(image.height, y1+24)), fill='black')
        draw.text((x1+3, y1+2), label, fill='#00ff00', font_size=20)
        objects.append({'id': index})
    buffer = io.BytesIO()
    image.save(buffer, 'JPEG', quality=85)
    return {'engine': 'instance-counter', 'objects': objects,
            'imageBase64': base64.b64encode(buffer.getvalue()).decode('ascii')}
