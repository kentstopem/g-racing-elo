import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Bluetooth-Abbruch: kein automatisches Wiederverbinden (klappte an der Bahn nie), sofort „getrennt“,
// damit das Livecenter gleich „CU neu verbinden“ (Auswahlfenster) anbietet. Tristan 23.12.2026.
function load () {
  const ctx = { console, Date, Promise, TextDecoder, TextEncoder, setTimeout: fn => setImmediate(fn), clearTimeout () {} };
  ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL('../cu.js', import.meta.url), 'utf8'), ctx);
  return ctx.CU.Connection;
}

test('Abbruch → sofort getrennt, kein neuer Verbindungsversuch', async () => {
  const Connection = load();
  const ev = [];
  const c = new Connection({ onReconnect: () => ev.push('ok'), onDisconnect: () => ev.push('lost'), log: () => {} });
  let tries = 0;
  c.setup = async () => { tries++; };
  c.polling = true;
  c.lost();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(tries, 0);
  assert.equal(c.polling, false);
  assert.deepEqual(ev, ['lost']);
});
