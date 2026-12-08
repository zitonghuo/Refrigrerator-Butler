from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import app as ocr_app  # noqa: E402


def test_ocr_returns_503_with_retry_after_when_queue_saturated(monkeypatch):
    monkeypatch.setenv("OCR_ALLOW_LOCAL", "1")
    monkeypatch.setenv("OCR_TOKEN", "")
    monkeypatch.setenv("OCR_MAX_QUEUE", "1")

    async def scenario():
        transport = httpx.ASGITransport(app=ocr_app.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            prev = ocr_app._in_flight
            ocr_app._in_flight = 1
            try:
                res = await client.post("/recognize-receipt", content=b"fake")
            finally:
                ocr_app._in_flight = prev
            assert res.status_code == 503
            assert res.headers.get("retry-after") == "2"

    asyncio.run(scenario())


def test_ocr_returns_503_when_lock_wait_times_out(monkeypatch):
    monkeypatch.setenv("OCR_ALLOW_LOCAL", "1")
    monkeypatch.setenv("OCR_TOKEN", "")
    monkeypatch.setenv("OCR_MAX_QUEUE", "2")
    monkeypatch.setenv("OCR_QUEUE_TIMEOUT_SEC", "0.03")

    async def scenario():
        transport = httpx.ASGITransport(app=ocr_app.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            await ocr_app.lock.acquire()
            try:
                res = await client.post("/recognize", content=b"fake")
            finally:
                ocr_app.lock.release()
            assert res.status_code == 503
            assert res.headers.get("retry-after") == "2"
            assert ocr_app._in_flight == 0

    asyncio.run(scenario())
