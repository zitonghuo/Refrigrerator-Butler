import base64
import io
from types import SimpleNamespace
from PIL import Image
from food_recognition.counting import count_payload


def test_counter_discards_class_predictions_and_numbers_boxes():
    buffer = io.BytesIO()
    Image.new('RGB', (100, 100), 'white').save(buffer, 'PNG')
    calls = []
    def predict(image, **kwargs):
        calls.append(kwargs)
        xyxy = SimpleNamespace(cpu=lambda: SimpleNamespace(tolist=lambda: [[10,10,40,40],[50,50,90,90]]))
        return [SimpleNamespace(boxes=SimpleNamespace(xyxy=xyxy))]
    recognizer = SimpleNamespace(device='cpu', model=SimpleNamespace(predict=predict))
    result = count_payload(recognizer, {'imageBase64': base64.b64encode(buffer.getvalue()).decode()})
    assert result['objects'] == [{'id': 1}, {'id': 2}]
    assert calls[0]['agnostic_nms'] is True
    assert calls[0]['conf'] == 0.25
    assert Image.open(io.BytesIO(base64.b64decode(result['imageBase64']))).format == 'JPEG'
    assert result['engine'] == 'instance-counter'


def test_counter_conf_env_override_and_fallback(monkeypatch):
    buffer = io.BytesIO()
    Image.new('RGB', (100, 100), 'white').save(buffer, 'PNG')
    encoded = base64.b64encode(buffer.getvalue()).decode()
    confs = []

    def predict(image, **kwargs):
        confs.append(kwargs['conf'])
        return [SimpleNamespace(boxes=None)]

    recognizer = SimpleNamespace(device='cpu', model=SimpleNamespace(predict=predict))
    monkeypatch.setenv('COUNT_CONF', '0.30')
    count_payload(recognizer, {'imageBase64': encoded})
    monkeypatch.setenv('COUNT_CONF', 'invalid')
    count_payload(recognizer, {'imageBase64': encoded})
    assert confs == [0.30, 0.25]


def test_counter_suppresses_nested_mask_fragment_and_keeps_disjoint_masks():
    import numpy as np
    buffer = io.BytesIO()
    Image.new('RGB', (100, 100), 'white').save(buffer, 'PNG')
    m_big = np.zeros((20, 20), dtype=np.float32); m_big[2:12, 2:12] = 1.0
    m_frag = np.zeros((20, 20), dtype=np.float32); m_frag[4:9, 4:9] = 1.0
    m_other = np.zeros((20, 20), dtype=np.float32); m_other[12:18, 12:18] = 1.0
    # m_other overlaps m_big's bbox edge slightly, like an apple inside a banana curve, but masks are disjoint.
    boxes = SimpleNamespace(
        xyxy=SimpleNamespace(cpu=lambda: SimpleNamespace(tolist=lambda: [[10,10,60,60],[20,20,45,45],[55,55,90,90]])),
        conf=SimpleNamespace(cpu=lambda: SimpleNamespace(tolist=lambda: [0.9, 0.5, 0.8])),
    )
    masks = SimpleNamespace(
        data=SimpleNamespace(cpu=lambda: SimpleNamespace(numpy=lambda: np.stack([m_big, m_frag, m_other]))),
        xy=[np.array([[10,10],[60,10],[60,60],[10,60]]), np.array([[20,20],[45,20],[45,45]]), np.array([[55,55],[90,55],[90,90]])],
    )
    recognizer = SimpleNamespace(device='cpu', model=SimpleNamespace(predict=lambda image, **kw: [SimpleNamespace(boxes=boxes, masks=masks)]))
    result = count_payload(recognizer, {'imageBase64': base64.b64encode(buffer.getvalue()).decode()})
    assert result['objects'] == [{'id': 1}, {'id': 2}]
