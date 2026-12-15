import { encodeWebmOpus } from './webmExport.js';
import { packSstr, estimateWavBytes, formatBytes } from './sstrFormat.js';

function triggerDownload(bytes, filename, mimeType) {
  const blob = new Blob([bytes], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Manages the split Save dropdown (.sstr default + .webm secondary)
 * and executes the selected export pipeline cleanly.
 */
export function createSaveControl({
  splitEl,
  mainBtn,
  caretBtn,
  menuEl,
  onSelectExport,
}) {
  let activeFormat = 'sstr';

  function closeMenu() {
    menuEl.classList.add('hidden');
    caretBtn.setAttribute('aria-expanded', 'false');
  }

  function toggleMenu() {
    const willOpen = menuEl.classList.contains('hidden');
    menuEl.classList.toggle('hidden', !willOpen);
    caretBtn.setAttribute('aria-expanded', String(willOpen));
  }

  function syncButtons() {
    mainBtn.textContent = activeFormat === 'webm' ? 'Save .webm' : 'Save .sstr';
    menuEl.querySelectorAll('.save-option').forEach((opt) => {
      const isSelected = opt.dataset.format === activeFormat;
      opt.classList.toggle('active', isSelected);
      opt.setAttribute('aria-checked', String(isSelected));
    });
  }

  mainBtn.addEventListener('click', () => {
    closeMenu();
    onSelectExport(activeFormat);
  });

  caretBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleMenu();
  });

  menuEl.querySelectorAll('.save-option').forEach((opt) => {
    opt.addEventListener('click', () => {
      activeFormat = opt.dataset.format;
      syncButtons();
      closeMenu();
      onSelectExport(activeFormat);
    });
  });

  document.addEventListener('click', (e) => {
    if (!splitEl.contains(e.target)) closeMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMenu();
  });

  syncButtons();

  return {
    setDisabled(disabled) {
      mainBtn.disabled = disabled;
      caretBtn.disabled = disabled;
      if (disabled) closeMenu();
    },
    get format() {
      return activeFormat;
    },
    sync: syncButtons,
  };
}

/**
 * Runs either SpectroStream (.sstr) or Opus (.webm) export and downloads the file.
 */
export async function runAudioExport({ format, slice, sampleRate, codec }) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const wavBytes = estimateWavBytes(slice.samplePairs);

  if (format === 'webm') {
    const bytes = await encodeWebmOpus(slice.interleaved, sampleRate);
    const filename = `recording-${stamp}.webm`;
    triggerDownload(bytes, filename, 'audio/webm');
    const ratio = Math.round(wavBytes / Math.max(1, bytes.byteLength));
    return {
      savedBytes: bytes.byteLength,
      summary: `Saved ${filename} · ${formatBytes(wavBytes)} → ${formatBytes(bytes.byteLength)} (${ratio}× smaller)`,
    };
  }

  const encoded = await codec.encode(slice.interleaved, slice.samplePairs);
  const bytes = packSstr({
    codes: encoded.codes,
    numFrames: encoded.numFrames,
    trimmedSamples: encoded.trimmedSamples,
    sampleRate,
  });
  const filename = `recording-${stamp}.sstr`;
  triggerDownload(bytes, filename, 'application/octet-stream');
  const ratio = Math.round(wavBytes / Math.max(1, bytes.byteLength));
  return {
    savedBytes: bytes.byteLength,
    sstrBytes: bytes.byteLength,
    summary: `Saved ${filename} · ${formatBytes(wavBytes)} → ${formatBytes(bytes.byteLength)} (${ratio}× smaller)`,
  };
}
