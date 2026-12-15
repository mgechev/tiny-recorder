import { SPECTROSTREAM_SAMPLE_RATE } from './sstrFormat.js';

const WORKLET_URL = new URL('./pcmCaptureWorklet.js', import.meta.url).href;
const TARGET_PEAK = 0.88;
const SILENCE_FLOOR = 0.002;
const MAX_GAIN_BOOST = 16;

function resampleInterleaved(interleaved, srcRate, dstRate) {
  if (srcRate === dstRate) return interleaved;
  const srcFrames = interleaved.length / 2;
  const dstFrames = Math.max(1, Math.round((srcFrames * dstRate) / srcRate));
  const out = new Float32Array(dstFrames * 2);
  const ratio = (srcFrames - 1) / Math.max(1, dstFrames - 1);

  for (let i = 0; i < dstFrames; i++) {
    const pos = i * ratio;
    const lo = Math.floor(pos);
    const hi = Math.min(srcFrames - 1, lo + 1);
    const frac = pos - lo;
    out[i * 2] = interleaved[lo * 2] * (1 - frac) + interleaved[hi * 2] * frac;
    out[i * 2 + 1] = interleaved[lo * 2 + 1] * (1 - frac) + interleaved[hi * 2 + 1] * frac;
  }
  return out;
}

function mergeChunksToInterleaved(chunks) {
  const totalSamples = chunks.reduce((sum, ch) => sum + ch.left.length, 0);
  const interleaved = new Float32Array(totalSamples * 2);
  let offset = 0;
  for (const { left, right } of chunks) {
    for (let i = 0; i < left.length; i++) {
      interleaved[offset++] = left[i];
      interleaved[offset++] = right[i];
    }
  }
  return interleaved;
}

function computePeak(samples) {
  let max = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i]);
    if (v > max) max = v;
  }
  return max;
}

/**
 * Gently normalizes quiet microphone recordings up to -1.1 dB (0.88 peak)
 * while leaving pure silence untouched and preventing clipping.
 */
export function normalizeInterleavedPcm(interleaved) {
  const peak = computePeak(interleaved);
  if (peak < SILENCE_FLOOR || peak >= TARGET_PEAK) return interleaved;

  const gain = Math.min(MAX_GAIN_BOOST, TARGET_PEAK / peak);
  const out = new Float32Array(interleaved.length);
  for (let i = 0; i < interleaved.length; i++) {
    out[i] = Math.max(-0.99, Math.min(0.99, interleaved[i] * gain));
  }
  return out;
}

/**
 * Captures live microphone audio into 48 kHz interleaved stereo Float32 PCM.
 * Creates AudioContext synchronously on user gesture and supports clean repeated recordings.
 */
export function createAudioCapture() {
  let stream = null;
  let audioCtx = null;
  let workletNode = null;
  let sourceNode = null;
  let muteGain = null;
  let chunks = [];
  let sampleRate = SPECTROSTREAM_SAMPLE_RATE;
  let totalFramesCaptured = 0;

  async function cleanup() {
    if (workletNode) {
      workletNode.port.onmessage = null;
      try { workletNode.disconnect(); } catch { /* ignore */ }
      workletNode = null;
    }
    if (sourceNode) {
      try { sourceNode.disconnect(); } catch { /* ignore */ }
      sourceNode = null;
    }
    if (muteGain) {
      try { muteGain.disconnect(); } catch { /* ignore */ }
      muteGain = null;
    }
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      stream = null;
    }
    if (audioCtx) {
      const ctx = audioCtx;
      audioCtx = null;
      if (ctx.state !== 'closed') {
        try { await ctx.close(); } catch { /* ignore */ }
      }
    }
  }

  async function start({ onLevel }) {
    // Create AudioContext synchronously INSIDE the click gesture (critical on Safari/iOS!)
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const prevCleanup = cleanup();
    const nextCtx = new AudioCtx();
    nextCtx.resume().catch(() => {});
    await prevCleanup;

    audioCtx = nextCtx;
    chunks = [];
    totalFramesCaptured = 0;

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: true,
        },
      });

      if (audioCtx.state === 'suspended') await audioCtx.resume();
      sampleRate = audioCtx.sampleRate;

      await audioCtx.audioWorklet.addModule(WORKLET_URL);

      sourceNode = audioCtx.createMediaStreamSource(stream);
      workletNode = new AudioWorkletNode(audioCtx, 'pcm-capture-processor');
      workletNode.port.onmessage = (event) => {
        const { left, right } = event.data;
        chunks.push({ left, right });
        totalFramesCaptured += left.length;
        if (onLevel) {
          onLevel(computePeak(left), totalFramesCaptured / sampleRate);
        }
      };

      muteGain = audioCtx.createGain();
      muteGain.gain.value = 0;
      sourceNode.connect(workletNode);
      workletNode.connect(muteGain);
      muteGain.connect(audioCtx.destination);
    } catch (err) {
      await cleanup();
      throw err;
    }
  }

  async function stop() {
    const captured = chunks;
    const capturedRate = sampleRate;
    chunks = [];
    await cleanup();

    const rawInterleaved = mergeChunksToInterleaved(captured);
    const resampled = resampleInterleaved(rawInterleaved, capturedRate, SPECTROSTREAM_SAMPLE_RATE);
    const interleaved = normalizeInterleavedPcm(resampled);

    return {
      interleaved,
      sampleRate: SPECTROSTREAM_SAMPLE_RATE,
      samplePairs: interleaved.length / 2,
      duration: interleaved.length / 2 / SPECTROSTREAM_SAMPLE_RATE,
    };
  }

  return { start, stop };
}
