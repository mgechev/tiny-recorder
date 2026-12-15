import { SPECTROSTREAM_SAMPLE_RATE } from './sstrFormat.js';

/**
 * Precision Web Audio playback over a trimmed [startSec, endSec] range
 * with smooth playhead progress callbacks.
 */
export function createAudioPlayer() {
  let audioCtx = null;
  let sourceNode = null;
  let rafId = null;
  let isPlaying = false;

  function ensureContext() {
    if (!audioCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AudioCtx({ sampleRate: SPECTROSTREAM_SAMPLE_RATE });
    }
    return audioCtx;
  }

  function toAudioBuffer(ctx, interleaved, sampleRate) {
    const frames = interleaved.length / 2;
    const buffer = ctx.createBuffer(2, frames, sampleRate);
    const chL = buffer.getChannelData(0);
    const chR = buffer.getChannelData(1);
    for (let i = 0; i < frames; i++) {
      chL[i] = interleaved[i * 2];
      chR[i] = interleaved[i * 2 + 1];
    }
    return buffer;
  }

  function stop() {
    isPlaying = false;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (sourceNode) {
      try {
        sourceNode.onended = null;
        sourceNode.stop();
        sourceNode.disconnect();
      } catch {
        // Source may already be stopped
      }
      sourceNode = null;
    }
  }

  async function play({ interleaved, sampleRate, startSec, endSec, onProgress, onEnded }) {
    stop();
    const ctx = ensureContext();
    if (ctx.state === 'suspended') await ctx.resume();

    const buffer = toAudioBuffer(ctx, interleaved, sampleRate);
    const clampedStart = Math.max(0, Math.min(startSec, buffer.duration));
    const duration = Math.max(0.02, Math.min(endSec, buffer.duration) - clampedStart);

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);

    const startedAt = ctx.currentTime;
    isPlaying = true;
    sourceNode = src;

    const tick = () => {
      if (!isPlaying) return;
      const elapsed = ctx.currentTime - startedAt;
      const pos = Math.min(clampedStart + elapsed, clampedStart + duration);
      if (onProgress) onProgress(pos);
      if (elapsed < duration) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);

    src.onended = () => {
      stop();
      if (onEnded) onEnded();
    };
    src.start(0, clampedStart, duration);
  }

  return {
    play,
    stop,
    get playing() {
      return isPlaying;
    },
  };
}
