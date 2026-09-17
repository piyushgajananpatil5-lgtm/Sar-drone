"""Portable module tests; no camera or serial hardware is required."""
from __future__ import annotations

import struct
import zlib
from pathlib import Path

import cv2
import numpy as np
import pytest
import yaml

from comms.lora_send import (LoRaSender, chunk_jpeg, decode_telemetry,
                            encode_telemetry, reassemble_jpeg)
from models.model1_stitching.stitch import Stitcher
from models.model2_detection.infer import Detection, Detector, make_compact_output
from models.model3_pathfinding.astar import detections_to_cost_grid, find_path
from pipeline.run_pipeline import load_config


def record(confidence: float) -> dict[str, object]:
    return {"class_id": 0, "class_name": "victim", "confidence": confidence, "bbox": [1, 2, 3, 4]}


def test_config_loading() -> None:
    config = load_config("config/config.yaml")
    assert config["model_backend"] == "pytorch"
    assert config["device"] == "cpu"
    assert config["model_path"].endswith("best.pt")


@pytest.mark.parametrize(("detections", "expected"), [
    ([], "00000"), ([record(0.91)], "01091"),
    ([record(0.65), record(0.40)], "02065"),
    ([record(0.08)] * 5, "05008"),
    ([record(0.63), record(0.87), record(0.72)], "03087"),
])
def test_compact_output_formats(detections: list[dict[str, object]], expected: str) -> None:
    result = make_compact_output(detections)
    assert result == expected
    assert isinstance(result, str) and len(result) == 5
    assert result.isdigit()


def test_detection_schema() -> None:
    output = Detection(1, 2, 3, 4, 0, "victim", 0.9).as_dict()
    assert output == {"class_id": 0, "class_name": "victim", "confidence": 0.9, "bbox": [1, 2, 3, 4]}


def test_detector_uses_cpu_and_configured_model() -> None:
    detector = Detector.from_config(load_config("config/config.yaml"))
    assert detector.device == "cpu" and detector.backend == "pytorch"


def test_detector_predicts_one_real_test_image() -> None:
    pytest.importorskip("ultralytics")
    config = load_config("config/config.yaml")
    image_path = next(Path("data/afo_small/images/test").glob("*.jpg"))
    image = cv2.imread(str(image_path))
    assert image is not None
    # Keep CI/laptop smoke testing fast; deployment still uses configured imgsz.
    detections = Detector(config["model_path"], config["confidence"], config["iou"], "cpu", "pytorch", 160).predict(image)
    assert isinstance(detections, list)
    assert all(item.class_id == 0 and item.class_name == "victim" and len(item.bbox) == 4 for item in detections)


def test_stitcher_validation_and_resize() -> None:
    with pytest.raises(ValueError, match="at least two"):
        Stitcher()([np.zeros((10, 10, 3), dtype=np.uint8)])
    assert Stitcher(resize_width=100).resize_width == 100


def test_astar_and_detection_grid() -> None:
    grid = [[0.0] * 5 for _ in range(5)]
    grid[2][1:4] = [float("inf")] * 3
    path = find_path(grid, (0, 0), (4, 4))
    assert path[0] == (0, 0) and path[-1] == (4, 4)
    victim_grid = detections_to_cost_grid([record(0.9)], (4, 4))
    assert len(victim_grid) == 4
    assert victim_grid[2][2] == 100.0
    assert any(cell >= 100.0 for row in victim_grid for cell in row)


def test_astar_plans_toward_detected_victim() -> None:
    victim = {"class_name": "victim", "bbox": [0.0, 0.0, 2.0, 2.0]}
    grid = detections_to_cost_grid([victim], (4, 4))
    assert grid[1][1] == 100.0
    assert any(cell >= 100.0 for row in grid for cell in row)

    grid2 = detections_to_cost_grid([{"class_name": "victim", "bbox": [0.0, 0.0, 0.5, 0.5]}], (4, 4))
    assert grid2[0][0] == 100.0


def test_lora_without_hardware() -> None:
    sender = LoRaSender(port="/dev/ttyUSB0")
    assert sender.encode({"event": "test", "gps": [1.0, 2.0]})[:4] == b"SAR1"
    with pytest.raises(ValueError):
        sender.send_compact("123")
    assert LoRaSender.send_compact.__defaults__ == (b"_",)


def test_telemetry_packet_round_trip() -> None:
    payload = {"event": "detections", "victim_count": 2, "confidence": 0.91, "path": [[0, 0], [1, 1]]}
    encoded = encode_telemetry(payload)
    assert encoded[:4] == b"SAR1"
    decoded = decode_telemetry(encoded)
    assert decoded["victim_count"] == 2
    assert decoded["confidence"] == 0.91
    assert decoded["path"] == [[0, 0], [1, 1]]


def test_jpeg_chunk_round_trip() -> None:
    image = b"\xff\xd8JPEGDATA\xff\xd9" * 8
    chunks = chunk_jpeg(image, image_id=7, max_chunk_size=20)
    assert chunks
    assert all(len(chunk) >= 13 for chunk in chunks)
    packet_type, image_id, chunk_index, total_chunks, payload_length, chunk_crc = struct.unpack("!BHHHHI", chunks[0][:13])
    assert packet_type == 0x11
    assert image_id == 7
    assert total_chunks == len(chunks)
    assert payload_length == len(chunks[0][13:])
    assert chunk_crc == (zlib.crc32(chunks[0][13:]) & 0xFFFFFFFF)
    assert reassemble_jpeg(chunks) == image

    corrupted = bytearray(chunks[0])
    corrupted[-1] ^= 0xFF
    assert reassemble_jpeg([bytes(corrupted)] + chunks[1:]) == b""


def test_detection_grid_uses_image_size() -> None:
    victim = {"class_name": "victim", "bbox": [100.0, 120.0, 250.0, 200.0]}
    grid = detections_to_cost_grid([victim], (32, 32), image_size=(400, 300))
    assert grid[17][14] == 100.0
