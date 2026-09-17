"""Compact, framed serial transport for LoRa telemetry and JPEG chunking.

Protocol summary:
- Telemetry packets begin with the fixed magic header ``SAR1``.
- The packet then contains a 2-byte length, UTF-8 JSON payload, and CRC32.
- Compact detection packets are five ASCII digits: ``NNPPP`` where ``NN`` is the
  victim count and ``PPP`` is the best confidence percentage (0-100).
- JPEG data is transmitted as binary chunks with a small header and payload length;
  the receiving side reassembles the chunks in order.
"""
from __future__ import annotations

import json
import math
import struct
import zlib
from dataclasses import dataclass
from typing import Any, Mapping, Sequence

import serial

MAGIC = b"SAR1"
_HEADER = struct.Struct("!4sH")
_CRC = struct.Struct("!I")

_IMAGE_CHUNK = 0x11
_CHUNK_HEADER = struct.Struct("!BHHHHI")
_CHUNK_PAYLOAD_OFFSET = _CHUNK_HEADER.size


def _normalise_confidence(value: Any) -> float:
    score = float(value)
    if score < 0.0:
        return 0.0
    if score > 1.0:
        return 1.0
    return score


def compact_output_for_detections(detections: Sequence[Mapping[str, Any]] | Sequence[object]) -> str:
    """Return a five-character compact packet: ``NNPPP``."""
    count = len(detections)
    if count < 0:
        raise ValueError("detection count cannot be negative")
    if count > 99:
        raise ValueError("compact output supports at most 99 detections")
    if count == 0:
        return "00000"
    best_confidence = 0.0
    for detection in detections:
        if detection is None:
            continue
        if isinstance(detection, Mapping):
            confidence = detection.get("confidence", 0.0)
        else:
            confidence = getattr(detection, "confidence", 0.0)
        best_confidence = max(best_confidence, float(confidence))
    percent = round(_normalise_confidence(best_confidence) * 100.0)
    return f"{count:02d}{percent:03d}"


def encode_telemetry(payload: Mapping[str, Any]) -> bytes:
    """Encode a SAR telemetry packet. Payload is JSON with a CRC32 trailer."""
    body = json.dumps(payload, separators=(",", ":"), allow_nan=False, sort_keys=True).encode("utf-8")
    if len(body) > 65535:
        raise ValueError(f"payload is {len(body)} bytes; limit is 65535")
    return _HEADER.pack(MAGIC, len(body)) + body + _CRC.pack(zlib.crc32(body) & 0xFFFFFFFF)


def decode_telemetry(packet: bytes) -> dict[str, Any]:
    """Decode a telemetry packet back to its original JSON object."""
    if len(packet) < _HEADER.size + _CRC.size:
        raise ValueError("packet is too short to contain SAR telemetry")
    magic, length = _HEADER.unpack(packet[: _HEADER.size])
    if magic != MAGIC:
        raise ValueError("invalid packet magic")
    body_start = _HEADER.size
    body_end = body_start + length
    crc_end = body_end + _CRC.size
    if len(packet) < crc_end:
        raise ValueError("packet length does not match payload length")
    body = packet[body_start:body_end]
    stored_crc = _CRC.unpack(packet[body_end:crc_end])[0]
    calculated_crc = zlib.crc32(body) & 0xFFFFFFFF
    if stored_crc != calculated_crc:
        raise ValueError("CRC mismatch")
    return json.loads(body.decode("utf-8"))


def chunk_jpeg(image: bytes, image_id: int = 1, max_chunk_size: int = 240) -> list[bytes]:
    """Split a JPEG payload into binary chunks with metadata.

    Final canonical JPEG chunk format:
    - byte 0: packet type (0x11)
    - bytes 1-2: image_id (uint16, big-endian)
    - bytes 3-4: chunk_index (uint16, big-endian)
    - bytes 5-6: total_chunks (uint16, big-endian)
    - bytes 7-8: payload_length (uint16, big-endian)
    - bytes 9-12: payload_crc32 (uint32, big-endian)
    - bytes 13+: JPEG payload bytes
    """
    if not isinstance(image, (bytes, bytearray)):
        raise TypeError("image must be bytes-like")
    image_bytes = bytes(image)
    if not image_bytes:
        raise ValueError("image data cannot be empty")
    if max_chunk_size <= 0:
        raise ValueError("max_chunk_size must be positive")
    total_chunks = int(math.ceil(len(image_bytes) / max_chunk_size))
    chunks: list[bytes] = []
    for index in range(total_chunks):
        payload = image_bytes[index * max_chunk_size:(index + 1) * max_chunk_size]
        payload_crc = zlib.crc32(payload) & 0xFFFFFFFF
        header = struct.pack("!BHHHHI", _IMAGE_CHUNK, image_id, index, total_chunks, len(payload), payload_crc)
        chunks.append(header + payload)
    return chunks


