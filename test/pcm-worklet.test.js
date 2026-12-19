'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

// Capture the processor registered by the worklet without changing its browser entry point.
function worklet(t, sampleRate, chunkSamples) {
  const file = require.resolve('../public/pcm-worklet.js');
  const messages = [];
  let Processor;

  t.after(() => {
    delete require.cache[file];
    delete globalThis.AudioWorkletProcessor;
    delete globalThis.registerProcessor;
    delete globalThis.sampleRate;
  });

  function postMessage(message, transfer) {
    // Transfer the buffer like a MessagePort so the worklet cannot reuse it.
    const data = structuredClone(message, { transfer });
    if (typeof data === 'string') {
      messages.push(data);
    } else {
      assert.ok(data instanceof ArrayBuffer);
      messages.push(Array.from(new Int16Array(data)));
    }
  }

  globalThis.sampleRate = sampleRate;
  globalThis.AudioWorkletProcessor = class {
    constructor() {
      this.port = { postMessage };
    }
  };
  globalThis.registerProcessor = (name, ctor) => {
    assert.equal(name, 'pcm-processor');
    Processor = ctor;
  };
  require(file);

  const processor = new Processor({ processorOptions: { chunkSamples } });
  return {
    messages,
    process(...channels) {
      const input = channels.map((channel) => Float32Array.from(channel));
      assert.equal(processor.process([input]), true);
    },
    flush() {
      processor.port.onmessage({ data: 'flush' });
    },
  };
}

test('16 kHz samples map to signed 16-bit PCM', (t) => {
  const pcm = worklet(t, 16000, 5);
  pcm.process([-1, -0.5, 0, 0.5, 1]);
  assert.deepEqual(pcm.messages, [[-32768, -16384, 0, 16383, 32767]]);
});

test('samples outside the unit range are clamped before conversion', (t) => {
  const pcm = worklet(t, 16000, 4);
  pcm.process([-2, -1.25, 1.25, 2]);
  assert.deepEqual(pcm.messages, [[-32768, -32768, 32767, 32767]]);
});

test('48 kHz input averages groups of three even across process calls', (t) => {
  const pcm = worklet(t, 48000, 1);
  pcm.process([1, 0]);
  assert.deepEqual(pcm.messages, []);
  pcm.process([0, 0, -1]);
  assert.deepEqual(pcm.messages, [[10922]]);
  pcm.process([0]);
  assert.deepEqual(pcm.messages, [[10922], [-10922]]);
});

test('stereo channels are averaged into mono', (t) => {
  const pcm = worklet(t, 16000, 3);
  pcm.process([1, 1, 0], [-1, 0, -1]);
  assert.deepEqual(pcm.messages, [[0, 16383, -16384]]);
});

test('flush posts only the remaining samples before the acknowledgement', (t) => {
  const pcm = worklet(t, 16000, 3);
  pcm.process([1, 0, -1, 0.5, -0.5]);
  assert.deepEqual(pcm.messages, [[32767, 0, -32768]]);
  pcm.flush();
  assert.deepEqual(pcm.messages, [[32767, 0, -32768], [16383, -16384], 'flushed']);
});

test('a full 100 ms chunk needs no extra buffer on flush', (t) => {
  const pcm = worklet(t, 16000);
  pcm.process(new Float32Array(1599));
  assert.deepEqual(pcm.messages, []);
  pcm.process([1]);
  assert.equal(pcm.messages.length, 1);
  assert.equal(pcm.messages[0].length, 1600);
  assert.equal(pcm.messages[0][1599], 32767);
  pcm.flush();
  assert.equal(pcm.messages.length, 2);
  assert.equal(pcm.messages[1], 'flushed');
});
