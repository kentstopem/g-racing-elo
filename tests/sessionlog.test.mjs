import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Session-Log: lokal sammeln, erst nach dem Ende hochladen, Warteschlange bei Fehlern (Tristan 10.12.2026)
function load ({ failWrite = false } = {}) {
  const ls = new Map(), written = {}, deleted = [];
  let timers = [];
  const ctx = {
    console, Date, JSON, Math, Promise, Object, Array, String, Number,
    performance: { now: () => 1234 },
    setTimeout: (fn) => { timers.push(fn); return timers.length; }, clearTimeout () {},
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
  vm.runInContext(fs.readFileSync(new URL('../sessionlog.js', import.meta.url), 'utf8'), ctx);
  return { L: ctx.SessionLog, ls, written, deleted, ctx, runTimers: () => { const t = timers; timers = []; t.forEach(f => f()); } };
}

test('sammelt nur während der Sitzung, Status nur bei Änderung, keine Namen', () => {
  const { L, ls, runTimers } = load();
  L.cu({ type: 'status', start: 0, mode: 0, pit: [false, false] });   // vor Start: nichts
  L.start({ mode: 'race', laps: 30, ctrls: [1, 2], driverName: 'Markus' });
  L.cu({ type: 'status', start: 1, mode: 0, pit: [false, false] });
  L.cu({ type: 'status', start: 1, mode: 0, pit: [false, false] });
  L.cu({ type: 'status', start: 1, mode: 0, pit: [true, false] });
  L.cu({ type: 'timer', address: 1, sector: 1, timestamp: 5000 });
  L.tx('T2');
  L.ev('change'); L.ev('redFlag', { reason: 'buzzer' });
  runTimers();                 // lokal gespeichert wird höchstens alle 2 s
  const cur = JSON.parse(ls.get('sessLogCur'));
  assert.equal(cur.meta.driverName, undefined);
  const kinds = cur.e.map(e => e[1]);
  assert.deepEqual(kinds, ['cu', 'cu', 'tm', 'tx', 'ev']);
  assert.equal(cur.e[1][2].pit, '10');
  assert.equal(cur.e[4][2].reason, 'buzzer');
});

test('nach dem Ende hochladen, alte Logs aufräumen', async () => {
  const { L, ls, written, deleted } = load();
  L.start({ mode: 'race' }); L.tx('T2');
  L.finish('Ergebnis');
  assert.equal(ls.get('sessLogCur'), undefined);
  await L.flush();
  const [id] = Object.keys(written);
  assert.match(id, /^\d{4}-\d\d-\d\d_\d{6}$/);
  assert.equal(JSON.parse(written[id].data).length, 2);
  assert.deepEqual(JSON.parse(ls.get('sessLogQueue')), []);
  assert.equal(deleted.length, 1);
});

test('ohne Internet bleibt das Log in der Warteschlange', async () => {
  const { L, ls } = load({ failWrite: true });
  L.start({}); L.tx('T1'); L.finish();
  await L.flush();
  assert.equal(JSON.parse(ls.get('sessLogQueue')).length, 1);
});

test('abgestürzte Sitzung ohne Fortsetzen kommt beim nächsten Start in die Warteschlange', () => {
  const { L, ls, runTimers } = load();
  L.start({}); L.tx('T1'); runTimers();
  L._reset();                  // Neuladen: nur localStorage bleibt
  L.start({});
  assert.equal(JSON.parse(ls.get('sessLogQueue')).length, 1);
});
