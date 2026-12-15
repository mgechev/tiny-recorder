/**
 * Main-thread Promise client for the SpectroStream ONNX Web Worker.
 */

export function createSpectroStreamClient({ onStatus }) {
  const worker = new Worker(new URL('./spectrostream.worker.js', import.meta.url), {
    type: 'module',
  });

  const pending = new Map();
  let nextId = 1;

  worker.onmessage = (event) => {
    const msg = event.data;
    if (msg.type === 'status') {
      if (onStatus) onStatus(msg);
      return;
    }
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.ok) entry.resolve(msg.result);
    else entry.reject(new Error(msg.error));
  };

  worker.onerror = (err) => {
    const error = new Error(err.message || 'SpectroStream worker error');
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  };

  function callWorker(action, payload, transfer = []) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, action, payload }, transfer);
    });
  }

  async function encode(interleaved, trimmedSamples) {
    const copy = new Float32Array(interleaved);
    return callWorker('encode', { interleaved: copy, trimmedSamples }, [copy.buffer]);
  }

  async function decode(codes, numFrames, trimmedSamples) {
    const copy = new Int32Array(codes);
    return callWorker('decode', { codes: copy, numFrames, trimmedSamples }, [copy.buffer]);
  }

  function dispose() {
    worker.terminate();
  }

  return { encode, decode, dispose };
}
