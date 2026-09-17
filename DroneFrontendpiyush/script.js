const SERIAL_MAGIC = [83, 65, 82, 49];
const JPEG_CHUNK_TYPE = 0x11;

const state = {
  mode: "real",
  serialPort: null,
  serialReader: null,
  serialBuffer: new Uint8Array(0),
  imageChunks: new Map(),
  receivedImageUrl: null,
  connection: {
    connected: false,
    baud: 115200,
    packetsReceived: 0,
    imagesReceived: 0,
    crcErrors: 0,
    invalidPackets: 0,
    bytesReceived: 0,
    lastPacketTime: null,
    lastPacketType: "N/A",
    lastPacketSize: 0,
    lastImageId: null,
    lastChunk: "N/A",
    lastCrcState: "N/A",
  },
  telemetry: {
    victim_count: null,
    confidence: null,
    detectionStatus: "WAITING FOR DATA",
    gpsLat: null,
    gpsLon: null,
    lastUpdate: null,
    path: [],
    detections: [],
  },
  snapshot: {
    status: "WAITING FOR SNAPSHOT",
    imageId: null,
    chunkCount: 0,
    totalChunks: 0,
    sizeKb: 0,
    receivedAt: null,
  },
  log: [],
};

const elements = {
  modeBadge: document.getElementById("modeBadge"),
  systemStatus: document.getElementById("systemStatus"),
  chainState: document.getElementById("chainState"),
  serialStatusChip: document.getElementById("serialStatusChip"),
  serialStateText: document.getElementById("serialStateText"),
  packetsReceived: document.getElementById("packetsReceived"),
  imagesReceived: document.getElementById("imagesReceived"),
  crcErrors: document.getElementById("crcErrors"),
  invalidPackets: document.getElementById("invalidPackets"),
  bytesReceived: document.getElementById("bytesReceived"),
  lastPacketTime: document.getElementById("lastPacketTime"),
  connectSerialBtn: document.getElementById("connectSerialBtn"),
  disconnectSerialBtn: document.getElementById("disconnectSerialBtn"),
  clearLogBtn: document.getElementById("clearLogBtn"),
  clock: document.getElementById("clock"),
  frameCount: document.getElementById("frame-count"),
  loraDot: document.getElementById("lora-dot"),
  lora: document.getElementById("tel-lora"),
  gpsDot: document.getElementById("gps-dot"),
  gps: document.getElementById("tel-gps"),
  battDot: document.getElementById("batt-dot"),
  battery: document.getElementById("tel-batt"),
  altDot: document.getElementById("alt-dot"),
  altitude: document.getElementById("tel-alt"),
  telemetryVictimCount: document.getElementById("telemetryVictimCount"),
  telemetryConfidence: document.getElementById("telemetryConfidence"),
  telemetryStatus: document.getElementById("telemetryStatus"),
  telemetryGpsLat: document.getElementById("telemetryGpsLat"),
  telemetryGpsLon: document.getElementById("telemetryGpsLon"),
  telemetryLastUpdate: document.getElementById("telemetryLastUpdate"),
  telemetryStateChip: document.getElementById("telemetryStateChip"),
  detectionChip: document.getElementById("detectionChip"),
  detectionReadout: document.getElementById("detectionReadout"),
  snapshotStatusText: document.getElementById("snapshotStatusText"),
  snapshotImageId: document.getElementById("snapshotImageId"),
  snapshotChunks: document.getElementById("snapshotChunks"),
  snapshotSize: document.getElementById("snapshotSize"),
  snapshotReceived: document.getElementById("snapshotReceived"),
  snapshotPlaceholder: document.getElementById("snapshotPlaceholder"),
  receivedImage: document.getElementById("receivedImage"),
  pathChip: document.getElementById("pathChip"),
  pathEmpty: document.getElementById("pathEmpty"),
  pathSvg: document.getElementById("pathSvg"),
  eventLog: document.getElementById("eventLog"),
  logCount: document.getElementById("logCount"),
  lastPacketType: document.getElementById("lastPacketType"),
  lastPacketSize: document.getElementById("lastPacketSize"),
  lastImageId: document.getElementById("lastImageId"),
  lastChunkInfo: document.getElementById("lastChunkInfo"),
  packetCrcState: document.getElementById("packetCrcState"),
};

function appendToBuffer(existing, incoming) {
  const merged = new Uint8Array(existing.length + incoming.length);
  merged.set(existing, 0);
  merged.set(incoming, existing.length);
  return merged;
}

