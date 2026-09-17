#include <SPI.h>
#include <LoRa.h>

#define SS 5
#define RST 14
#define DIO0 2

#define PACKET_TYPE_JPEG_CHUNK 0x11
#define UART_BUFFER_SIZE 600
#define CHUNK_HEADER_SIZE 13

const uint8_t MAGIC[4] = {'S', 'A', 'R', '1'};

uint8_t rxBuffer[UART_BUFFER_SIZE];

static uint16_t readUint16Be(const uint8_t *buffer, size_t offset) {
  return ((uint16_t)buffer[offset] << 8) | (uint16_t)buffer[offset + 1];
}

static uint32_t readUint32Be(const uint8_t *buffer, size_t offset) {
  return ((uint32_t)buffer[offset] << 24) |
         ((uint32_t)buffer[offset + 1] << 16) |
         ((uint32_t)buffer[offset + 2] << 8) |
         (uint32_t)buffer[offset + 3];
}

static uint32_t crc32ForRange(const uint8_t *buffer, size_t length) {
  uint32_t crc = 0xFFFFFFFFu;
  for (size_t i = 0; i < length; ++i) {
    crc ^= buffer[i];
    for (uint8_t bit = 0; bit < 8; ++bit) {
      bool carry = (crc & 1u) != 0u;
      crc >>= 1;
      if (carry) {
        crc ^= 0xEDB88320u;
      }
    }
  }
  return crc ^ 0xFFFFFFFFu;
}

static bool matchesMagic(const uint8_t *buffer, size_t len) {
  return len >= 4 && memcmp(buffer, MAGIC, 4) == 0;
}

static void forwardRawPacket(const uint8_t *buffer, size_t length) {
  // USB serial from ESP32 #2 to dashboard uses the exact packet bytes from the
  // Python protocol to preserve byte-safe parsing on the browser side.
  Serial.write(buffer, length);
}

static void handleTelemetryPacket(const uint8_t *buffer, size_t length) {
  if (length < 10) {
    return;
  }
  uint16_t payloadLength = readUint16Be(buffer, 4);
  size_t totalLength = 6 + payloadLength + 4;
  if (length < totalLength) {
    return;
  }

  uint32_t expectedCrc = readUint32Be(buffer, 6 + payloadLength);
  uint32_t actualCrc = crc32ForRange(buffer + 6, payloadLength);
  if (actualCrc != expectedCrc) {
    return;
  }

  // The packet is valid and is forwarded as raw binary to the dashboard so it can
  // parse the same framing without using String conversion.
  forwardRawPacket(buffer, totalLength);
}

static void handleImageChunkPacket(const uint8_t *buffer, size_t length) {
  if (length < CHUNK_HEADER_SIZE) {
    return;
  }
  if (buffer[0] != PACKET_TYPE_JPEG_CHUNK) {
    return;
  }

  uint16_t imageId = readUint16Be(buffer, 1);
  uint16_t chunkIndex = readUint16Be(buffer, 3);
  uint16_t totalChunks = readUint16Be(buffer, 5);
  uint16_t payloadLength = readUint16Be(buffer, 7);
  uint32_t payloadCrc = readUint32Be(buffer, 9);
  size_t totalLength = CHUNK_HEADER_SIZE + payloadLength;
  if (length < totalLength) {
    return;
  }

  // The receiver tracks the chunk metadata and forwards the raw bytes without
  // reconstructing the full JPEG on the ESP32. The browser handles the final
  // reassembly and image rendering.
  (void)imageId;
  (void)chunkIndex;
  (void)totalChunks;
  (void)payloadCrc;
  forwardRawPacket(buffer, totalLength);
}

void setup() {
  Serial.begin(115200);
  LoRa.setPins(SS, RST, DIO0);

  if (!LoRa.begin(433E6)) {
    while (1) { delay(1); }
  }
}

void loop() {
  int packetSize = LoRa.parsePacket();
  if (packetSize <= 0) {
    return;
  }

  memset(rxBuffer, 0, sizeof(rxBuffer));
  size_t bytesRead = 0;
  while (LoRa.available() && bytesRead < sizeof(rxBuffer)) {
    rxBuffer[bytesRead++] = (uint8_t)LoRa.read();
  }

  if (bytesRead == 0) {
    return;
  }

  if (matchesMagic(rxBuffer, bytesRead)) {
    handleTelemetryPacket(rxBuffer, bytesRead);
    return;
  }

  if (rxBuffer[0] == PACKET_TYPE_JPEG_CHUNK) {
    handleImageChunkPacket(rxBuffer, bytesRead);
    return;
  }

  // The receiver also tolerates a compact ASCII payload like NNPPP_ and passes it
  // through unchanged if it is observed on the LoRa link.
  bool isCompact = true;
  for (size_t i = 0; i < bytesRead; ++i) {
    if (rxBuffer[i] < '0' || rxBuffer[i] > '9') {
      if (i == 5 && rxBuffer[i] == '_') {
        continue;
      }
      isCompact = false;
      break;
    }
  }
  if (isCompact) {
    forwardRawPacket(rxBuffer, bytesRead);
  }
}
