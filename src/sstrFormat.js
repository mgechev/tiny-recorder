/**
 * Pure binary serialization for `.sstr` (SpectroStream 10-bit packed RVQ format)
 * and standard 16-bit PCM WAV export for comparison.
 *
 * Binary layout (little-endian):
 *   Bytes  0..3  : ASCII "SSTR"
 *   Byte   4     : Version (1)
 *   Byte   5     : Codebooks per frame (12)
 *   Bytes  6..7  : uint16 sampleRate / 100 (480 => 48,000 Hz)
 *   Bytes  8..11 : uint32 numFrames (F)
 *   Bytes 12..15 : uint32 trimmedSamples (exact stereo sample pairs to restore)
 *   Bytes 16..   : F * 15 bytes (12 tokens * 10 bits = 120 bits = 15 bytes/frame)
 */

const MAGIC = [0x53, 0x53, 0x54, 0x52]; // "SSTR"
const FORMAT_VERSION = 1;
const HEADER_BYTES = 16;
const BYTES_PER_FRAME_12CB = 15;
export const SPECTROSTREAM_SAMPLE_RATE = 48000;
export const SPECTROSTREAM_CODEBOOKS = 12;
export const SPECTROSTREAM_FRAME_SAMPLES = 1920;

/**
 * Packs int32 RVQ codes [F * 12] (each 0..1023) into a compact 10-bit `.sstr` file.
 */
export function packSstr({ codes, numFrames, trimmedSamples, sampleRate = SPECTROSTREAM_SAMPLE_RATE }) {
  const numCodebooks = SPECTROSTREAM_CODEBOOKS;
  const expectedCodes = numFrames * numCodebooks;
  if (codes.length < expectedCodes) {
    throw new Error(`Expected at least ${expectedCodes} RVQ codes, got ${codes.length}`);
  }

  const out = new Uint8Array(HEADER_BYTES + numFrames * BYTES_PER_FRAME_12CB);
  out.set(MAGIC, 0);
  out[4] = FORMAT_VERSION;
  out[5] = numCodebooks;

  const view = new DataView(out.buffer);
  view.setUint16(6, Math.round(sampleRate / 100), true);
  view.setUint32(8, numFrames >>> 0, true);
  view.setUint32(12, trimmedSamples >>> 0, true);

  // Pack 4 tokens (40 bits) -> 5 bytes, repeated 3 times per 12-token frame
  let bitBytePos = HEADER_BYTES;
  for (let i = 0; i < expectedCodes; i += 4) {
    const a = codes[i] & 0x3ff;
    const b = codes[i + 1] & 0x3ff;
    const c = codes[i + 2] & 0x3ff;
    const d = codes[i + 3] & 0x3ff;
    out[bitBytePos++] = a & 0xff;
    out[bitBytePos++] = ((a >> 8) & 0x03) | ((b & 0x3f) << 2);
    out[bitBytePos++] = ((b >> 6) & 0x0f) | ((c & 0x0f) << 4);
    out[bitBytePos++] = ((c >> 4) & 0x3f) | ((d & 0x03) << 6);
    out[bitBytePos++] = (d >> 2) & 0xff;
  }

  return out;
}

/**
 * Unpacks a `.sstr` binary file back into int32 RVQ codes [F * 12] and metadata.
 */
export function unpackSstr(inputBytes) {
  const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
  if (bytes.byteLength < HEADER_BYTES) throw new Error('Invalid .sstr file (too short).');

  for (let i = 0; i < 4; i++) {
    if (bytes[i] !== MAGIC[i]) throw new Error('Not a valid .sstr SpectroStream file.');
  }
  const version = bytes[4];
  const numCodebooks = bytes[5];
  if (version !== FORMAT_VERSION || numCodebooks !== SPECTROSTREAM_CODEBOOKS) {
    throw new Error(`Unsupported .sstr version ${version} (${numCodebooks} codebooks).`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sampleRate = view.getUint16(6, true) * 100;
  const numFrames = view.getUint32(8, true);
  const trimmedSamples = view.getUint32(12, true);
  const requiredBytes = HEADER_BYTES + numFrames * BYTES_PER_FRAME_12CB;
  if (bytes.byteLength < requiredBytes) {
    throw new Error('Corrupted or truncated .sstr payload.');
  }

  const totalCodes = numFrames * numCodebooks;
  const codes = new Int32Array(totalCodes);
  let p = HEADER_BYTES;
  for (let i = 0; i < totalCodes; i += 4) {
    const b0 = bytes[p++];
    const b1 = bytes[p++];
    const b2 = bytes[p++];
    const b3 = bytes[p++];
    const b4 = bytes[p++];
    codes[i] = b0 | ((b1 & 0x03) << 8);
    codes[i + 1] = (b1 >> 2) | ((b2 & 0x0f) << 6);
    codes[i + 2] = (b2 >> 4) | ((b3 & 0x3f) << 4);
    codes[i + 3] = (b3 >> 6) | (b4 << 2);
  }

  return { codes, numFrames, trimmedSamples, sampleRate, numCodebooks };
}

/**
 * Computes byte size of an equivalent 16-bit 48 kHz stereo PCM WAV file.
 */
export function estimateWavBytes(samplePairs) {
  return 44 + samplePairs * 4;
}

/**
 * Encodes interleaved stereo Float32 PCM [-1..1] into a standard 16-bit PCM WAV buffer.
 */
export function encodeStereoWav(interleaved, sampleRate = SPECTROSTREAM_SAMPLE_RATE) {
  const samplePairs = Math.floor(interleaved.length / 2);
  const dataBytes = samplePairs * 4;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);

  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 2, true); // stereo
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  let outOff = 44;
  for (let i = 0; i < samplePairs * 2; i++) {
    const clamped = Math.max(-1, Math.min(1, interleaved[i]));
    view.setInt16(outOff, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    outOff += 2;
  }
  return new Uint8Array(buf);
}

/**
 * Estimates the `.sstr` packed byte size for a given sample-pair count.
 */
export function estimateSstrBytes(samplePairs) {
  const frames = Math.max(2, Math.ceil(samplePairs / SPECTROSTREAM_FRAME_SAMPLES) + 1);
  return HEADER_BYTES + frames * BYTES_PER_FRAME_12CB;
}

/**
 * Formats byte counts cleanly for the minimalist UI.
 */
export function formatBytes(bytes) {
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(2)} MB`;
  if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

/**
 * Formats seconds as MM:SS.d monospace timecode.
 */
export function formatTime(seconds) {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe * 10) % 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}
