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
    assert Image.open(io.BytesIO(base64.b64decode(result['imageBase64']))).format == 'JPEG'
    assert result['engine'] == 'instance-counter'