function formatTime(date) {
  return date ? date.toLocaleTimeString("en-GB", { hour12: false }) : "--:--:--";
}

function setConnectionUi() {
  const connected = state.connection.connected;
  elements.modeBadge.textContent = state.mode === "real" ? "REAL MODE" : "DEMO MODE";
  elements.modeBadge.className = `system-badge ${state.mode === "real" ? "mode-live" : "mode-demo"}`;

  elements.systemStatus.textContent = connected ? "RECEIVING" : "WAITING FOR CONNECTION";
  elements.systemStatus.className = `system-badge ${connected ? "status-live" : "status-neutral"}`;
  elements.chainState.textContent = connected ? "ACTIVE" : "WAITING";
  elements.chainState.className = `chip ${connected ? "success" : "neutral"}`;

  elements.serialStatusChip.textContent = connected ? "CONNECTED" : "DISCONNECTED";
  elements.serialStatusChip.className = `chip ${connected ? "success" : "neutral"}`;
  elements.serialStateText.textContent = connected ? "CONNECTED" : "DISCONNECTED";

  elements.packetsReceived.textContent = String(state.connection.packetsReceived);
  elements.imagesReceived.textContent = String(state.connection.imagesReceived);
  elements.crcErrors.textContent = String(state.connection.crcErrors);
  elements.invalidPackets.textContent = String(state.connection.invalidPackets);
  elements.bytesReceived.textContent = String(state.connection.bytesReceived);
  elements.lastPacketTime.textContent = formatTime(state.connection.lastPacketTime);
  elements.lastPacketType.textContent = state.connection.lastPacketType;
  elements.lastPacketSize.textContent = `${state.connection.lastPacketSize} bytes`;
  elements.lastImageId.textContent = state.connection.lastImageId ?? "N/A";
  elements.lastChunkInfo.textContent = state.connection.lastChunk ?? "N/A";
  elements.packetCrcState.textContent = state.connection.lastCrcState;
}

function updateTelemetryUi() {
  const telemetry = state.telemetry;
  elements.telemetryVictimCount.textContent = telemetry.victim_count == null ? "N/A" : String(telemetry.victim_count);
  elements.telemetryConfidence.textContent = telemetry.confidence == null ? "N/A" : `${Number(telemetry.confidence).toFixed(2)}%`;
  elements.telemetryStatus.textContent = telemetry.detectionStatus || "WAITING FOR DATA";
  elements.telemetryGpsLat.textContent = telemetry.gpsLat ?? "N/A";
  elements.telemetryGpsLon.textContent = telemetry.gpsLon ?? "N/A";
  elements.telemetryLastUpdate.textContent = telemetry.lastUpdate ? formatTime(telemetry.lastUpdate) : "N/A";

  if (telemetry.victim_count == null) {
    elements.telemetryStateChip.textContent = "WAITING";
    elements.telemetryStateChip.className = "chip neutral";
    elements.detectionChip.textContent = "WAITING FOR DATA";
    elements.detectionChip.className = "chip neutral";
    elements.detectionReadout.textContent = "NO DATA RECEIVED";
    return;
  }

  if (telemetry.victim_count > 0) {
    elements.telemetryStateChip.textContent = "VICTIM DETECTED";
    elements.telemetryStateChip.className = "chip warning";
    elements.detectionChip.textContent = "VICTIM DETECTED";
    elements.detectionChip.className = "chip warning";
    elements.detectionReadout.textContent = `VICTIM DETECTED — ${telemetry.victim_count} active`;
  } else {
    elements.telemetryStateChip.textContent = "NO VICTIM";
    elements.telemetryStateChip.className = "chip success";
    elements.detectionChip.textContent = "NO VICTIM";
    elements.detectionChip.className = "chip success";
    elements.detectionReadout.textContent = "NO VICTIM";
  }
}

function updateSnapshotUi() {
  const snapshot = state.snapshot;
  elements.snapshotStatusText.textContent = snapshot.status;
  elements.snapshotImageId.textContent = snapshot.imageId ?? "N/A";
  elements.snapshotChunks.textContent = `${snapshot.chunkCount}/${snapshot.totalChunks || 0}`;
  elements.snapshotSize.textContent = `${snapshot.sizeKb} KB`;
  elements.snapshotReceived.textContent = snapshot.receivedAt ? formatTime(snapshot.receivedAt) : "N/A";

  if (snapshot.status === "WAITING FOR SNAPSHOT") {
    elements.snapshotPlaceholder.hidden = false;
    elements.snapshotPlaceholder.textContent = "WAITING FOR SNAPSHOT";
    elements.receivedImage.hidden = true;
    return;
  }

  if (elements.receivedImage && elements.receivedImage.src) {
    elements.snapshotPlaceholder.hidden = true;
    elements.receivedImage.hidden = false;
  }
}

