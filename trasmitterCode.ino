#include <SPI.h>
#include <LoRa.h>

#define SS 5
#define RST 14
#define DIO0 2

#define UART_BUFFER_SIZE 512
#define PACKET_TYPE_JPEG_CHUNK 0x11
#define PACKET_TYPE_COMPACT 0x22
#define CHUNK_HEADER_SIZE 13

const uint8_t MAGIC[4] = {'S', 'A', 'R', '1'};

uint8_t uartBuffer[UART_BUFFER_SIZE];
size_t uartLen = 0;

static uint16_t readUint16Be(const uint8_t *buffer, size_t offset) {
  return ((uint16_t)buffer[offset] << 8) | (uint16_t)buffer[offset + 1];
}

static uint32_t readUint32Be(const uint8_t *buffer, size_t offset) {
  return ((uint32_t)buffer[offset] << 24) |
         ((uint32_t)buffer[offset + 1] << 16) |
         ((uint32_t)buffer[offset + 2] << 8) |
         (uint32_t)buffer[offset + 3];
}

static bool isTelemetryFrameHeader(const uint8_t *buffer, size_t len) {
  return len >= 6 && memcmp(buffer, MAGIC, 4) == 0;
}

static bool isCompactAsciiPacket(const uint8_t *buffer, size_t len) {
  if (len < 5) {
    return false;
  }
  for (size_t i = 0; i < len; ++i) {
    uint8_t value = buffer[i];
    if (value < '0' || value > '9') {
      return false;
    }
  }
  return true;
}

static bool parseAndForwardTelemetry() {
  if (!isTelemetryFrameHeader(uartBuffer, uartLen)) {
    return false;
  }
  uint16_t payloadLength = readUint16Be(uartBuffer, 4);
  size_t totalFrameLen = 6 + payloadLength + 4;
  if (uartLen < totalFrameLen) {
    return false;
  }

  // Pi -> UART -> ESP32 #1 -> LoRa
  // This packet already follows the Python protocol in comms/lora_send.py:
  // MAGIC (4 bytes), uint16 payloadLength, JSON payload, uint32 CRC32.
  // We forward the exact packet bytes without modification.
  LoRa.beginPacket();
  LoRa.write(uartBuffer, totalFrameLen);
  LoRa.endPacket();

  // Remove the forwarded frame from the UART buffer.
  memmove(uartBuffer, uartBuffer + totalFrameLen, uartLen - totalFrameLen);
  uartLen -= totalFrameLen;
  return true;
}

static bool parseAndForwardCompactPacket() {
  if (!isCompactAsciiPacket(uartBuffer, uartLen)) {
    return false;
  }
  size_t packetLen = uartLen;
  if (packetLen >= 6 && uartBuffer[5] == '_') {
    packetLen = 5;
  }
  if (packetLen == 0 || packetLen > 6) {
    return false;
  }

  // Compact packet compatibility: Python may emit NNPPP_ when using send_compact().
  // The canonical compact format is 5 digits; the trailing '_' is a separator only.
  uint8_t compactPacket[6];
  memset(compactPacket, 0, sizeof(compactPacket));
  for (size_t i = 0; i < packetLen; ++i) {
    compactPacket[i] = uartBuffer[i];
  }

  LoRa.beginPacket();
  LoRa.write(compactPacket, packetLen);
  LoRa.endPacket();

  if (uartLen > packetLen) {
    memmove(uartBuffer, uartBuffer + packetLen, uartLen - packetLen);
    uartLen -= packetLen;
  } else {
    uartLen = 0;
  }
  return true;
}

static bool parseAndForwardImageChunk() {
  if (uartLen < CHUNK_HEADER_SIZE) {
    return false;
  }
  uint8_t packetType = uartBuffer[0];
  if (packetType != PACKET_TYPE_JPEG_CHUNK) {
    return false;
  }

  uint16_t imageId = readUint16Be(uartBuffer, 1);
  uint16_t chunkIndex = readUint16Be(uartBuffer, 3);
  uint16_t totalChunks = readUint16Be(uartBuffer, 5);
  uint16_t payloadLength = readUint16Be(uartBuffer, 7);
  uint32_t payloadCrc = readUint32Be(uartBuffer, 9);
  size_t totalFrameLen = CHUNK_HEADER_SIZE + payloadLength;

  if (uartLen < totalFrameLen) {
    return false;
  }

  // Canonical JPEG chunk packet format from comms/lora_send.py:
  // BYTE 0  : packet type (0x11)
  // BYTE 1-2: imageId (uint16, big-endian)
  // BYTE 3-4: chunkIndex (uint16, big-endian)
  // BYTE 5-6: totalChunks (uint16, big-endian)
  // BYTE 7-8: payloadLength (uint16, big-endian)
  // BYTE 9-12: payloadCrc32 (uint32, big-endian)
  // BYTE 13..: binary JPEG bytes
  (void)imageId;
  (void)chunkIndex;
  (void)totalChunks;
  (void)payloadCrc;

  LoRa.beginPacket();
  LoRa.write(uartBuffer, totalFrameLen);
  LoRa.endPacket();

  memmove(uartBuffer, uartBuffer + totalFrameLen, uartLen - totalFrameLen);
  uartLen -= totalFrameLen;
  return true;
}

void setup() {
  Serial.begin(115200);
  LoRa.setPins(SS, RST, DIO0);

  if (!LoRa.begin(433E6)) {
    while (1) {
      delay(1);
    }
  }
}

void loop() {
  while (Serial.available() > 0 && uartLen < sizeof(uartBuffer)) {
    uartBuffer[uartLen++] = (uint8_t)Serial.read();
  }

  if (uartLen == 0) {
    return;
  }

  // For telemetry: MAGIC + uint16 length + payload + uint32 CRC32
  if (parseAndForwardTelemetry()) {
    return;
  }

  // For compact packets: ASCII digits with optional trailing separator
  if (parseAndForwardCompactPacket()) {
    return;
  }

  // For JPEG chunks: binary packet with a 9-byte header and payload bytes.
  if (parseAndForwardImageChunk()) {
    return;
  }

  // If the buffer is not a valid frame, keep only the newest bytes to avoid stale blocking.
  if (uartLen > 1) {
    memmove(uartBuffer, uartBuffer + 1, uartLen - 1);
    uartLen--;
  } else {
    uartLen = 0;
  }
}
