# tiny-recorder

Minimalist in-browser audio recorder with waveform trimming, Light & Dark modes, and **real SpectroStream neural audio compression** (~512× smaller than uncompressed 48 kHz stereo WAV).

## Features

- **Record & Stop**: Captures 48 kHz PCM directly from your microphone via `AudioWorklet`.
- **Trim Waveform**: Drag the left and right handles to select the exact clip you want, with instant trimmed playback.
- **SpectroStream Compression (`.sstr`) + `.webm` Export**: Defaults to Google DeepMind's **SpectroStream** ONNX encoder & decoder directly in the browser via `onnxruntime-web` (**3.0 kbps ≈ 22.5 KB/minute**, ~500× smaller than WAV), with a split dropdown to also export standard **`.webm` (Opus)** files via WebCodecs.
- **Re-open & Play `.sstr`**: Drag and drop (or click **Open `.sstr`**) to decode and listen to any saved `.sstr` recording right in the browser.
- **Minimalist Light & Dark Mode**: Respects system preference with a one-click theme toggle.

## Local Development

```bash
npm install
npm run dev
```

Open `http://localhost:5178`.

## Model Attribution

SpectroStream ONNX weights are loaded on demand (and cached locally in browser Cache Storage) from [`blanchon/magenta-realtime-2-onnx`](https://huggingface.co/blanchon/magenta-realtime-2-onnx) (derived from Google DeepMind's `google/magenta-realtime-2`, CC-BY-4.0).
