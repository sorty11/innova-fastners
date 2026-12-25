/**
 * Safely normalizes quiet microphone recordings using Web Audio API
 * without clipping, and encodes to 16-bit PCM WAV for universal Android
 * playback and speech-to-text compatibility.
 */
export async function normalizeVoiceNoteBlob(
  rawBlob: Blob,
  fallbackMime: string,
): Promise<{ blob: Blob; mime: string; ext: string }> {
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    const ext = fallbackMime.includes("mp4") ? "m4a" : "webm";
    return { blob: rawBlob, mime: fallbackMime, ext };
  }

  const ctx = new AudioCtx();
  try {
    const arrayBuffer = await rawBlob.arrayBuffer();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);

    const numChannels = audioBuffer.numberOfChannels;
    const length = audioBuffer.length;
    const sampleRate = audioBuffer.sampleRate;

    // Mix down to mono for clear voice notes & smaller file size
    const mono = new Float32Array(length);
    for (let ch = 0; ch < numChannels; ch++) {
      const channelData = audioBuffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        mono[i] += channelData[i] / numChannels;
      }
    }

    // Downsample to 16 kHz mono when OfflineAudioContext is available (standard speech rate for Android & Gemini)
    let targetSamples = mono;
    let targetSampleRate = sampleRate;
    const OfflineCtx =
      window.OfflineAudioContext ||
      (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;

    if (OfflineCtx && sampleRate !== 16000) {
      try {
        const targetLength = Math.max(1, Math.ceil(audioBuffer.duration * 16000));
        const offline = new OfflineCtx(1, targetLength, 16000);
        const monoBuf = offline.createBuffer(1, length, sampleRate);
        monoBuf.copyToChannel(mono, 0);
        const src = offline.createBufferSource();
        src.buffer = monoBuf;
        src.connect(offline.destination);
        src.start(0);
        const rendered = await offline.startRendering();
        targetSamples = rendered.getChannelData(0);
        targetSampleRate = 16000;
      } catch {
        // Fallback to original sampleRate
      }
    }

    // Measure peak amplitude
    let peak = 0;
    for (let i = 0; i < targetSamples.length; i++) {
      const abs = Math.abs(targetSamples[i]);
      if (abs > peak) peak = abs;
    }

    // Safe gain: boost quiet speech up to ~0.89 (-1 dBFS), cap at 8x so noise floor isn't over-amplified
    const targetPeak = 0.89;
    const gain = peak > 0.002 && peak < targetPeak ? Math.min(targetPeak / peak, 8.0) : 1.0;

    if (gain > 1.0) {
      for (let i = 0; i < targetSamples.length; i++) {
        const sample = targetSamples[i] * gain;
        targetSamples[i] = Math.max(-0.98, Math.min(0.98, sample));
      }
    }

    const wavBuffer = encodeMonoWav(targetSamples, targetSampleRate);
    return {
      blob: new Blob([wavBuffer], { type: "audio/wav" }),
      mime: "audio/wav",
      ext: "wav",
    };
  } catch {
    const ext = fallbackMime.includes("mp4") ? "m4a" : "webm";
    return { blob: rawBlob, mime: fallbackMime, ext };
  } finally {
    await ctx.close().catch(() => {});
  }
}

function encodeMonoWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const bytesPerSample = 2;
  const dataLength = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataLength, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true); // 16-bit
  writeString(36, "data");
  view.setUint32(40, dataLength, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return buffer;
}
