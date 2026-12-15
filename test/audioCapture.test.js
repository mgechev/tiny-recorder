import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeInterleavedPcm } from '../src/audioCapture.js';

test('should boost quiet microphone audio up to 0.88 peak without clipping', () => {
  const quiet = new Float32Array([0.04, -0.04, 0.08, -0.02]);
  const boosted = normalizeInterleavedPcm(quiet);
  const peak = Math.max(...boosted.map(Math.abs));
  assert.ok(Math.abs(peak - 0.88) < 0.01);
});

test('should leave near-silence untouched so noise floor is not amplified', () => {
  const silence = new Float32Array([0.0005, -0.0004, 0.0002, 0]);
  const result = normalizeInterleavedPcm(silence);
  assert.equal(result, silence);
});

test('should leave already-loud audio untouched', () => {
  const loud = new Float32Array([0.92, -0.85, 0.4, -0.3]);
  const result = normalizeInterleavedPcm(loud);
  assert.equal(result, loud);
});