def reassemble_jpeg(chunks: Sequence[bytes]) -> bytes:
    """Rebuild a JPEG image from binary chunks produced by ``chunk_jpeg``."""
    merged: dict[int, bytes] = {}
    expected_total: int | None = None
    image_id: int | None = None
    for chunk in chunks:
        if len(chunk) < _CHUNK_HEADER.size:
            continue
        packet_type, chunk_image_id, chunk_index, total_chunks, payload_length, chunk_crc = _CHUNK_HEADER.unpack(chunk[: _CHUNK_HEADER.size])
        if packet_type != _IMAGE_CHUNK:
            continue
        if image_id is None:
            image_id = chunk_image_id
        elif image_id != chunk_image_id:
            continue
        if expected_total is None:
            expected_total = total_chunks
        elif expected_total != total_chunks:
            return b""
        payload = chunk[_CHUNK_HEADER.size : _CHUNK_HEADER.size + payload_length]
        if len(payload) != payload_length:
            continue
        if (zlib.crc32(payload) & 0xFFFFFFFF) != chunk_crc:
            continue
        merged[chunk_index] = payload
    if expected_total is None or not merged:
        return b""
    if len(merged) != expected_total:
        return b""
    if any(index not in merged for index in range(expected_total)):
        return b""
    return b"".join(merged[index] for index in range(expected_total))


@dataclass
class LoRaSender:
    """Send length-limited JSON packets through a pyserial-compatible port."""

    port: str
    baudrate: int = 115200
    timeout_seconds: float = 1.0
    max_packet_bytes: int = 512

    def __post_init__(self) -> None:
        self._serial: serial.Serial | None = None

    def open(self) -> None:
        """Open the configured serial device."""
        if self._serial is None or not self._serial.is_open:
            self._serial = serial.Serial(self.port, self.baudrate, timeout=self.timeout_seconds)

    def close(self) -> None:
        """Close the serial device if it is open."""
        if self._serial is not None and self._serial.is_open:
            self._serial.close()

    def __enter__(self) -> "LoRaSender":
        self.open()
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def encode(self, payload: Mapping[str, Any]) -> bytes:
        """Encode a compact UTF-8 JSON payload with a CRC32 trailer."""
        return encode_telemetry(payload)

    def send(self, payload: Mapping[str, Any]) -> None:
        """Encode and transmit one packet, opening the port on first use."""
        self.open()
        assert self._serial is not None
        packet = self.encode(payload)
        written = self._serial.write(packet)
        if written != len(packet):
            raise IOError(f"serial write incomplete: {written}/{len(packet)} bytes")

    def send_compact(self, compact: str, framing: bytes = b"_") -> None:
        """Transmit a five-character compact detection result.

        The default underscore separates fixed-width messages on the receiver.
        A pure five-digit result is still the canonical value before framing.
        """
        if len(compact) != 5 or not compact.isdigit():
            raise ValueError("compact detection output must be exactly five digits")
        self.open()
        assert self._serial is not None
        packet = compact.encode("ascii") + framing
        written = self._serial.write(packet)
        if written != len(packet):
            raise IOError(f"serial write incomplete: {written}/{len(packet)} bytes")

    def send_event(self, event: str, gps: Sequence[float], detections: list[Mapping[str, Any]], waypoints: list[Sequence[float]]) -> None:
        """Transmit the standard SAR telemetry schema."""
        if len(gps) != 2:
            raise ValueError("gps must be [latitude, longitude]")
        best_confidence = max((float(item.get("confidence", 0.0)) for item in detections), default=0.0)
        payload: dict[str, Any] = {
            "event": event,
            "gps": list(gps),
            "victim_count": len(detections),
            "confidence": best_confidence,
            "detections": detections,
            "waypoints": waypoints,
        }
        self.send(payload)


__all__ = [
    "MAGIC",
    "LoRaSender",
    "chunk_jpeg",
    "compact_output_for_detections",
    "decode_telemetry",
    "encode_telemetry",
    "reassemble_jpeg",
]
