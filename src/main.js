import { createThemeController } from './theme.js';
import { createAudioCapture } from './audioCapture.js';
import { createAudioPlayer } from './audioPlayer.js';
import { createWaveformTrimmer } from './waveformTrimmer.js';
import { createSpectroStreamClient } from './spectrostreamClient.js';
import {
  packSstr,
  unpackSstr,
  estimateWavBytes,
  estimateSstrBytes,
  formatBytes,
  formatTime,
  SPECTROSTREAM_SAMPLE_RATE,
} from './sstrFormat.js';

const el = {
  dropZone: document.getElementById('drop-zone'),
  brandDot: document.getElementById('brand-dot'),
  btnTheme: document.getElementById('btn-theme'),
  btnOpenSstr: document.getElementById('btn-open-sstr'),
  fileInput: document.getElementById('file-input-sstr'),
  timecode: document.getElementById('timecode'),
  subline: document.getElementById('subline'),
  canvas: document.getElementById('waveform-canvas'),
  progressWrap: document.getElementById('progress-wrap'),
  progressFill: document.getElementById('progress-fill'),
  progressText: document.getElementById('progress-text'),
  errorBanner: document.getElementById('error-banner'),
  barRecord: document.getElementById('bar-record'),
  btnRecord: document.getElementById('btn-record'),
  recordHint: document.getElementById('record-hint'),
  barTrim: document.getElementById('bar-trim'),
  btnPlay: document.getElementById('btn-play'),
  btnReset: document.getElementById('btn-reset'),
  btnAb: document.getElementById('btn-ab'),
  btnSave: document.getElementById('btn-save'),
};

const state = {
  mode: 'idle', // 'idle' | 'recording' | 'trim'
  busy: false,
  originalPcm: null,
  decodedPcm: null,
  playDecoded: false,
  sampleRate: SPECTROSTREAM_SAMPLE_RATE,
  duration: 0,
  trimStart: 0,
  trimEnd: 1,
  lastSavedSstrBytes: null,
};

const capture = createAudioCapture();
const player = createAudioPlayer();

const trimmer = createWaveformTrimmer({
  canvas: el.canvas,
  onTrimChange: (startFrac, endFrac) => {
    player.stop();
    state.trimStart = startFrac;
    state.trimEnd = endFrac;
    state.decodedPcm = null;
    state.playDecoded = false;
    state.lastSavedSstrBytes = null;
    syncUi();
  },
  onSeek: (frac) => {
    if (state.mode === 'trim') startPlaybackFrom(frac);
  },
});

createThemeController({
  buttonEl: el.btnTheme,
  onThemeChange: () => trimmer.redraw(),
});

const codec = createSpectroStreamClient({
  onStatus: ({ pct, message }) => {
    el.progressWrap.classList.remove('hidden');
    el.progressFill.style.width = `${Math.max(8, Math.round((pct || 0.25) * 100))}%`;
    el.progressText.textContent = message;
  },
});

function showError(msg) {
  if (!msg) {
    el.errorBanner.classList.add('hidden');
    el.errorBanner.textContent = '';
    return;
  }
  el.errorBanner.textContent = msg;
  el.errorBanner.classList.remove('hidden');
}

function setBusy(isBusy, label = '') {
  state.busy = isBusy;
  el.btnSave.disabled = isBusy;
  el.btnPlay.disabled = isBusy;
  el.btnReset.disabled = isBusy;
  el.btnAb.disabled = isBusy;
  el.btnOpenSstr.disabled = isBusy;
  if (!isBusy) {
    el.progressWrap.classList.add('hidden');
  } else if (label) {
    el.progressWrap.classList.remove('hidden');
    el.progressFill.style.width = '18%';
    el.progressText.textContent = label;
  }
}

function getTrimmedSlice() {
  const totalPairs = Math.floor(state.originalPcm.length / 2);
  const startPair = Math.floor(state.trimStart * totalPairs);
  const endPair = Math.max(startPair + 1, Math.floor(state.trimEnd * totalPairs));
  return {
    interleaved: state.originalPcm.subarray(startPair * 2, endPair * 2),
    samplePairs: endPair - startPair,
    startSec: startPair / state.sampleRate,
    endSec: endPair / state.sampleRate,
  };
}

