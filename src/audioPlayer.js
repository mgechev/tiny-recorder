import { encodeStereoWav, SPECTROSTREAM_SAMPLE_RATE } from './sstrFormat.js';

/**
 * Reliable trimmed playback via native HTMLAudioElement (in-memory WAV Blob URL).
 * Routes to full-volume loudspeaker on mobile/iOS and avoids leaving a competing
 * AudioContext open when recording subsequent clips.
 */
export function createAudioPlayer() {
  const audioEl = new Audio();
  audioEl.preload = 'auto';
  audioEl.playsInline = true;

  let currentUrl = null;
  let currentSource = null;
  let rafId = null;
  let isPlaying = false;
  let activeEndSec = 0;
  let activeOnProgress = null;
  let activeOnEnded = null;

  function revokeUrl() {
    if (currentUrl) {
      URL.revokeObjectURL(currentUrl);
      currentUrl = null;
    }
    currentSource = null;
  }

  function ensureLoaded(interleaved, sampleRate) {
    if (currentSource === interleaved && currentUrl) return;
    revokeUrl();
    const wavBytes = encodeStereoWav(interleaved, sampleRate || SPECTROSTREAM_SAMPLE_RATE);
    const blob = new Blob([wavBytes], { type: 'audio/wav' });
    currentUrl = URL.createObjectURL(blob);
    currentSource = interleaved;
    audioEl.src = currentUrl;
  }

  function stop() {
    isPlaying = false;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    audioEl.pause();
    activeOnProgress = null;
    activeOnEnded = null;
  }

  function clear() {
    stop();
    audioEl.removeAttribute('src');
    audioEl.load();
    revokeUrl();
  }

  function tick() {
    if (!isPlaying) return;
    const now = audioEl.currentTime;
    if (activeOnProgress) activeOnProgress(Math.min(now, activeEndSec));
    if (now >= activeEndSec - 0.015 || audioEl.ended) {
      const doneCb = activeOnEnded;
      stop();
      if (doneCb) doneCb();
      return;
    }
    rafId = requestAnimationFrame(tick);
  }

  audioEl.addEventListener('ended', () => {
    if (!isPlaying) return;
    const doneCb = activeOnEnded;
    stop();
    if (doneCb) doneCb();
  });

  async function play({ interleaved, sampleRate, startSec, endSec, onProgress, onEnded }) {
    stop();
    ensureLoaded(interleaved, sampleRate);

    if (audioEl.readyState < 1) {
      await new Promise((resolve) => {
        audioEl.addEventListener('loadedmetadata', resolve, { once: true });
      });
    }

    activeEndSec = endSec;
    activeOnProgress = onProgress;
    activeOnEnded = onEnded;
    audioEl.currentTime = Math.max(0, startSec);

    isPlaying = true;
    try {
      await audioEl.play();
      rafId = requestAnimationFrame(tick);
    } catch (err) {
      stop();
      throw err;
    }
  }

  return {
    preload: ensureLoaded,
    play,
    stop,
    clear,
    get playing() {
      return isPlaying;
    },
  };
}
