import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Rote Flagge: Strecke von Hand freigeben (ESC), Tuning senden, „Zurück zu Rot“ (START)
function load () {
  let now = 0; const intervals = []; let timeouts = [];
  const ctx = {
    console, performance: { now: () => now },
    setInterval: fn => { intervals.push(fn); return intervals.length; }, clearInterval: id => { if (id) intervals[id - 1] = null; },
    setTimeout: (fn, ms) => { timeouts.push({ fn, at: now + (ms || 0) }); return timeouts.length; }, clearTimeout () {},
    localStorage: { getItem: () => null, setItem () {} },
    CU: { Commands: { press: b => 'press:' + b, speed: (c, v) => `speed:${c}:${v}`, brake: (c, v) => `brake:${c}:${v}` }, BUTTON: { ESC: 'ESC', START: 'START' } }
  };
  ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL('../cu-source.js', import.meta.url), 'utf8'), ctx);
  const hub = ctx.LiveCU.hub, sent = [];
  hub.state = 'connected'; hub.conn = { command: c => sent.push(c) };
  hub.subscribe = () => () => {};
  const run = ms => {
    const end = now + ms;
    while (now < end) {
      now += 50;
      const due = timeouts.filter(t => t.at <= now); timeouts = timeouts.filter(t => t.at > now);
      due.forEach(t => t.fn());
      if (now % 150 === 0) intervals.forEach(f => f && f());
    }
  };
  return { ctx, hub, sent, run };
}

test('Rot: Tuning wird nicht gesendet, erst nach „Strecke freigeben“; „Zurück zu Rot“ drückt START', () => {
  const { ctx, hub, sent, run } = load();
  hub.lastStatus = { start: 1 };
  const src = new ctx.LiveCU.CuSource();
  src.stopCars(); run(300); sent.length = 0;
  assert.equal(src.setTuning(3, { speed: 12, brake: 9 }, { send: true, atRed: true }), false, 'bei Rot gemerkt, nicht gesendet');
  run(1500);
  assert.deepEqual(sent, []);
  src.openTrack();
  assert.equal(src.trackOpen, true);
  assert.ok(sent.includes('press:ESC'));
  assert.equal(src.setTuning(3, { speed: 12, brake: 9 }, { send: true, atRed: true }), true);
  hub.lastStatus = { start: 0 };                 // CU frei
  run(500);
  assert.ok(sent.includes('speed:3:12') && sent.includes('brake:3:9'), 'Tuning gesendet, sobald frei');
  run(3000);
  assert.ok(!sent.includes('press:START'), 'bleibt frei bis „Zurück zu Rot“');
  src.stopCars();
  assert.equal(sent.at(-1), 'press:START');
  assert.equal(src.trackOpen, false);
  src.close();
});

test('Freigegeben: Buzzer (0 → 1) geht wieder auf Rot', () => {
  const { ctx, hub, run } = load();
  hub.lastStatus = { start: 0 };
  const src = new ctx.LiveCU.CuSource();
  src.openTrack(); run(300);
  src.onCu({ type: 'status', start: 0, pit: [] });
  src.onCu({ type: 'status', start: 1, pit: [] });
  assert.equal(src.want, 'hold');
  src.close();
});
test('Grüne Strecke: Tuning wie bisher direkt, kein ESC/START', () => {
  const { ctx, hub, sent, run } = load();
  hub.lastStatus = { start: 0 };
  const src = new ctx.LiveCU.CuSource();
  src.setTuning(2, { speed: 10, brake: 10 }, { send: true });
  run(1500);
  assert.deepEqual(sent, ['speed:2:10', 'brake:2:10']);
  src.close();
});

