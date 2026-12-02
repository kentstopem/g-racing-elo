import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Nach dem Tanken: eigenes Tempo bei den nächsten zwei Durchfahrten nachsenden (Training 2.12.)
test('Tempo nach dem Tanken wird bei zwei Durchfahrten nachgesendet', () => {
  const clock = { now: 0 };
  const ctx = {
    console, performance: { now: () => clock.now }, setInterval: () => 0, clearInterval () {}, setTimeout: () => 0,
    localStorage: { getItem: () => null, setItem () {} },
    CU: { Commands: { press: b => 'press:' + b, speed: (c, v) => `speed:${c}:${v}`, brake: (c, v) => `brake:${c}:${v}` }, BUTTON: { ESC: 'ESC', START: 'START' } }
  };
  ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL('../cu-source.js', import.meta.url), 'utf8'), ctx);
  const hub = ctx.LiveCU.hub, sent = [];
  hub.state = 'connected'; hub.conn = { command: c => sent.push(c) };
  const src = new ctx.LiveCU.CuSource();
  src.setTuning(2, { speed: 12, brake: 10 });
  src.limitSpeed(2, 4);
  assert.deepEqual(sent, ['speed:2:4']);
  src.limitSpeed(2, null);
  assert.deepEqual(sent.slice(1), ['speed:2:12']);
  let ts = 1000;
  const cross = () => { clock.now += 6000; ts += 6000; src.onCu({ type: 'timer', address: 2, sector: 1, timestamp: ts }); };
  cross(); cross(); cross();
  assert.deepEqual(sent.slice(2), ['speed:2:12', 'speed:2:12']);
});
