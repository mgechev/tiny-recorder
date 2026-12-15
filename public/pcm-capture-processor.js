class PcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (!input || !input.length) return true;
    const ch0 = input[0];
    const ch1 = input[1] || ch0;
    const copyL = new Float32Array(ch0);
    const copyR = new Float32Array(ch1);
    this.port.postMessage({ left: copyL, right: copyR }, [copyL.buffer, copyR.buffer]);
    return true;
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
