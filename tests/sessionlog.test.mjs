import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Session-Log: lokal in Stücken sammeln, Neuladen überstehen, erst nach dem Ende hochladen (Tristan 10./14.12.2026)
const code = fs.readFileSync(new URL('../sessionlog.js', import.meta.url), 'utf8');

function env ({ failWrite = false, ls = new Map(), clock = { now: 1765000000000 } } = {}) {
  const written = {}, deleted = [];
  let timers = [];
  const listeners = {};
  const ctx = {
    console, JSON, Math, Promise, Object, Array, String, Number, Set,
    Date: class extends Date { constructor (...a) { super(...(a.length ? a : [clock.now])); } static now () { return clock.now; } },
    performance: { now: () => 1234, getEntriesByType: () => [{ type: 'reload' }] },
    setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout () {},
    setInterval: () => 1, clearInterval () {},
    addEventListener: (t, fn) => { listeners[t] = fn; },
    localStorage: { getItem: k => ls.get(k) ?? null, setItem: (k, v) => ls.set(k, String(v)), removeItem: k => ls.delete(k) },
    isAdmin: true,
    db: {
      collection: () => ({
        doc: id => ({ set: async d => { if (failWrite) throw new Error('offline'); written[id] = d; } }),
        where: () => ({ get: async () => ({ docs: [{ ref: { delete: async () => deleted.push('old') } }] }) })
      })
    }
  };
  ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return { L: ctx.SessionLog, ls, written, deleted, clock, listeners, runTimers: () => { const t = timers; timers = []; t.forEach(f => f()); } };
}
const entries = ls => {
  const head = JSON.parse(ls.get('sessLogCur'));
  const e = [];
  for (let i = 0; i < head.parts; i++) e.push(...JSON.parse(ls.get('sessLogCur:' + i) || '[]'));
  return { head, e };
};

test('sammelt nur während der Sitzung, Status nur bei Änderung, keine Namen', () => {
  const { L, ls, runTimers } = env();
  L.cu({ type: 'status', start: 0, mode: 0, pit: [false, false] });   // vor Start: nichts
  L.start({ mode: 'race', laps: 30, ctrls: [1, 2], driverName: 'Markus' });
  L.cu({ type: 'status', start: 1, mode: 0, pit: [false, false] });
  L.cu({ type: 'status', start: 1, mode: 0, pit: [false, false] });
  L.cu({ type: 'status', start: 1, mode: 0, pit: [true, false] });
  L.cu({ type: 'timer', address: 1, sector: 1, timestamp: 5000 });
  L.tx('T2');
  L.ev('change'); L.ev('redFlag', { reason: 'buzzer' });
  runTimers();
  const { head, e } = entries(ls);
  assert.equal(head.meta.driverName, undefined);
  assert.deepEqual(e.map(x => x[1]), ['app', 'cu', 'cu', 'tm', 'tx', 'ev']);
  assert.equal(e[2][2].pit, '10');
  assert.equal(e[5][2].reason, 'buzzer');
});

test('speichert in Stücken: alte Stücke werden nicht neu geschrieben', () => {
  const { L, ls, runTimers } = env();
  L.start({});
  const writes = new Map();
  const set = ls.set.bind(ls);
  ls.set = (k, v) => { writes.set(k, (writes.get(k) || 0) + 1); return set(k, v); };
  for (let round = 0; round < 30; round++) {
    for (let i = 0; i < 100; i++) L.cu({ type: 'timer', address: 1, sector: 1, timestamp: round * 1000 + i });
    runTimers();
  }
  const { head, e } = entries(ls);
  assert.ok(head.parts > 3, 'mehrere Stücke');
  assert.equal(e.length, 3001);
  assert.ok((writes.get('sessLogCur:0') || 0) <= 5, 'erstes Stück nur bis es voll ist geschrieben');
});

test('übersteht Neuladen: Eintrag „Seite neu geladen“, Fortsetzen schreibt weiter, Ende lädt hoch', async () => {
  const ls = new Map(), clock = { now: 1765000000000 };
  const a = env({ ls, clock });
  a.L.start({ mode: 'race' }); a.L.tx('T2'); a.runTimers();
  clock.now += 7000;                                   // Seite stirbt, 7 s später neu geladen
  const b = env({ ls, clock });
  b.L.resume(); b.L.tx('T1');
  b.L.finish('Ergebnis');
  await b.L.flush();
  const [id] = Object.keys(b.written);
  assert.match(id, /^\d{4}-\d\d-\d\d_\d{6}$/);
  const data = JSON.parse(b.written[id].data);
  const reload = data.find(x => x[2]?.msg === 'Seite neu geladen');
  assert.ok(reload, 'Neuladen im Log');
  assert.equal(reload[2].downMs, 7000);
  assert.equal(reload[2].nav, 'reload');
  assert.deepEqual(data.filter(x => x[1] === 'tx').map(x => x[2]), ['T2', 'T1']);
  assert.equal(ls.get('sessLogCur'), undefined);
  assert.equal(ls.get('sessLogCur:0'), undefined);
  assert.deepEqual(JSON.parse(ls.get('sessLogQueue')), []);
  assert.equal(b.deleted.length, 1);
});

test('neue Sitzung ohne Fortsetzen: altes Log samt Neuladen in die Warteschlange', () => {
  const ls = new Map();
  const a = env({ ls });
  a.L.start({}); a.L.tx('T1'); a.runTimers();
  const b = env({ ls });
  b.L.start({});
  const q = JSON.parse(ls.get('sessLogQueue'));
  assert.equal(q.length, 1);
  assert.ok(q[0].e.some(x => x[2]?.msg === 'Seite neu geladen'));
});

test('ohne Internet bleibt das Log in der Warteschlange, die ist größenbegrenzt', async () => {
  const { L, ls, clock } = env({ failWrite: true });
  for (let s = 0; s < 6; s++) {
    clock.now += 60000;
    L.start({});
    for (let i = 0; i < 8000; i++) L.cu({ type: 'timer', address: 1, sector: 1, timestamp: i });
    L.finish();
  }
  await L.flush();
  const raw = ls.get('sessLogQueue');
  assert.ok(raw.length <= 1500000, 'max. 1,5 MB');
  const q = JSON.parse(raw);
  assert.ok(q.length >= 1 && q.length < 6, 'älteste fliegen raus');
});
