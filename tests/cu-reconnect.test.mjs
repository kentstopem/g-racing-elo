import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Wiederverbinden nach Bluetooth-Abbruch: immer nur EINER zur Zeit (Session-Log 19.12.: vier gleichzeitig), bis 1 min
function load () {
  const ctx = { console, Date, Promise, TextDecoder, TextEncoder, setTimeout: fn => setImmediate(fn), clearTimeout () {} };
  ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL('../cu.js', import.meta.url), 'utf8'), ctx);
  return ctx.CU.Connection;
}
const flush = () => new Promise(r => setTimeout(r, 30));

test('mehrere Abbruch-Meldungen → nur ein Wiederverbinden, das klappt beim 3. Versuch', async () => {
  const Connection = load();
  const ev = [];
  const c = new Connection({ onRetry: () => ev.push('retry'), onReconnect: () => ev.push('ok'), onDisconnect: () => ev.push('lost'), log: () => {} });
  let tries = 0;
  c.setup = async () => { tries++; if (tries < 3) throw new Error('no longer in range'); };
  c.startPolling = () => ev.push('poll');
  c.lost(); c.lost(); c.lost(); c.lost();
  await flush();
  assert.equal(tries, 3);
  assert.deepEqual(ev, ['retry', 'ok', 'poll']);
});

test('klappt es 1 min lang nicht, kommt einmal „getrennt“', async () => {
  const Connection = load();
  Connection.RECOVER_MS = 50;
  const ev = [];
  const c = new Connection({ onRetry: () => ev.push('retry'), onReconnect: () => ev.push('ok'), onDisconnect: () => ev.push('lost'), log: () => {} });
  c.setup = async () => { await new Promise(r => setTimeout(r)); throw new Error('no longer in range'); };
  c.lost(); c.lost();
  await new Promise(r => setTimeout(r, 200));
  assert.deepEqual(ev, ['retry', 'lost']);
});

test('neue Verbindung von Hand beendet das automatische Wiederverbinden', async () => {
  const Connection = load();
  const ev = [];
  const c = new Connection({ onRetry: () => ev.push('retry'), onReconnect: () => ev.push('ok'), onDisconnect: () => ev.push('lost'), log: () => {} });
  c.setup = async () => { throw new Error('x'); };
  c.lost();
  c.gen = 99;                                     // so wie connect()/reconnectKnown() es tun
  await flush();
  assert.deepEqual(ev, ['retry']);
});
