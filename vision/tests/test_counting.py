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


def test_counter_backpressure_raises_busy_when_queue_full_or_timed_out(monkeypatch):
    import threading
    import pytest
    from food_recognition import counting

    buffer = io.BytesIO()
    Image.new('RGB', (64, 64), 'white').save(buffer, 'PNG')
    encoded = base64.b64encode(buffer.getvalue()).decode()

    entered = threading.Event()
    release = threading.Event()

    def slow_predict(image, **kwargs):
        entered.set()
        release.wait(timeout=2.0)
        return [SimpleNamespace(boxes=None)]

    recognizer = SimpleNamespace(device='cpu', model=SimpleNamespace(predict=slow_predict))
    counting.configure_queue(1)
    try:
        worker = threading.Thread(target=lambda: count_payload(recognizer, {'imageBase64': encoded}))
        worker.start()
        assert entered.wait(timeout=1.0)
        with pytest.raises(counting.BusyError):
            count_payload(recognizer, {'imageBase64': encoded})
    finally:
        release.set()
        worker.join(timeout=2.0)
        counting.configure_queue()

    # Queue allows 2, but inference lock wait timeout expires quickly -> BusyError.
    monkeypatch.setenv('COUNT_QUEUE_TIMEOUT_SEC', '0.03')
    counting.configure_queue(2)
    counting._lock.acquire()
    try:
        with pytest.raises(counting.BusyError):
            count_payload(recognizer, {'imageBase64': encoded})
    finally:
        counting._lock.release()
        counting.configure_queue()


def test_server_returns_503_with_retry_after_when_counter_busy(monkeypatch):
    import json
    from http.server import ThreadingHTTPServer
    import threading
    from urllib.error import HTTPError
    from urllib.request import Request, urlopen
    from food_recognition import counting, server as srv

    monkeypatch.setattr(counting, 'count_payload', lambda *a, **kw: (_ for _ in ()).throw(counting.BusyError('服务繁忙')))
    monkeypatch.setattr(srv, 'SERVICE_TOKEN', '')

    class StubHandler(srv.VisionHandler):
        recognizer = SimpleNamespace(weights='stub', device='cpu')
        single = None
        trained = SimpleNamespace(device='cpu', model=None)

    httpd = ThreadingHTTPServer(('127.0.0.1', 0), StubHandler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        req = Request(
            f'http://127.0.0.1:{port}/count',
            data=json.dumps({'imageBase64': 'AAAA'}).encode('utf-8'),
            headers={'Content-Type': 'application/json'},
            method='POST',
        )
        try:
            urlopen(req, timeout=2.0)
            raise AssertionError('Expected HTTP 503')
        except HTTPError as err:
            assert err.code == 503
            assert err.headers.get('Retry-After') == '2'
            body = json.loads(err.read().decode('utf-8'))
            assert '繁忙' in body['error']
    finally:
        httpd.shutdown()
        httpd.server_close()