function syncUi() {
  const isRec = state.mode === 'recording';
  const isTrim = state.mode === 'trim';

  el.brandDot.classList.toggle('recording', isRec);
  el.barRecord.classList.toggle('hidden', isTrim);
  el.barTrim.classList.toggle('hidden', !isTrim);
  el.btnRecord.classList.toggle('recording', isRec);
  el.btnRecord.setAttribute('aria-label', isRec ? 'Stop recording' : 'Start recording');
  el.recordHint.classList.toggle('recording', isRec);
  el.recordHint.textContent = isRec
    ? '● Listening to microphone — tap or press Space to stop'
    : 'Tap or press Space to record · or drop a .sstr file';

  el.btnPlay.textContent = player.playing ? '⏸ Pause' : '▶ Play';
  el.btnAb.classList.toggle('hidden', !state.decodedPcm);
  el.btnAb.textContent = state.playDecoded ? 'A/B: SpectroStream' : 'A/B: Original';

  if (state.mode === 'idle') {
    el.timecode.textContent = '00:00.0';
    el.subline.textContent = '48 kHz · SpectroStream ready';
    return;
  }

  if (isTrim && state.originalPcm) {
    const slice = getTrimmedSlice();
    const trimDur = slice.endSec - slice.startSec;
    const wavSize = estimateWavBytes(slice.samplePairs);
    const sstrSize = state.lastSavedSstrBytes ?? estimateSstrBytes(slice.samplePairs);
    const ratio = Math.round(wavSize / Math.max(1, sstrSize));
    el.timecode.textContent = formatTime(trimDur);
    el.subline.textContent = `${formatTime(slice.startSec)} – ${formatTime(slice.endSec)} · ${formatBytes(wavSize)} → ${formatBytes(sstrSize)} (${ratio}× smaller)`;
  }
}

async function toggleRecording() {
  if (state.busy) return;
  showError('');

  if (state.mode === 'recording') {
    try {
      const rec = await capture.stop();
      if (rec.samplePairs < 480) {
        resetToIdle();
        showError('Recording was too short. Try recording at least half a second.');
        return;
      }
      loadAudioBuffer(rec.interleaved, rec.sampleRate);
    } catch (err) {
      resetToIdle();
      showError(err.message || 'Could not stop microphone recording.');
    }
    return;
  }

  try {
    state.mode = 'recording';
    trimmer.setRecording();
    syncUi();
    await capture.start({
      onLevel: (peak, elapsedSec) => {
        el.timecode.textContent = formatTime(elapsedSec);
        el.subline.textContent = 'Recording · 48 kHz stereo';
        trimmer.pushLivePeak(peak);
      },
    });
  } catch (err) {
    resetToIdle();
    showError(err?.name === 'NotAllowedError'
      ? 'Microphone permission denied. Allow microphone access to record.'
      : err?.message || 'Unable to access microphone.');
  }
}

function loadAudioBuffer(interleaved, sampleRate) {
  player.stop();
  state.mode = 'trim';
  state.originalPcm = interleaved;
  state.decodedPcm = null;
  state.playDecoded = false;
  state.lastSavedSstrBytes = null;
  state.sampleRate = sampleRate;
  state.duration = interleaved.length / 2 / sampleRate;
  state.trimStart = 0;
  state.trimEnd = 1;
  trimmer.setAudio(interleaved);
  syncUi();
}

function resetToIdle() {
  player.stop();
  state.mode = 'idle';
  state.originalPcm = null;
  state.decodedPcm = null;
  state.playDecoded = false;
  state.lastSavedSstrBytes = null;
  trimmer.setIdle();
  syncUi();
}

function startPlaybackFrom(startFrac = null) {
  if (state.mode !== 'trim' || !state.originalPcm) return;
  const slice = getTrimmedSlice();
  const useDecoded = state.playDecoded && state.decodedPcm;
  const pcm = useDecoded ? state.decodedPcm : state.originalPcm;

  const baseStartSec = useDecoded ? 0 : slice.startSec;
  const baseEndSec = useDecoded ? state.decodedPcm.length / 2 / state.sampleRate : slice.endSec;
  const seekSec =
    startFrac !== null && !useDecoded
      ? Math.max(slice.startSec, Math.min(slice.endSec - 0.05, startFrac * state.duration))
      : baseStartSec;

  player.play({
    interleaved: pcm,
    sampleRate: state.sampleRate,
    startSec: seekSec,
    endSec: baseEndSec,
    onProgress: (sec) => {
      const globalSec = useDecoded ? slice.startSec + sec : sec;
      trimmer.setPlayhead(globalSec / Math.max(0.01, state.duration));
    },
    onEnded: () => {
      trimmer.setPlayhead(null);
      syncUi();
    },
  });
  syncUi();
}

