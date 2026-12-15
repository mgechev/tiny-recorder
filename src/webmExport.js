import { Muxer, ArrayBufferTarget } from 'webm-muxer';

const OPUS_BITRATE = 24000;
const CHUNK_FRAMES = 9600; // 200 ms @ 48 kHz

function interleavedToPlanar(interleaved, startFrame, frameCount) {
  const planar = new Float32Array(frameCount * 2);
  for (let i = 0; i < frameCount; i++) {
    const srcIdx = (startFrame + i) * 2;
    planar[i] = interleaved[srcIdx];
    planar[frameCount + i] = interleaved[srcIdx + 1];
  }
  return planar;
}

async function encodeViaWebCodecs(interleaved, sampleRate) {
  const totalFrames = Math.floor(interleaved.length / 2);
  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    audio: {
      codec: 'A_OPUS',
      sampleRate,
      numberOfChannels: 2,
    },
  });

  let encodeError = null;
  const encoder = new AudioEncoder({
    output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
    error: (err) => {
      encodeError = err;
    },
  });

  encoder.configure({
    codec: 'opus',
    sampleRate,
    numberOfChannels: 2,
    bitrate: OPUS_BITRATE,
  });

  for (let offset = 0; offset < totalFrames; offset += CHUNK_FRAMES) {
    const count = Math.min(CHUNK_FRAMES, totalFrames - offset);
    const planar = interleavedToPlanar(interleaved, offset, count);
    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate,
      numberOfFrames: count,
      numberOfChannels: 2,
      timestamp: Math.round((offset / sampleRate) * 1e6),
      data: planar,
    });
    encoder.encode(audioData);
    audioData.close();
  }

  await encoder.flush();
  encoder.close();
  if (encodeError) throw encodeError;

  muxer.finalize();
  return new Uint8Array(muxer.target.buffer);
}

async function encodeViaMediaRecorder(interleaved, sampleRate) {
  const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus'
    : 'audio/webm';
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const ctx = new AudioCtx({ sampleRate });
  const frames = Math.floor(interleaved.length / 2);
  const buffer = ctx.createBuffer(2, frames, sampleRate);
  const chL = buffer.getChannelData(0);
  const chR = buffer.getChannelData(1);
  for (let i = 0; i < frames; i++) {
    chL[i] = interleaved[i * 2];
    chR[i] = interleaved[i * 2 + 1];
  }

  const dest = ctx.createMediaStreamDestination();
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.connect(dest);

  const chunks = [];
  const recorder = new MediaRecorder(dest.stream, { mimeType: mime, audioBitsPerSecond: OPUS_BITRATE });
  const done = new Promise((resolve, reject) => {
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    recorder.onerror = (e) => reject(e.error || new Error('MediaRecorder error'));
    recorder.onstop = async () => {
      const blob = new Blob(chunks, { type: mime });
      resolve(new Uint8Array(await blob.arrayBuffer()));
    };
  });

  recorder.start();
  src.start();
  src.onended = () => {
    recorder.stop();
    ctx.close();
  };
  return done;
}

/**
 * Encodes a trimmed 48 kHz interleaved stereo Float32Array into a standard
 * `.webm` (Opus) file. Uses instant WebCodecs when available, with a
 * MediaRecorder fallback otherwise.
 */
export async function encodeWebmOpus(interleaved, sampleRate = 48000) {
  if (typeof AudioEncoder === 'function' && typeof AudioData === 'function') {
    const support = await AudioEncoder.isConfigSupported({
      codec: 'opus',
      sampleRate,
      numberOfChannels: 2,
      bitrate: OPUS_BITRATE,
    });
    if (support.supported) {
      return encodeViaWebCodecs(interleaved, sampleRate);
    }
  }
  return encodeViaMediaRecorder(interleaved, sampleRate);
}
