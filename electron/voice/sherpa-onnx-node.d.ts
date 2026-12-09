/** The parts of sherpa-onnx-node the voice engine uses; the package ships no TypeScript types. */
declare module 'sherpa-onnx-node' {
  interface OfflineTts {
    generateAsync(request: unknown): Promise<{ samples: Float32Array; sampleRate: number }>;
  }
  interface OfflineStream {
    acceptWaveform(wave: { sampleRate: number; samples: Float32Array }): void;
  }
  interface OfflineRecognizer {
    createStream(): OfflineStream;
    decode(stream: OfflineStream): void;
    getResult(stream: OfflineStream): { text: string };
  }
  const sherpa: {
    OfflineTts: { createAsync(config: unknown): Promise<OfflineTts> };
    OfflineRecognizer: new (config: unknown) => OfflineRecognizer;
    GenerationConfig: new (config: unknown) => unknown;
  };
  export default sherpa;
}
