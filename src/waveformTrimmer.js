/**
 * Minimalist Canvas waveform display with draggable start/end trim handles
 * and smooth playhead indicator. Supports mouse and touch pointer events.
 */

const BAR_COUNT = 84;
const PAD_X = 14;
const HANDLE_HIT_PX = 18;
const MIN_TRIM_SPAN = 0.02;

function computePeaks(interleaved, count) {
  const frames = Math.floor(interleaved.length / 2);
  if (frames <= 0) return new Float32Array(count);
  const peaks = new Float32Array(count);
  const step = Math.max(1, frames / count);
  let globalMax = 0.001;

  for (let i = 0; i < count; i++) {
    const start = Math.floor(i * step);
    const end = Math.min(frames, Math.max(start + 1, Math.floor((i + 1) * step)));
    let max = 0;
    for (let f = start; f < end; f++) {
      const amp = Math.max(Math.abs(interleaved[f * 2]), Math.abs(interleaved[f * 2 + 1]));
      if (amp > max) max = amp;
    }
    peaks[i] = max;
    if (max > globalMax) globalMax = max;
  }

  const norm = Math.max(0.18, globalMax);
  for (let i = 0; i < count; i++) {
    peaks[i] = Math.min(1, peaks[i] / norm);
  }
  return peaks;
}

function readPalette() {
  const isDark = document.documentElement.dataset.theme === 'dark';
  return {
    activeBar: isDark ? '#f4f4f5' : '#111113',
    mutedBar: isDark ? '#27272c' : '#d4d4d8',
    handle: isDark ? '#f4f4f5' : '#111113',
    trimFill: isDark ? 'rgba(255, 255, 255, 0.045)' : 'rgba(17, 17, 19, 0.045)',
    accentRed: '#ef4444',
  };
}

export function createWaveformTrimmer({ canvas, onTrimChange, onSeek }) {
  const ctx = canvas.getContext('2d');
  let mode = 'idle'; // 'idle' | 'recording' | 'trim'
  let liveBars = [];
  let peaks = new Float32Array(BAR_COUNT);
  let trimStart = 0;
  let trimEnd = 1;
  let playhead = null;
  let dragTarget = null;

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(240, Math.round(rect.width));
    const h = Math.max(88, Math.round(rect.height));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w, h };
  }

  function fracToX(frac, width) {
    return PAD_X + frac * (width - PAD_X * 2);
  }

  function xToFrac(clientX) {
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    return Math.max(0, Math.min(1, (x - PAD_X) / Math.max(1, rect.width - PAD_X * 2)));
  }

  function drawRoundedBar(x, y, w, h, radius) {
    const r = Math.min(radius, w / 2, h / 2);
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  }

  function draw() {
    const { w, h } = resize();
    const pal = readPalette();
    const midY = h / 2;
    const plotW = w - PAD_X * 2;
    ctx.clearRect(0, 0, w, h);

    if (mode === 'idle') {
      ctx.strokeStyle = pal.mutedBar;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 5]);
      ctx.beginPath();
      ctx.moveTo(PAD_X, midY);
      ctx.lineTo(w - PAD_X, midY);
      ctx.stroke();
      ctx.setLineDash([]);
      return;
    }

    if (mode === 'recording') {
      const slotW = plotW / BAR_COUNT;
      const barW = Math.max(2, slotW - 2.6);
      const recent = liveBars.slice(-BAR_COUNT);
      const startOffset = BAR_COUNT - recent.length;
      ctx.fillStyle = pal.accentRed;
      for (let i = 0; i < recent.length; i++) {
        const amp = Math.min(1, recent[i] * 2.4);
        const bh = Math.max(4, amp * (h - 24));
        const x = PAD_X + (startOffset + i) * slotW + (slotW - barW) / 2;
        drawRoundedBar(x, midY - bh / 2, barW, bh, 2);
      }
      return;
    }

    // Trim mode: selection highlight + bars + handles + playhead
    const xL = fracToX(trimStart, w);
    const xR = fracToX(trimEnd, w);
    ctx.fillStyle = pal.trimFill;
    ctx.beginPath();
    ctx.roundRect(xL, 8, Math.max(2, xR - xL), h - 16, 6);
    ctx.fill();

    const slotW = plotW / BAR_COUNT;
    const barW = Math.max(2, slotW - 2.6);
    for (let i = 0; i < BAR_COUNT; i++) {
      const frac = (i + 0.5) / BAR_COUNT;
      const inside = frac >= trimStart && frac <= trimEnd;
      const bh = Math.max(4, peaks[i] * (h - 28));
      const x = PAD_X + i * slotW + (slotW - barW) / 2;
      ctx.fillStyle = inside ? pal.activeBar : pal.mutedBar;
      drawRoundedBar(x, midY - bh / 2, barW, bh, 1.8);
    }

    drawHandle(xL, h, pal.handle);
    drawHandle(xR, h, pal.handle);

    if (playhead !== null) {
      const px = fracToX(playhead, w);
      ctx.strokeStyle = pal.accentRed;
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      ctx.moveTo(px, 8);
      ctx.lineTo(px, h - 8);
      ctx.stroke();
    }
  }

  function drawHandle(x, h, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, 8);
    ctx.lineTo(x, h - 8);
    ctx.stroke();

    ctx.fillStyle = color;
    drawRoundedBar(x - 4, h / 2 - 14, 8, 28, 3);
  }

  function hitTestHandle(clientX) {
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const xL = fracToX(trimStart, rect.width);
    const xR = fracToX(trimEnd, rect.width);
    const dL = Math.abs(x - xL);
    const dR = Math.abs(x - xR);
    if (dL <= HANDLE_HIT_PX && dL <= dR) return 'start';
    if (dR <= HANDLE_HIT_PX) return 'end';
    return null;
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (mode !== 'trim') return;
    const target = hitTestHandle(e.clientX);
    if (target) {
      dragTarget = target;
      canvas.setPointerCapture(e.pointerId);
      return;
    }
    const frac = xToFrac(e.clientX);
    if (frac >= trimStart && frac <= trimEnd && onSeek) {
      onSeek(frac);
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (mode !== 'trim') {
      canvas.style.cursor = 'default';
      return;
    }
    if (!dragTarget) {
      canvas.style.cursor = hitTestHandle(e.clientX) ? 'ew-resize' : 'pointer';
      return;
    }
    const frac = xToFrac(e.clientX);
    if (dragTarget === 'start') {
      trimStart = Math.min(frac, trimEnd - MIN_TRIM_SPAN);
    } else {
      trimEnd = Math.max(frac, trimStart + MIN_TRIM_SPAN);
    }
    draw();
    if (onTrimChange) onTrimChange(trimStart, trimEnd);
  });

  const endDrag = () => {
    dragTarget = null;
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  window.addEventListener('resize', draw);

  return {
    setIdle() {
      mode = 'idle';
      liveBars = [];
      playhead = null;
      draw();
    },
    setRecording() {
      mode = 'recording';
      liveBars = [];
      playhead = null;
      draw();
    },
    pushLivePeak(peak) {
      liveBars.push(peak);
      if (liveBars.length > BAR_COUNT * 2) liveBars.shift();
      draw();
    },
    setAudio(interleaved) {
      mode = 'trim';
      peaks = computePeaks(interleaved, BAR_COUNT);
      trimStart = 0;
      trimEnd = 1;
      playhead = null;
      draw();
    },
    setPlayhead(frac) {
      playhead = frac;
      draw();
    },
    getTrim: () => ({ trimStart, trimEnd }),
    redraw: draw,
  };
}