function triggerDownload(bytes, filename) {
  const blob = new Blob([bytes], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function compressAndSave() {
  if (state.mode !== 'trim' || state.busy || !state.originalPcm) return;
  showError('');
  player.stop();
  setBusy(true, 'Loading SpectroStream Encoder…');

  try {
    const slice = getTrimmedSlice();
    const encoded = await codec.encode(slice.interleaved, slice.samplePairs);
    const sstrBytes = packSstr({
      codes: encoded.codes,
      numFrames: encoded.numFrames,
      trimmedSamples: encoded.trimmedSamples,
      sampleRate: state.sampleRate,
    });
    state.lastSavedSstrBytes = sstrBytes.byteLength;

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `recording-${stamp}.sstr`;
    triggerDownload(sstrBytes, filename);
    const wavBytes = estimateWavBytes(slice.samplePairs);
    const ratio = Math.round(wavBytes / Math.max(1, sstrBytes.byteLength));
    syncUi();
    el.subline.textContent = `Saved ${filename} · ${formatBytes(wavBytes)} → ${formatBytes(sstrBytes.byteLength)} (${ratio}× smaller)`;
  } catch (err) {
    showError(`Compression failed: ${err.message}`);
  } finally {
    setBusy(false);
  }
}

async function openSstrFile(file) {
  if (!file || state.busy) return;
  showError('');
  player.stop();
  setBusy(true, `Opening ${file.name}…`);

  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    const unpacked = unpackSstr(buf);
    const decoded = await codec.decode(unpacked.codes, unpacked.numFrames, unpacked.trimmedSamples);
    loadAudioBuffer(decoded.interleaved, unpacked.sampleRate);
    state.lastSavedSstrBytes = buf.byteLength;
    syncUi();
  } catch (err) {
    showError(`Could not open .sstr file: ${err.message}`);
  } finally {
    setBusy(false);
  }
}

// --- Event Wiring ---
el.btnRecord.addEventListener('click', toggleRecording);
el.btnReset.addEventListener('click', resetToIdle);
el.btnSave.addEventListener('click', compressAndSave);
el.btnPlay.addEventListener('click', () => {
  if (player.playing) {
    player.stop();
    trimmer.setPlayhead(null);
    syncUi();
  } else {
    startPlaybackFrom();
  }
});
el.btnAb.addEventListener('click', () => {
  player.stop();
  state.playDecoded = !state.playDecoded;
  syncUi();
});

el.btnOpenSstr.addEventListener('click', () => el.fileInput.click());
el.fileInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (file) openSstrFile(file);
  el.fileInput.value = '';
});

el.dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  el.dropZone.classList.add('drag-over');
});
el.dropZone.addEventListener('dragleave', () => el.dropZone.classList.remove('drag-over'));
el.dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  el.dropZone.classList.remove('drag-over');
  const file = e.dataTransfer?.files?.[0];
  if (file) openSstrFile(file);
});

window.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || e.target.tagName === 'BUTTON' || e.target.tagName === 'INPUT') return;
  e.preventDefault();
  if (state.mode === 'trim') el.btnPlay.click();
  else toggleRecording();
});

if (new URLSearchParams(window.location.search).get('demo') === '1') {
  const sr = SPECTROSTREAM_SAMPLE_RATE;
  const n = Math.floor(sr * 1.5);
  const demo = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const env = Math.exp(-t * 1.2) * (0.7 + 0.3 * Math.sin(t * Math.PI * 4));
    const v = 0.38 * env * (Math.sin(2 * Math.PI * 220 * t) + 0.6 * Math.sin(2 * Math.PI * 329.63 * t));
    demo[i * 2] = v;
    demo[i * 2 + 1] = v * 0.92;
  }
  loadAudioBuffer(demo, sr);
} else {
  syncUi();
}
