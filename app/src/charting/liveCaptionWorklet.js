class LiveCaptionPcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Int16Array(4000);
    this.offset = 0;
    this.stopped = false;
    this.port.onmessage = () => {
      this.stopped = true;
      if (this.offset) this.flush();
      this.port.postMessage({ finished: true });
    };
  }

  flush() {
    const data = this.frame.slice(0, this.offset);
    this.port.postMessage({ samples: data }, [data.buffer]);
    this.offset = 0;
  }

  process(inputs) {
    if (this.stopped) return false;
    const samples = inputs[0]?.[0];
    if (!samples) return true;
    for (const value of samples) {
      this.frame[this.offset++] = Math.round(Math.max(-1, Math.min(1, value)) * (value < 0 ? 32768 : 32767));
      if (this.offset === this.frame.length) this.flush();
    }
    return true;
  }
}

registerProcessor('live-caption-pcm', LiveCaptionPcm);