test('Rote Flagge: zweiter Buzzer startet Ampel → kein ESC, Hinweis, danach sofort START', () => {
  const { ctx, hub, sent, run } = load();
  hub.lastStatus = { start: 1 };
  const src = new ctx.LiveCU.CuSource();
  const evs = []; src.on(e => evs.push(e.type));
  src.stopCars(); run(300);
  src.onCu({ type: 'status', start: 1, pit: [] });
  sent.length = 0;
  for (const st of [2, 3, 4, 5, 6, 7]) { hub.lastStatus = { start: st }; src.onCu({ type: 'status', start: st, pit: [] }); run(600); }
  assert.ok(!sent.includes('press:ESC'), 'kein ESC während der Ampel');
  assert.equal(evs.filter(t => t === 'foreignCountdown').length, 1);
  assert.ok(!evs.includes('go') && !evs.includes('lights'));
  hub.lastStatus = { start: 0 };
  src.onCu({ type: 'status', start: 0, pit: [] });
  assert.equal(sent.at(-1), 'press:START', 'sofort, ohne auf die Schleife zu warten');
  src.close();
});

test('Sitzung öffnen bei freier Strecke: nur EIN START (sonst startet die CU ihre eigene Ampel, Log 17./18.12.)', () => {
  const { ctx, hub, sent, run } = load();
  hub.lastStatus = { start: 0 };
  run(1000);                                              // App läuft schon eine Weile
  const src = new ctx.LiveCU.CuSource();
  src.stopCars();                                         // → START (0 → 1)
  src.onCu({ type: 'status', start: 0, pit: [] });        // erste Statusmeldung der neuen Sitzung, CU noch auf 0
  assert.deepEqual(sent.filter(c => c === 'press:START'), ['press:START']);
  run(300);
  assert.deepEqual(sent.filter(c => c === 'press:START'), ['press:START'], 'kein zweites START vor der Wiederholzeit');
  src.close();
});

test('Kurzschluss: CU startet neu (mode 4 → 0) → Rote Flagge „short“, einmal', () => {
  const { ctx, hub, run } = load();
  run(1000);
  hub.lastStatus = { start: 0, mode: 4 };
  const src = new ctx.LiveCU.CuSource();
  const evs = []; src.on(e => evs.push(e.type));
  src.onCu({ type: 'status', start: 0, mode: 4, pit: [true, false] });
  src.onCu({ type: 'status', start: 0, mode: 4, pit: [true, false] });
  assert.ok(!evs.includes('short'), 'erste Meldung und gleicher Modus: nichts');
  src.onCu({ type: 'status', start: 0, mode: 0, pit: [false, false] });
  src.onCu({ type: 'status', start: 0, mode: 0, pit: [false, false] });
  assert.equal(evs.filter(t => t === 'short').length, 1);
  assert.ok(evs.includes('pit'), 'Box-Bit fällt normal weg');
  src.close();
});

test('Rot halten: nach einem START aus 0 frühestens nach 2,5 s ein zweites (sonst Ampel der CU, Log 20.12.)', () => {
  const { ctx, hub, sent, run } = load();
  run(1000);
  hub.lastStatus = { start: 0 };
  const src = new ctx.LiveCU.CuSource();
  src.stopCars();
  run(2000);                                              // CU meldet weiter 0 (verspätet nach Neustart)
  assert.equal(sent.filter(c => c === 'press:START').length, 1);
  run(1000);
  assert.equal(sent.filter(c => c === 'press:START').length, 2, 'nach 2,5 s wiederholen');
  src.close();
});

test('Ampel: „go“ bei Stufe 6, „released“ bei Stufe 7 (Lampen aus, Autos fahren)', () => {
  const { ctx, hub, run } = load();
  run(1000);
  hub.lastStatus = { start: 1 };
  const src = new ctx.LiveCU.CuSource();
  const evs = []; src.on(e => evs.push(e.type));
  src.onCu({ type: 'status', start: 1, pit: [] });
  src.startLights(); run(200);
  for (const st of [2, 3, 4, 5, 6]) { hub.lastStatus = { start: st }; src.onCu({ type: 'status', start: st, pit: [] }); }
  assert.ok(evs.includes('go'));
  assert.ok(!evs.includes('released'));
  for (const st of [7, 0]) { hub.lastStatus = { start: st }; src.onCu({ type: 'status', start: st, pit: [] }); }
  assert.deepEqual(evs.filter(t => t === 'go' || t === 'released'), ['go', 'released']);
  src.close();
});