function updatePathVisualization() {
  const svg = elements.pathSvg;
  const path = state.telemetry.path || [];
  const fallback = elements.pathEmpty;

  while (svg.firstChild) {
    svg.removeChild(svg.firstChild);
  }

  if (!path.length) {
    fallback.hidden = false;
    fallback.textContent = "WAITING FOR PATH DATA";
    elements.pathChip.textContent = "WAITING";
    elements.pathChip.className = "chip neutral";
    return;
  }

  fallback.hidden = true;
  elements.pathChip.textContent = "LIVE";
  elements.pathChip.className = "chip success";

  const points = path
    .map(([y, x]) => `${(x / 32) * 100},${(y / 32) * 100}`)
    .join(" ");

  const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
  line.setAttribute("points", points);
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", "#55D6D0");
  line.setAttribute("stroke-width", "2");
  line.setAttribute("stroke-linecap", "round");
  line.setAttribute("stroke-linejoin", "round");
  svg.appendChild(line);

  path.forEach(([y, x], index) => {
    const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    dot.setAttribute("cx", String((x / 32) * 100));
    dot.setAttribute("cy", String((y / 32) * 100));
    dot.setAttribute("r", index === 0 || index === path.length - 1 ? "2.5" : "1.5");
    dot.setAttribute("fill", index === path.length - 1 ? "#F1C76B" : "#8FE3D8");
    svg.appendChild(dot);
  });
}

function addEventLog(text) {
  const stamp = new Date().toLocaleTimeString("en-GB", { hour12: false });
  state.log.unshift(`[${stamp}] ${text}`);
  state.log = state.log.slice(0, 20);

  elements.eventLog.innerHTML = "";
  for (const entry of state.log) {
    const item = document.createElement("li");
    item.textContent = entry;
    elements.eventLog.appendChild(item);
  }
  elements.logCount.textContent = String(state.log.length);
}

function updateClock() {
  elements.clock.textContent = new Date().toLocaleTimeString("en-GB");
}

function toUint16Be(bytes, offset) {
  return ((bytes[offset] << 8) | bytes[offset + 1]) >>> 0;
}

