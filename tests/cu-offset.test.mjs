import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// CU-Uhr → App-Uhr: eine verspätete Bluetooth-Meldung darf die nächste Runde nicht verkürzen (Bahn 24.11.)
function load () {
  const clock = { now: 0 };
  const ctx = {
    console, performance: { now: () => clock.now },
    setInterval: () => 0, clearInterval () {},
    localStorage: { getItem: () => null, setItem () {} },
    CU: { Commands: { press: b => 'press:' + b }, BUTTON: { ESC: 'ESC', START: 'START' } }
  };
  ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL('../cu-source.js', import.meta.url), 'utf8'), ctx);
  const src = new ctx.LiveCU.CuSource();
  const laps = [];
  src.on(ev => { if (ev.type === 'lap') laps.push(ev.t); });
  // Durchfahrt bei CU-Zeit ts, kommt mit delay ms Verzögerung in der App an
  let base = 100000;
  const cross = (ts, delay = 50) => { clock.now = base + ts + delay; src.onCu({ type: 'timer', address: 1, sector: 1, timestamp: ts }); };
  return { cross, laps, restart: () => { base = clock.now + 2000; } };
}

test('verspätete Meldung (> 3 s) verschiebt die folgenden Runden nicht', () => {
  const { cross, laps } = load();
  cross(10000); cross(16000); cross(22000, 4000); cross(28000); cross(34000);
  const d = laps.slice(1).map((t, i) => t - laps[i]);
  assert.deepEqual(d, [6000, 6000, 6000, 6000]);
});

test('CU-Neustart (Uhr springt zurück) richtet neu aus', () => {
  const { cross, laps, restart } = load();
  cross(50000); cross(56000);
  restart(); cross(1000); cross(7000);   // CU neu gestartet, App-Uhr läuft weiter
  assert.equal(laps[3] - laps[2], 6000);
  assert.ok(laps[2] > laps[1]);
});

test('CU-Uhr geht nach: Rote Flagge liegt auf derselben Zeitachse wie die Runden', () => {
  const clock = { now: 0 };
  const ctx = {
    console, performance: { now: () => clock.now },
    setInterval: () => 0, clearInterval () {},
    localStorage: { getItem: () => null, setItem () {} },
    CU: { Commands: { press: b => 'press:' + b }, BUTTON: { ESC: 'ESC', START: 'START' } }
  };
  ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL('../cu-source.js', import.meta.url), 'utf8'), ctx);
  const src = new ctx.LiveCU.CuSource();
  const laps = [];
  src.on(ev => { if (ev.type === 'lap') laps.push(ev.t); });
  // CU-Uhr läuft 0,1 % langsamer: nach 30 min ~1,8 s Rückstand
  const app = ts => 100000 + ts * 1.001 + 50;
  let ts = 0;
  for (; ts <= 1800000; ts += 6000) { clock.now = app(ts); src.onCu({ type: 'timer', address: 1, sector: 1, timestamp: ts }); }
  const lastCrossTs = ts - 6000;
  // Rote Flagge 2 s (CU-Zeit) nach der letzten Durchfahrt
  clock.now = app(lastCrossTs + 2000);
  const running = src.now() - laps.at(-1);
  assert.ok(Math.abs(running - 2000) < 60, 'laufende Runde ' + running);
});

// Training mit 6 Autos (Session-Log 19.12.2026): Die CU lieferte Durchfahrten bis zu 80 s verspätet und durcheinander.
// Das galt als CU-Neustart → Uhr neu ausgerichtet → falsche Runde (7,141 s als Rekord). Jetzt: verspätete ignorieren.
test('verspätete, ältere Durchfahrten gelten nicht als CU-Neustart und ergeben keine Runde', () => {
  const clock = { now: 0 };
  const ctx = {
    console, performance: { now: () => clock.now },
    setInterval: () => 0, clearInterval () {},
    localStorage: { getItem: () => null, setItem () {} },
    CU: { Commands: { press: b => 'press:' + b }, BUTTON: { ESC: 'ESC', START: 'START' } }
  };
  ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL('../cu-source.js', import.meta.url), 'utf8'), ctx);
  const src = new ctx.LiveCU.CuSource();
  const laps = [];
  src.on(ev => { if (ev.type === 'lap') laps.push([ev.ctrl, ev.t]); });
  const off = 9325000;
  const m = (now, a, ts) => { clock.now = now; src.onCu({ type: 'timer', address: a, sector: 1, timestamp: ts }); };
  // Ausschnitt aus dem Log (Regler 1): 698240 kommt rechtzeitig, danach 623632/632536/641784 verspätet
  m(off + 612700, 1, 612670);
  m(off + 698250, 1, 698240);
  m(off + 706391, 1, 623632);
  m(off + 706630, 1, 632536);
  m(off + 706752, 1, 641784);
  m(off + 706000 + 300, 6, 705179);
  m(off + 705320, 1, 705300);
  const one = laps.filter(l => l[0] === 1).map(l => l[1]);
  assert.equal(one.length, 3);                          // 612670, 698240, 705300 – die drei verspäteten nicht
  assert.ok(Math.abs((one[2] - one[1]) - 7060) < 5);    // echte Rundenzeit, keine Neuausrichtung
});

test('CU-Uhr springt nach Kurzschluss/Neuverbindung weniger als 2 min zurück: trotzdem Neustart', () => {
  const clock = { now: 0 };
  const ctx = {
    console, performance: { now: () => clock.now },
    setInterval: () => 0, clearInterval () {},
    localStorage: { getItem: () => null, setItem () {} },
    CU: { Commands: { press: b => 'press:' + b }, BUTTON: { ESC: 'ESC', START: 'START' } }
  };
  ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL('../cu-source.js', import.meta.url), 'utf8'), ctx);
  const src = new ctx.LiveCU.CuSource();
  const laps = [];
  src.on(ev => { if (ev.type === 'lap') laps.push(ev.t); });
  const m = (now, ts) => { clock.now = now; src.onCu({ type: 'timer', address: 1, sector: 1, timestamp: ts }); };
  m(200000, 100000); m(206000, 106000);
  ctx.LiveCU.hub.clockReset = true;                     // Kurzschluss erkannt / Bluetooth neu verbunden
  m(260000, 50000); m(266000, 56000);
  assert.equal(laps.length, 4);
  assert.equal(laps[3] - laps[2], 6000);
});
