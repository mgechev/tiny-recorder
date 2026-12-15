import { createThemeController } from './theme.js';
import { createAudioCapture } from './audioCapture.js';
import { createAudioPlayer } from './audioPlayer.js';
import { createWaveformTrimmer } from './waveformTrimmer.js';
import { createSpectroStreamClient } from './spectrostreamClient.js';
import { createSaveControl, runAudioExport } from './saveControl.js';
import {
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
  btnSaveMenu: document.getElementById('btn-save-menu'),
  saveMenu: document.getElementById('save-menu'),
  saveSplit: document.getElementById('save-split'),
};

const state = {
  mode: 'idle', // 'idle' | 'recording' | 'trim'
  busy: false,
  transitioning: false,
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

const saveControl = createSaveControl({
  splitEl: el.saveSplit,
  mainBtn: el.btnSave,
  caretBtn: el.btnSaveMenu,
  menuEl: el.saveMenu,
  onSelectExport: (format) => handleExport(format),
});

function showError(msg) {
  el.errorBanner.classList.toggle('hidden', !msg);
  el.errorBanner.textContent = msg || '';
}

function setBusy(isBusy, label = '') {
  state.busy = isBusy;
  saveControl.setDisabled(isBusy);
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
  saveControl.sync();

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
  if (state.busy || state.transitioning) return;
  showError('');

  if (state.mode === 'recording') {
    state.transitioning = true;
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
    } finally {
      state.transitioning = false;
    }
    return;
  }

  state.transitioning = true;
  player.clear();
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
    showError(
      err?.name === 'NotAllowedError'
        ? 'Microphone permission denied. Allow microphone access to record.'
        : err?.message || 'Unable to access microphone.',
    );
  } finally {
    state.transitioning = false;
  }
}

function loadAudioBuffer(interleaved, sampleRate) {
  player.stop();
  player.preload(interleaved, sampleRate);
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
  player.clear();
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

async function handleExport(format) {
  if (state.mode !== 'trim' || state.busy || !state.originalPcm) return;
  showError('');
  player.stop();
  setBusy(true, format === 'webm' ? 'Encoding .webm (Opus)…' : 'Loading SpectroStream Encoder…');

  try {
    const result = await runAudioExport({
      format,
      slice: getTrimmedSlice(),
      sampleRate: state.sampleRate,
      codec,
    });
    if (result.sstrBytes) state.lastSavedSstrBytes = result.sstrBytes;
    syncUi();
    el.subline.textContent = result.summary;
  } catch (err) {
    showError(`${format === 'webm' ? 'WebM' : 'SpectroStream'} export failed: ${err.message}`);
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
    const v = 0.65 * env * (Math.sin(2 * Math.PI * 220 * t) + 0.55 * Math.sin(2 * Math.PI * 329.63 * t));
    demo[i * 2] = v;
    demo[i * 2 + 1] = v * 0.92;
  }
  loadAudioBuffer(demo, sr);
} else {
  syncUi();
}
