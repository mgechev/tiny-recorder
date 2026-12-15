import test from 'node:test';
import assert from 'node:assert/strict';
import {
  packSstr,
  unpackSstr,
  estimateWavBytes,
  estimateSstrBytes,
  formatBytes,
  formatTime,
} from '../src/sstrFormat.js';

test('should round-trip 10-bit packed RVQ codes accurately across boundary values', () => {
  const numFrames = 7;
  const trimmedSamples = 11520;
  const codes = new Int32Array(numFrames * 12);
  const edgeValues = [0, 1, 2, 255, 256, 511, 512, 767, 1021, 1022, 1023, 412];
  for (let i = 0; i < codes.length; i++) {
    codes[i] = edgeValues[i % edgeValues.length];
  }

  const packed = packSstr({ codes, numFrames, trimmedSamples });
  assert.equal(packed.byteLength, 16 + numFrames * 15);

  const unpacked = unpackSstr(packed);
  assert.equal(unpacked.numFrames, numFrames);
  assert.equal(unpacked.trimmedSamples, trimmedSamples);
  assert.equal(unpacked.sampleRate, 48000);
  assert.deepEqual(Array.from(unpacked.codes), Array.from(codes));
});

test('should reject invalid magic bytes when unpacking .sstr', () => {
  const garbage = new Uint8Array(40);
  assert.throws(() => unpackSstr(garbage), /Not a valid \.sstr/);
});

test('should compute realistic ~500x compression ratio vs stereo 48 kHz WAV', () => {
  const oneMinuteSamples = 48000 * 60;
  const wav = estimateWavBytes(oneMinuteSamples);
  const sstr = estimateSstrBytes(oneMinuteSamples);
  assert.ok(wav / sstr > 480 && wav / sstr < 540);
  assert.equal(formatBytes(22500), '22.5 KB');
  assert.equal(formatTime(68.4), '01:08.4');
});