function toUint32Be(bytes, offset) {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readCrc32(payload) {
  let crc = 0xffffffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload[i];
    for (let bit = 0; bit < 8; bit++) {
      const carry = (crc & 1) !== 0;
      crc = (crc >>> 1) ^ (carry ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function handleTelemetryPacket(packet) {
  if (packet.length < 10) return;

  const payloadLength = toUint16Be(packet, 4);
  const totalLength = 6 + payloadLength + 4;
  if (packet.length < totalLength) return;

  const payload = packet.slice(6, 6 + payloadLength);
  const crc = toUint32Be(packet, 6 + payloadLength);
  if (readCrc32(payload) !== crc) {
    state.connection.crcErrors += 1;
    state.connection.lastCrcState = "INVALID";
    state.connection.lastPacketType = "TELEMETRY";
    addEventLog("CRC ERROR: TELEMETRY PACKET");
    setConnectionUi();
    return;
  }

  try {
    const decoded = JSON.parse(new TextDecoder("utf-8").decode(payload));
    if (!decoded || typeof decoded !== "object") return;

    state.telemetry.victim_count = typeof decoded.victim_count === "number" ? decoded.victim_count : null;
    state.telemetry.confidence = typeof decoded.confidence === "number" ? decoded.confidence : null;
    state.telemetry.detectionStatus = state.telemetry.victim_count > 0 ? "VICTIM DETECTED" : "NO VICTIM";
    state.telemetry.lastUpdate = new Date();

    if (Array.isArray(decoded.gps)) {
      state.telemetry.gpsLat = decoded.gps[0] != null ? Number(decoded.gps[0]).toFixed(4) : null;
      state.telemetry.gpsLon = decoded.gps[1] != null ? Number(decoded.gps[1]).toFixed(4) : null;
    } else if (decoded.gps && typeof decoded.gps === "object") {
      state.telemetry.gpsLat = decoded.gps.lat != null ? Number(decoded.gps.lat).toFixed(4) : null;
      state.telemetry.gpsLon = decoded.gps.lon != null ? Number(decoded.gps.lon).toFixed(4) : null;
    }

    state.telemetry.path = Array.isArray(decoded.path) ? decoded.path : [];
    state.telemetry.detections = Array.isArray(decoded.detections) ? decoded.detections : [];

    elements.lora.textContent = "RECEIVING";
    elements.loraDot.className = "dot live";
    elements.gps.textContent = state.telemetry.gpsLat && state.telemetry.gpsLon ? "LIVE" : "N/A";
    elements.gpsDot.className = state.telemetry.gpsLat && state.telemetry.gpsLon ? "dot live" : "dot";

    addEventLog(`TELEMETRY RECEIVED — victim_count: ${state.telemetry.victim_count ?? "N/A"}`);
    updateTelemetryUi();
    updatePathVisualization();
    state.connection.lastCrcState = "VALID";
    setConnectionUi();
  } catch (error) {
    state.connection.invalidPackets += 1;
    state.connection.lastCrcState = "INVALID";
    state.connection.lastPacketType = "TELEMETRY";
    addEventLog("INVALID TELEMETRY PACKET");
    setConnectionUi();
  }
}

function handleImageChunkPacket(packet) {
  if (packet.length < 13 || packet[0] !== JPEG_CHUNK_TYPE) return;

  const imageId = toUint16Be(packet, 1);
  const chunkIndex = toUint16Be(packet, 3);
  const totalChunks = toUint16Be(packet, 5);
  const payloadLength = toUint16Be(packet, 7);
  const payloadCrc = toUint32Be(packet, 9);
  const payloadStart = 13;
  const totalLength = payloadStart + payloadLength;
  if (packet.length < totalLength) return;

  const payload = packet.slice(payloadStart, totalLength);
  if (readCrc32(payload) !== payloadCrc) {
    state.connection.crcErrors += 1;
    state.connection.lastCrcState = "INVALID";
    state.connection.lastImageId = imageId;
    state.connection.lastChunk = `${chunkIndex}/${totalChunks}`;
    addEventLog(`CRC ERROR: JPEG CHUNK ${chunkIndex}/${totalChunks}`);
    setConnectionUi();
    return;
  }

  state.connection.lastPacketType = "JPEG";
  state.connection.lastImageId = imageId;
  state.connection.lastChunk = `${chunkIndex}/${totalChunks}`;
  state.connection.lastCrcState = "VALID";

  const imageMap = state.imageChunks.get(imageId) || new Map();
  imageMap.set(chunkIndex, payload);
  state.imageChunks.set(imageId, imageMap);

  state.snapshot.status = `RECEIVING SNAPSHOT — ${imageMap.size}/${totalChunks}`;
  state.snapshot.imageId = imageId;
  state.snapshot.chunkCount = imageMap.size;
  state.snapshot.totalChunks = totalChunks;
  state.snapshot.receivedAt = new Date();

  if (imageMap.size === totalChunks) {
    const ordered = Array.from(imageMap.entries()).sort(([a], [b]) => a - b);
    const assembled = new Uint8Array(ordered.reduce((total, [, part]) => total + part.length, 0));
    let offset = 0;
    for (const [, part] of ordered) {
      assembled.set(part, offset);
      offset += part.length;
    }

    if (state.receivedImageUrl) {
      URL.revokeObjectURL(state.receivedImageUrl);
    }

    const blob = new Blob([assembled], { type: "image/jpeg" });
    state.receivedImageUrl = URL.createObjectURL(blob);
    elements.receivedImage.src = state.receivedImageUrl;
    elements.receivedImage.hidden = false;
    elements.snapshotPlaceholder.hidden = true;

    state.snapshot.status = "SNAPSHOT RECEIVED";
    state.snapshot.sizeKb = Math.max(1, Math.round(assembled.length / 1024));
    state.snapshot.receivedAt = new Date();
    state.connection.imagesReceived += 1;
    addEventLog(`IMAGE ${imageId} COMPLETE — ${totalChunks} CHUNKS`);
    addEventLog("SNAPSHOT DISPLAYED");
  } else {
    addEventLog(`JPEG CHUNK ${chunkIndex}/${totalChunks}`);
  }

  updateSnapshotUi();
  setConnectionUi();
}

function processSerialBytes(bytes) {
  let offset = 0;
  const stream = bytes;

  while (offset < stream.length) {
    const matchesMagic = stream.length - offset >= 4 && stream[offset] === SERIAL_MAGIC[0] && stream[offset + 1] === SERIAL_MAGIC[1] && stream[offset + 2] === SERIAL_MAGIC[2] && stream[offset + 3] === SERIAL_MAGIC[3];

    if (matchesMagic) {
      const payloadLength = toUint16Be(stream, offset + 4);
      const totalLength = 6 + payloadLength + 4;
      if (stream.length - offset >= totalLength) {
        const packet = stream.slice(offset, offset + totalLength);
        handleTelemetryPacket(packet);
        state.connection.packetsReceived += 1;
        state.connection.lastPacketType = "TELEMETRY";
        state.connection.lastPacketSize = totalLength;
        state.connection.lastPacketTime = new Date();
        offset += totalLength;
        continue;
      }
      break;
    }

    if (stream[offset] === JPEG_CHUNK_TYPE) {
      const payloadLength = toUint16Be(stream, offset + 7);
      const totalLength = 13 + payloadLength;
      if (stream.length - offset >= totalLength) {
        const packet = stream.slice(offset, offset + totalLength);
        handleImageChunkPacket(packet);
        state.connection.packetsReceived += 1;
        state.connection.lastPacketType = "JPEG";
        state.connection.lastPacketSize = totalLength;
        state.connection.lastPacketTime = new Date();
        offset += totalLength;
        continue;
      }
      break;
    }

    state.connection.invalidPackets += 1;
    offset += 1;
  }

  state.serialBuffer = stream.slice(offset);
}

async function connectSerial() {
  if (!navigator.serial) {
    addEventLog("WEB SERIAL NOT SUPPORTED IN THIS BROWSER");
    return;
  }

  try {
    state.serialPort = await navigator.serial.requestPort();
    await state.serialPort.open({ baudRate: 115200 });

    state.connection.connected = true;
    state.mode = "real";
    elements.lora.textContent = "SERIAL";
    elements.loraDot.className = "dot live";
    addEventLog("SERIAL CONNECTED");
    setConnectionUi();

    const reader = state.serialPort.readable.getReader();
    state.serialReader = reader;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;

      state.connection.bytesReceived += value.byteLength;
      state.serialBuffer = appendToBuffer(state.serialBuffer, new Uint8Array(value));
      processSerialBytes(state.serialBuffer);
      setConnectionUi();
    }
  } catch (error) {
    state.connection.connected = false;
    addEventLog("SERIAL CONNECTION FAILED");
    setConnectionUi();
    console.warn(error);
  }
}

async function disconnectSerial() {
  if (state.serialReader) {
    await state.serialReader.cancel();
    state.serialReader = null;
  }

  if (state.serialPort && state.serialPort.readable) {
    try {
      await state.serialPort.close();
    } catch (error) {
      console.warn(error);
    }
  }

  state.serialPort = null;
  state.connection.connected = false;
  elements.lora.textContent = "WAITING";
  elements.loraDot.className = "dot";
  addEventLog("SERIAL DISCONNECTED");
  setConnectionUi();
}

function clearLog() {
  state.log = [];
  elements.eventLog.innerHTML = "";
  elements.logCount.textContent = "0";
}

function initializeUi() {
  elements.clock.textContent = "--:--:--";
  elements.frameCount.textContent = "WAITING";
  elements.lora.textContent = "WAITING";
  elements.gps.textContent = "N/A";
  elements.battery.textContent = "N/A";
  elements.altitude.textContent = "N/A";
  elements.loraDot.className = "dot";
  elements.gpsDot.className = "dot";
  elements.battDot.className = "dot";
  elements.altDot.className = "dot";
  elements.pathChip.textContent = "WAITING";
  elements.pathChip.className = "chip neutral";
  elements.snapshotPlaceholder.textContent = "WAITING FOR SNAPSHOT";

  addEventLog("WAITING FOR SERIAL CONNECTION");
  updateTelemetryUi();
  updateSnapshotUi();
  updatePathVisualization();
  setConnectionUi();

  elements.connectSerialBtn.addEventListener("click", connectSerial);
  elements.disconnectSerialBtn.addEventListener("click", disconnectSerial);
  elements.clearLogBtn.addEventListener("click", clearLog);

  setInterval(updateClock, 1000);
}

initializeUi();
