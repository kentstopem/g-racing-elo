import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ctx = { console }; ctx.window = ctx; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL('../masterdata.js', import.meta.url), 'utf8'), ctx);
const { suggestLateCar } = ctx.MasterData;
// Fahrer 0 (stärkster) hat Auto 20 (langsam), Fahrer 1 → 12, Fahrer 2 → 5
const pairs = [{ d: 0, s: 20 }, { d: 1, s: 12 }, { d: 2, s: 5 }];

test('Nachzügler zwischen zwei Fahrern bekommt ein Auto aus der Lücke', () => {
  const r = suggestLateCar(pairs, 1.5, [{ id: 'a', s: 3 }, { id: 'b', s: 8 }, { id: 'c', s: 15 }]);
  assert.equal(r.carId, 'b'); assert.equal(r.inGap, true);
});

test('Lücke leer: nächstes freies Auto, bei Gleichstand das langsamere', () => {
  const p = [{ d: 0, s: 20 }, { d: 1, s: 12 }, { d: 2, s: 11 }];
  const r = suggestLateCar(p, 1.5, [{ id: 'fast', s: 10 }, { id: 'slow', s: 13 }, { id: 'far', s: 2 }]);
  assert.equal(r.carId, 'slow'); assert.equal(r.inGap, false); assert.equal(r.off, 1);
});

test('Neuer ist der Stärkste: Auto langsamer als das bisher langsamste', () => {
  const r = suggestLateCar(pairs, -1, [{ id: 'a', s: 8 }, { id: 'b', s: 22 }, { id: 'c', s: 25 }]);
  assert.equal(r.carId, 'b'); assert.equal(r.inGap, true);
});

test('Neuer ist der Schwächste: Auto schneller als das bisher schnellste', () => {
  const r = suggestLateCar(pairs, 9, [{ id: 'a', s: 1 }, { id: 'b', s: 4 }, { id: 'c', s: 9 }]);
  assert.equal(r.carId, 'b'); assert.equal(r.inGap, true);
});
