/**
 * Dedicated Web Worker running real Google Magenta SpectroStream ONNX graphs
 * (spectrostream/encoder.onnx & spectrostream/decoder.onnx) via onnxruntime-web.
 */

import * as ort from 'onnxruntime-web';
import {
  SPECTROSTREAM_FRAME_SAMPLES,
  SPECTROSTREAM_CODEBOOKS,
} from './sstrFormat.js';

const ORT_VERSION = '1.31.1';
const MODEL_BASE = 'https://huggingface.co/blanchon/magenta-realtime-2-onnx/resolve/main/spectrostream';
const CACHE_NAME = 'tiny-recorder-spectrostream-v1';

ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
ort.env.wasm.numThreads = self.crossOriginIsolated
  ? Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) - 1))
  : 1;

let encoderSession = null;
let decoderSession = null;

function notifyStatus(phase, pct, message) {
  self.postMessage({ type: 'status', phase, pct, message });
}

async function fetchModelBytes(filename, label) {
  const url = `${MODEL_BASE}/${filename}`;
  const cache = 'caches' in self ? await caches.open(CACHE_NAME) : null;
  const cached = cache ? await cache.match(url) : null;
  const response = cached || (await fetch(url));

  if (!response.ok) {
    throw new Error(`Failed to fetch ${label} (HTTP ${response.status})`);
  }

  const total = Number(response.headers.get('content-length') || 0);
  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (cache && !cached) {
      await cache.put(url, new Response(buf, { headers: { 'Content-Length': String(buf.byteLength) } }));
    }
    return buf;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    const pct = total > 0 ? Math.min(1, received / total) : 0;
    const mbDone = (received / 1e6).toFixed(0);
    const mbTot = total > 0 ? `/${(total / 1e6).toFixed(0)} MB` : ' MB';
    notifyStatus('download', pct, `${cached ? 'Loading cached' : 'Downloading'} ${label} (${mbDone}${mbTot})`);
  }

  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  if (cache && !cached) {
    await cache.put(url, new Response(bytes, { headers: { 'Content-Length': String(bytes.byteLength) } }));
  }
  return bytes;
}

async function ensureEncoder() {
  if (encoderSession) return encoderSession;
  const bytes = await fetchModelBytes('encoder.onnx', 'SpectroStream Encoder');
  notifyStatus('init', 1, 'Initializing SpectroStream Encoder…');
  encoderSession = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  return encoderSession;
}

async function ensureDecoder() {
  if (decoderSession) return decoderSession;
  const bytes = await fetchModelBytes('decoder.onnx', 'SpectroStream Decoder');
  notifyStatus('init', 1, 'Initializing SpectroStream Decoder…');
  decoderSession = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  return decoderSession;
}

async function runEncode(interleaved, trimmedSamples) {
  const session = await ensureEncoder();
  notifyStatus('encode', 0.5, 'Compressing audio with SpectroStream…');

  // Pad to full 1920-sample frames + 1 extra tail frame so decoder.onnx recovers full length
  const baseFrames = Math.max(1, Math.ceil(trimmedSamples / SPECTROSTREAM_FRAME_SAMPLES));
  const paddedSamples = (baseFrames + 1) * SPECTROSTREAM_FRAME_SAMPLES;
  const padded = new Float32Array(paddedSamples * 2);
  padded.set(interleaved.subarray(0, Math.min(interleaved.length, paddedSamples * 2)));

  const inputName = session.inputNames[0];
  const wavTensor = new ort.Tensor('float32', padded, [1, paddedSamples, 2]);
  const outputs = await session.run({ [inputName]: wavTensor });
  const codesTensor = outputs[session.outputNames[0]];

  const numFrames = codesTensor.dims[1];
  const codes = new Int32Array(codesTensor.data);
  return { codes, numFrames, trimmedSamples };
}

async function runDecode(codes, numFrames, trimmedSamples) {
  const session = await ensureDecoder();
  notifyStatus('decode', 0.5, 'Reconstructing 48 kHz audio with SpectroStream…');

  const inputName = session.inputNames[0];
  const codesTensor = new ort.Tensor('int32', codes, [1, numFrames, SPECTROSTREAM_CODEBOOKS]);
  const outputs = await session.run({ [inputName]: codesTensor });
  const wavTensor = outputs[session.outputNames[0]];

  const raw = new Float32Array(wavTensor.data);
  const targetFloats = trimmedSamples > 0 ? Math.min(raw.length, trimmedSamples * 2) : raw.length;
  const trimmed = raw.slice(0, targetFloats);
  return { interleaved: trimmed, samplePairs: trimmed.length / 2 };
}

self.onmessage = async (event) => {
  const { id, action, payload } = event.data;
  try {
    if (action === 'encode') {
      const result = await runEncode(payload.interleaved, payload.trimmedSamples);
      self.postMessage({ id, ok: true, result }, [result.codes.buffer]);
      return;
    }
    if (action === 'decode') {
      const result = await runDecode(payload.codes, payload.numFrames, payload.trimmedSamples);
      self.postMessage({ id, ok: true, result }, [result.interleaved.buffer]);
      return;
    }
    throw new Error(`Unknown worker action: ${action}`);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
