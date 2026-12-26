// race-engine.js – Rennlogik des Livecenters (window.RaceEngine), ohne Oberfläche und ohne Hardware
//
// Die Engine bekommt Ereignisse von einer Datenquelle (Simulator jetzt, Control Unit später) und
// rechnet daraus Runden, Positionen, Abstände, Tank, Box, Strafen und Rekorde.
//
// Ereignisse der Datenquelle (alle Zeiten t in ms, eine gemeinsame Uhr der Quelle):
//   { type: 'lights', step: 1..5, t }      Startampel: so viele rote Lampen leuchten
//   { type: 'go', t }                      Ampel aus – Los
//   { type: 'lap', ctrl: 1..6, t }         Durchfahrt Start/Ziel
//   { type: 'pit', ctrl, inPit, t }        Fahrzeug fährt in die Box / verlässt sie
//   { type: 'falseStart', ctrl, t }        Fehlstart (von der CU erkannt)
//   { type: 'short', t }                   Kurzschluss → sofort Rote Flagge
//   { type: 'stop', t }                    Start-Taste/Buzzer an der CU während der Fahrt → Rote Flagge
//   { type: 'falseStart', t } ohne ctrl     Fehlstart, CU weiß nicht wer → Rote Flagge mit Strafendialog
//
// Ausgehende Meldungen (on(fn) → fn(type, data)), z. B. für Sprachausgabe und Laufschrift:
//   lap, fastestLap, personalRecord, carRecord, trackRecord, pitCall, fuelCritical, fuelEmpty, pitIn, pitOut, refueled,
//   penalty, penaltyServed, falseStart, lights, go, redFlag, resume, lastLap, finish, win, qualiDone, pole, end
(function () {
  // Ansagen, die bei „+1 Rd.“ (Rote Flagge) bis „Weiter geht's“ zurückgehalten werden
  const DEFERRED = ['win', 'finish', 'lastLap', 'fiveToGo', 'halfway', 'qualiDone', 'end'];
  const MODES = { practice: 'Freies Training', quali: 'Qualifying', race: 'Rennen' };
  const MD = () => window.MasterData;
  const PEN_REST_MS = 500;   // offene Strafe darunter zählt nicht (weder Anzeige noch DQ)

  class Session {
    /**
     * mode: 'practice' | 'quali' | 'race'
     * laps: Renn-Runden bzw. Quali-Runden je Fahrer (Training: egal)
     * entries: [{ ctrl, driverId, carId }]
     * track: Strecken-Dokument (refLapMs, minLapMs …), settings: Renneinstellungen
     * records: [{ driverId, carId, ms }] bisherige Rekorde dieser Strecke
     */
    constructor ({ mode = 'practice', laps = 0, entries = [], track = {}, settings = {}, records = [], fuel, finishCount = 0, dqOpenPenalties = false, fullDistance = false, lapFalseStart = true } = {}) {
      this.mode = MODES[mode] ? mode : 'practice';
      this.laps = Math.max(0, Math.round(laps || 0));
      this.track = track || {};
      this.settings = MD().raceSettings(settings);
      this.fuelOn = fuel ?? this.mode === 'race';
      this.records = records.filter(r => r.ms > 0);
      this.phase = 'ready';     // ready | lights | green | red | finished
      this.lights = 0;
      this.goT = null;
      this.redAt = null;
      this.restarts = 0;
      this.redTotalMs = 0;      // Summe aller Unterbrechungen (für die Rennzeit)
      this.finishCount = Math.max(0, Math.round(finishCount || 0));   // Rennende, wenn so viele im Ziel sind (0 = alle)
      this.dqOpenPenalties = !!dqOpenPenalties;
      this.lapFalseStart = lapFalseStart !== false;   // Fehlstart aus Durchfahrten während der Ampel (Simulator); die CU meldet Fehlstarts selbst
      this.fullDistance = !!fullDistance;   // alle fahren die volle Rundenzahl (Überrundete fahren nach dem Sieg weiter)                      // offene Strafen bei Rennende → disqualifiziert
      this.sessionBest = null;  // { ctrl, ms }
      this.leaderFinished = false;
      this.listeners = [];
      this.cars = new Map(entries.map((e, i) => [Number(e.ctrl), Session.newCar(e, i + 1)]));
      this.retired = [];        // Training: herausgenommene Fahrer (Runden und Bestzeiten bleiben für Rundenzähler und Rekorde)
    }

    static newCar (e, grid) {
      return {
        ctrl: Number(e.ctrl), driverId: e.driverId, carId: e.carId, grid,
        laps: 0, last: null, best: null, lastCross: null, crossings: [], lapTimes: [],
        // Runden je Fahrzeug in dieser Sitzung (Autotausch!): [{ carId, laps, best }] in Fahrreihenfolge.
        // Zählt jede gefahrene Runde, auch nach „Zurücksetzen“ im Training (für Rundenzähler/Werkstatt der Fahrzeuge).
        carLaps: [],
        pausedMs: 0, interrupted: false,
        fuel: 100, pitCalled: false, fuelCritCalled: false, fuelEmpty: false,
        inPit: false, pitLastT: null, pitStandMs: 0, pitStops: 0,
        penaltyMs: 0, penaltyLog: [], status: null, pairBests: {},       // status: null | 'dnf' | 'dq'
        finished: false, finishT: null, done: false, started: false,
        silentMs: 0, noSignal: false     // Rennen: Fahrzeit ohne Signal (Durchfahrt/Box) – Diode kaputt?
      };
    }

    /** Alle Fahrzeuge der Sitzung, auch im Training herausgenommene */
    allCars () { return [...this.cars.values(), ...this.retired]; }

    /** Training: Fahrer auf einem freien Regler dazunehmen, ohne neu zu starten. Die erste Durchfahrt startet seine Zeitnahme. */
    addCar ({ ctrl, driverId, carId }) {
      ctrl = Number(ctrl);
      // Training und Quali (Nachzügler, Tristan 23.12.)
      if (this.mode === 'race' || this.phase === 'finished' || this.cars.has(ctrl) || driverId == null || carId == null) return false;
      if ([...this.cars.values()].some(c => c.driverId === driverId)) return false;
      const back = this.retired.findIndex(c => c.driverId === driverId);     // war schon dabei: Runden und Bestzeiten weiterführen
      const c = back >= 0 ? this.retired.splice(back, 1)[0] : Session.newCar({ ctrl, driverId, carId }, this.cars.size + 1);
      Object.assign(c, { ctrl, carId, lastCross: null, last: null, inPit: false, pitLastT: null, interrupted: false, best: c.pairBests[carId] ?? null });
      this.cars.set(ctrl, c);
      this.emit('carAdded', { ctrl, driverId, carId });
      this.emit('change');
      return true;
    }

    /** Training: Fahrer herausnehmen; der Regler wird frei */
    removeCar (ctrl) {
      const c = this.cars.get(Number(ctrl));
      if (this.mode !== 'practice' || this.phase === 'finished' || !c || this.cars.size <= 1) return false;
      this.cars.delete(c.ctrl);
      this.retired.push(c);
      this.emit('carRemoved', { ctrl: c.ctrl, driverId: c.driverId });
      this.emit('change');
      return true;
    }

    on (fn) { this.listeners.push(fn); return () => { this.listeners = this.listeners.filter(f => f !== fn); }; }
    emit (type, data = {}) {
      // „+1 Rd.“ bei Roter Flagge: Ansagen (Sieg, Ziel, Rundenstand) erst nach „Weiter geht's“, siehe addManualLap/onGo
      if (this.deferCtrl != null && DEFERRED.includes(type)) { (this.deferred ??= []).push({ ctrl: this.deferCtrl, type, data }); return; }
      for (const fn of this.listeners) { try { fn(type, data); } catch (e) { console.error(e); } }
    }

    get needsLights () { return this.mode === 'race'; }

    /** Training/Quali: Strecke sofort frei. Rennen: auf Ampel warten (lights/go der Quelle). */
    start (t) {
      if (this.phase !== 'ready') return;
      if (this.needsLights) { this.phase = 'lights'; this.lights = 0; return; }
      this.goT = t ?? 0;
      this.phase = 'green';
      this.emit('go', { t: this.goT, restart: false });
    }

    /** Ereignis der Datenquelle verarbeiten */
    handle (ev) {
      switch (ev.type) {
        case 'lights': return this.onLights(ev);
        case 'go': return this.onGo(ev);
        case 'released': return this.onReleased(ev);
        case 'lap': return this.onLap(ev);
        case 'pit': return this.onPit(ev);
        case 'falseStart': return ev.ctrl == null ? this.redFlag(ev.t, 'falseStart') : this.onFalseStart(ev.ctrl, ev.t);
        case 'short': return this.redFlag(ev.t, 'short');
        case 'stop': return this.redFlag(ev.t, 'buzzer');
      }
    }

    onLights ({ step }) {
      if (this.phase !== 'lights') return;
      this.lights = step;
      this.emit('lights', { step });
    }

    onGo ({ t }) {
      if (this.phase !== 'lights') return;
      const restart = this.goT != null;
      this.lights = 0;
      // „Los“ kommt eine CU-Stufe vor der echten Freigabe: Boxenzeit erst ab 'released' (spätestens nach 4 s)
      // zählen lassen (Tristan 20.12.: Strafe/Tanken lief schon im Countdown los). Ohne Ampel (Training) sofort.
      this.pitHoldUntil = this.needsLights ? t + 4000 : null;
      // Rennzeit genauso: läuft erst ab der echten Freigabe ('released'), siehe startOffset (Tristan 23.12.)
      this.goAt = this.needsLights ? t : null; this.goRestart = restart;
      if (restart) {
        // Unterbrechung aus der laufenden Runde herausrechnen, die Runde zählt aber nicht für Bestzeiten
        const pause = t - this.redAt;
        this.redTotalMs += pause;
        (this.pauses ??= []).push([this.redAt, t]);   // für Abstände in Rennzeit (ohne Unterbrechungen)
        // Führung hat sich per „+1 Rd.“ geändert: jetzt ansagen
        const lead = this.leadCtrl != null && this.leadAtRed != null && this.leadCtrl !== this.leadAtRed ? this.cars.get(this.leadCtrl) : null;
        if (lead && [...this.cars.values()].some(c => c.manualUndo)) this.emit('leadChange', { ctrl: lead.ctrl, driverId: lead.driverId, previous: this.leadAtRed });
        this.leadAtRed = null;
        this.flushDeferred();
        for (const c of this.cars.values()) {
          c.manualUndo = null;   // „+1 Rd.“ ist ab jetzt fest
          if (c.lastCross != null) { c.pausedMs += pause; c.interrupted = true; }
          if (c.inPit) c.pitLastT = t;
        }
        this.redAt = null;
      } else {
        this.goT = t;
        // Rennstart: Box-Status von vorher (Aufstellen, Quali) zählt nicht
        for (const c of this.cars.values()) { c.inPit = false; c.pitLastT = null; c.pitStandMs = 0; c.pitStops = 0; c.pitLog = []; c.pitThisLap = false; }
      }
      this.phase = 'green';
      this.emit('go', { t, restart });
    }

    onFalseStart (ctrl, t) {
      const c = this.cars.get(Number(ctrl));
      if (!c || this.mode !== 'race' || c.falseStart) return;
      c.falseStart = true;
      this.addPenalty(ctrl, this.settings.falseStartPenaltySec, 'Fehlstart');
      this.emit('falseStart', { ctrl: c.ctrl, driverId: c.driverId, t });
    }

    /**
     * Zeitstrafe vergeben. Strafen werden summiert und in der Box abgesessen – auch scheibchenweise:
     * wer die Box früher verlässt, behält den Rest. Erst ohne offene Strafe wird getankt.
     */
    addPenalty (ctrl, sec, reason = 'Strafe') {
      const c = this.cars.get(Number(ctrl));
      if (!c || !(sec > 0)) return;
      c.penaltyMs += sec * 1000;
      c.penaltyLog.push({ sec, reason, lap: c.laps + 1 });   // lap: laufende Runde (Tab „Runden“, Tristan 26.12.)
      this.emit('penalty', { ctrl: c.ctrl, driverId: c.driverId, sec, reason, openSec: c.penaltyMs / 1000 });
    }

    /** Offene Strafe zurücknehmen */
    clearPenalty (ctrl) {
      const c = this.cars.get(Number(ctrl));
      if (!c || !c.penaltyMs) return;
      c.penaltyLog.push({ sec: -c.penaltyMs / 1000, reason: 'zurückgenommen', lap: c.laps + 1 });
      c.penaltyMs = 0;
      this.emit('change');
    }

    /**
     * Gutschrift: zieht von der offenen Strafe ab (Standard 5 s), nie unter 0.
     * Ohne offene Strafe gibt es keine Gutschrift.
     */
    creditPenalty (ctrl, sec = 5) {
      const c = this.cars.get(Number(ctrl));
      if (!c || !c.penaltyMs || !(sec > 0)) return 0;
      const ms = Math.min(c.penaltyMs, sec * 1000);
      c.penaltyMs -= ms;
      this.settlePenalty(c);
      c.penaltyLog.push({ sec: -ms / 1000, reason: 'Gutschrift', lap: c.laps + 1 });
      this.emit('penaltyCredit', { ctrl: c.ctrl, driverId: c.driverId, sec: ms / 1000, openSec: c.penaltyMs / 1000 });
      this.emit('change');
      return ms / 1000;
    }

    openPenaltySec (c) { return c.penaltyMs / 1000; }
    /** Strafen sind ganze Sekunden: ein Rest unter 0,5 s (Rundung, Box-Korrektur) gilt als abgesessen (Tristan 22.12.) */
    settlePenalty (c) { if (c.penaltyMs < PEN_REST_MS) c.penaltyMs = 0; }

    /** Fahrer aus der Wertung nehmen: 'dnf' (ausgefallen) oder 'dq' (disqualifiziert); null hebt es auf */
    setStatus (ctrl, status) {
      const c = this.cars.get(Number(ctrl));
      if (!c) return;
      c.status = ['dnf', 'dq'].includes(status) ? status : null;
      this.emit('status', { ctrl: c.ctrl, driverId: c.driverId, status: c.status });
      if (this.mode === 'race' && this.phase === 'green') this.checkRaceEnd(this.lastT ?? 0);
      // Rote Flagge: Sind alle übrigen schon im Ziel (z. B. der Letzte wird DNF/DQ), ist das Rennen sofort vorbei
      else if (this.mode === 'race' && this.phase === 'red') {
        this.checkRaceEnd(this.redAt ?? this.lastT ?? 0);
        if (this.phase === 'finished') this.flushDeferred();
      }
      this.emit('change');
    }

    onLap ({ ctrl, t }) {
      const c = this.cars.get(Number(ctrl));
      if (!c || c.status || c.finished) return;   // im Ziel: weitere Durchfahrten zählen nicht
      this.lastT = t;
      if (this.phase === 'lights') {
        // Über die Linie, bevor die Ampel aus ist → Fehlstart (nur beim ersten Start des Rennens)
        if (this.goT == null && this.lapFalseStart) this.onFalseStart(c.ctrl, t);
        return;
      }
      if (this.phase !== 'green') return;            // Rote Flagge / beendet: keine Wertung
      this.signal(c);
      if (c.done) return;                            // Quali-Runden fertig
      if (c.lastCross == null) {                     // erste Durchfahrt: Zeitnahme beginnt
        c.lastCross = t; c.started = true; c.crossings[0] = t;
        if (this.mode === 'race' && this.leaderFinished) this.finishCar(c, t);
        this.emit('change');
        return;
      }
      const raw = t - c.lastCross - c.pausedMs;
      const minLap = MD().trackSetup(this.track).minLapMs || 0;
      if (!c.interrupted && raw < minLap) { c.rejectedMs = raw; return; }   // zu kurz (Doppelmeldung / Fehlimpuls)
      this.countLap(c, t, raw, c.interrupted);
    }

    /** Runde zählen (Durchfahrt oder „+1 Rd.“ bei Roter Flagge): Zähler, Tank, Bestzeit, Rennfortschritt */
    countLap (c, t, raw, interrupted, { manual = false } = {}) {
      c.lastCross = t; c.pausedMs = 0; c.interrupted = false;
      c.laps += 1;
      this.segment(c).laps += 1;
      c.crossings[c.laps] = t;
      c.last = raw;
      c.lapTimes.push({ ms: raw, interrupted, pit: c.pitThisLap || false, ...(manual ? { manual: true } : {}) });
      c.pitThisLap = c.inPit;

      if (this.fuelOn && !c.inPit) this.burnFuel(c, interrupted ? null : raw);

      const info = { ctrl: c.ctrl, driverId: c.driverId, carId: c.carId, lap: c.laps, ms: raw, interrupted, manual };
      this.emit('lap', info);
      if (!interrupted) this.checkBest(c, raw);

      if (this.mode === 'race') this.raceProgress(c, t);
      else if (this.mode === 'quali' && this.laps && c.laps >= this.laps) {
        c.done = true;
        this.emit('qualiDone', { ctrl: c.ctrl, driverId: c.driverId });
        if ([...this.cars.values()].every(x => x.done)) this.finish(t);
      }
      this.emit('change');
    }

    burnFuel (c, lapMs) {
      const before = c.fuel;
      c.fuel = Math.max(0, c.fuel - MD().fuelPerLap(lapMs ?? MD().trackSetup(this.track).refLapMs, this.track, this.settings));
      const crit = this.settings.fuelCritPct;
      // Zweite, dringende Warnung („du solltest jetzt tanken!“); fällt der Tank in einer Runde unter beide Schwellen, kommt nur sie
      if (!c.fuelCritCalled && crit > 0 && c.fuel <= crit && before > crit) {
        c.fuelCritCalled = true; c.pitCalled = true;
        this.emit('fuelCritical', { ctrl: c.ctrl, driverId: c.driverId, fuel: c.fuel });
      } else if (!c.pitCalled && c.fuel <= this.settings.pitCallFuelPct && before > this.settings.pitCallFuelPct) {
        c.pitCalled = true;
        this.emit('pitCall', { ctrl: c.ctrl, driverId: c.driverId, fuel: c.fuel });
      }
      // Tank leer: das Fahrzeug wird über die CU gedrosselt (emptyTankSpeed), bis wieder getankt ist
      if (c.fuel === 0 && !c.fuelEmpty) { c.fuelEmpty = true; this.emit('fuelEmpty', { ctrl: c.ctrl, driverId: c.driverId, level: this.settings.emptyTankSpeed }); }
    }

    checkBest (c, ms) {
      const personalBefore = c.best;
      if (c.best == null || ms < c.best) c.best = ms;
      if (c.pairBests[c.carId] == null || ms < c.pairBests[c.carId]) c.pairBests[c.carId] = ms;
      const seg = this.segment(c);
      if (seg.best == null || ms < seg.best) seg.best = ms;
      const rec = this.recordInfo(c);
      let kind = null;
      if (rec.track == null || ms < rec.track.ms) kind = 'trackRecord';
      else if (rec.personal == null || ms < rec.personal) kind = 'personalRecord';
      if (rec.car == null || ms < rec.car) this.emit('carRecord', { ctrl: c.ctrl, driverId: c.driverId, carId: c.carId, ms, previous: rec.car ?? null, trackRecord: kind === 'trackRecord', personalRecord: kind === 'personalRecord' });
      const fastest = this.sessionBest == null || ms < this.sessionBest.ms;
      const prevBest = this.sessionBest?.ms ?? null;
      if (fastest) this.sessionBest = { ctrl: c.ctrl, driverId: c.driverId, carId: c.carId, ms };
      // Jede neue Paarungs-Bestzeit zählt ab sofort mit (auch für Fahrzeug-Rekorde nach einem Autowechsel)
      if (rec.pair == null || ms < rec.pair) this.records.push({ driverId: c.driverId, carId: c.carId, ms, session: true });
      if (kind) {
        this.emit(kind, { ctrl: c.ctrl, driverId: c.driverId, carId: c.carId, ms, previous: kind === 'trackRecord' ? rec.track?.ms ?? null : rec.personal });
      } else if (fastest) {
        this.emit('fastestLap', { ctrl: c.ctrl, driverId: c.driverId, ms, previous: prevBest });
      }
      return { personalBefore, kind, fastest };
    }

    /**
     * Rekorde dieser Strecke (ms). Gespeichert wird je Paarung Fahrer+Fahrzeug; daraus ergeben sich
     * persönlicher Rekord (Fahrer, egal mit welchem Fahrzeug), Fahrzeug-Rekord (egal welcher Fahrer) und Streckenrekord.
     */
    recordInfo (c) {
      const min = list => list.reduce((m, r) => (m == null || r.ms < m.ms ? r : m), null);
      const track = min(this.records);
      const car = min(this.records.filter(r => r.carId === c.carId));
      const personal = min(this.records.filter(r => r.driverId === c.driverId));
      const pair = min(this.records.filter(r => r.carId === c.carId && r.driverId === c.driverId));
      return { track, car: car?.ms ?? null, personal: personal?.ms ?? null, pair: pair?.ms ?? null };
    }

    /** Aktuelles Runden-Segment des Reglers (neues, sobald ein anderes Fahrzeug fährt) */
    segment (c) {
      const list = (c.carLaps ??= []);
      let seg = list[list.length - 1];
      if (!seg || seg.carId !== c.carId) { seg = { carId: c.carId, laps: 0, best: null }; list.push(seg); }
      return seg;
    }

    /** Runden je Fahrzeug eines Reglers, zusammengefasst: [{ carId, laps, best }] (nur Fahrzeuge mit Runden) */
    static carLapsOf (c) {
      const out = [];
      for (const s of c?.carLaps || []) {
        if (!(s.laps > 0)) continue;
        const o = out.find(x => x.carId === s.carId);
        if (o) { o.laps += s.laps; if (s.best != null && (o.best == null || s.best < o.best)) o.best = s.best; }
        else out.push({ carId: s.carId, laps: s.laps, best: s.best ?? null });
      }
      return out;
    }

    /** Gefahrene Runden je Fahrzeug über alle Regler der Sitzung (auch herausgenommene): { carId: laps } */
    carLapTotals () {
      const out = {};
      for (const c of this.allCars()) for (const s of Session.carLapsOf(c)) out[s.carId] = (out[s.carId] || 0) + s.laps;
      return out;
    }

    /**
     * Fahrzeug eines Reglers wechseln (Training/Quali jederzeit, Rennen bei Roter Flagge).
     * Die laufende Runde zählt nicht für Bestzeiten; im Training/Quali beginnt die Bestzeit neu.
     */
    changeCar (ctrl, carId) {
      const c = this.cars.get(Number(ctrl));
      if (!c || carId == null || c.carId === carId) return false;
      if (this.mode === 'race' && this.phase !== 'red') return false;
      c.carId = carId;
      if (c.lastCross != null) c.interrupted = true;
      if (this.mode !== 'race') { c.best = c.pairBests[carId] ?? null; c.last = null; }
      this.emit('carChanged', { ctrl: c.ctrl, driverId: c.driverId, carId });
      this.emit('change');
      return true;
    }

    /**
     * Tanken im laufenden Training/Quali an- oder abschalten (Tristan 23.12.). Im Rennen ist Tanken immer an.
     * Beim Umschalten starten alle mit vollem Tank; eine Drosselung wegen leerem Tank wird aufgehoben.
     */
    setFuel (on) {
      on = !!on;
      if (this.mode === 'race' || this.phase === 'finished' || on === this.fuelOn) return false;
      for (const c of this.cars.values()) {
        if (c.fuelEmpty) this.emit('fuelRestored', { ctrl: c.ctrl, driverId: c.driverId });
        Object.assign(c, { fuel: 100, pitCalled: false, fuelCritCalled: false, fuelEmpty: false });
      }
      this.fuelOn = on;
      this.emit('change');
      return true;
    }

    /**
     * Training: alle Zeiten und Runden auf 0, die Uhr beginnt neu. Die nächste Durchfahrt startet die Zeitnahme.
     * Bestzeiten je Paarung (pairBests) bleiben erhalten, damit neue Rekorde nicht verloren gehen.
     */
    reset (t) {
      if (this.mode !== 'practice' || this.phase === 'finished') return false;
      for (const c of this.cars.values()) {
        Object.assign(c, { laps: 0, last: null, best: null, lastCross: null, crossings: [], lapTimes: [], pausedMs: 0, interrupted: false, started: false, pitStops: 0, pitStandMs: 0 });
        if (this.fuelOn) {                            // Tanken im Training: Zurücksetzen füllt alle Tanks wieder auf
          if (c.fuelEmpty) this.emit('fuelRestored', { ctrl: c.ctrl, driverId: c.driverId });
          Object.assign(c, { fuel: 100, pitCalled: false, fuelCritCalled: false, fuelEmpty: false });
        }
      }
      this.goT = t ?? this.goT;
      this.redTotalMs = 0;
      if (this.phase === 'red') this.redAt = t;
      this.sessionBest = null;
      this.emit('reset', { t });
      this.emit('change');
      return true;
    }

    /**
     * Auswertung nach dem Event: Position nach jeder Runde (Reihenfolge der Durchfahrten),
     * Führungsrunden, Durchschnittsrunde (nur saubere Runden: ohne Box, Rote Flagge, Autotausch, „+1 Rd.“ und Runde nach Signal-Warnung) und alle Runden je Fahrer.
     * Der Ø ist reine Anzeige und hat keinen Einfluss auf die Wertung/Reihenfolge.
     */
    stats () {
      const cars = [...this.cars.values()];
      const maxLaps = Math.max(0, ...cars.map(c => c.laps));
      const positions = {}, leadLaps = {}, avgMs = {}, laps = {};
      for (const c of cars) {
        positions[c.ctrl] = []; leadLaps[c.ctrl] = 0;
        // Ø nur aus sauberen Runden (Tristan 24.12.; vorher ohne Boxenrunden, 10.12.)
        const clean = c.lapTimes.filter(l => !l.pit && !l.interrupted);
        avgMs[c.ctrl] = clean.length ? clean.reduce((a, l) => a + l.ms, 0) / clean.length : null;
        laps[c.ctrl] = c.lapTimes.map(l => ({ ...l }));
      }
      for (let n = 1; n <= maxLaps; n++) {
        const order = cars.filter(c => c.crossings[n] != null).sort((a, b) => a.crossings[n] - b.crossings[n]);
        order.forEach((c, i) => { positions[c.ctrl][n - 1] = i + 1; });
        if (order[0]) leadLaps[order[0].ctrl] += 1;
      }
      return { maxLaps, positions, leadLaps, avgMs, laps };
    }

    get trackRecord () { return this.records.reduce((m, r) => (m == null || r.ms < m.ms ? r : m), null); }

    raceProgress (c, t) {
      if (c.finished) return;
      if (this.leaderFinished && (!this.fullDistance || c.laps >= this.laps)) { this.finishCar(c, t); return; }
      if (this.leaderFinished) return;
      if (this.laps && c.laps >= this.laps) {
        this.leaderFinished = true;
        this.finishCar(c, t);
        this.emit('win', { ctrl: c.ctrl, driverId: c.driverId });
        return;
      }
      // Führungswechsel (ab Runde 2, vorher sortiert sich das Feld erst)
      const lead = this.standings().find(s => !s.status);
      if (lead && lead.ctrl !== this.leadCtrl) {
        // „+1 Rd.“ bei Roter Flagge: Ansage erst nach „Weiter geht's“ (kann noch zurückgenommen werden)
        if (this.leadCtrl != null && lead.ctrl === c.ctrl && c.laps >= 2 && this.phase !== 'red') this.emit('leadChange', { ctrl: c.ctrl, driverId: c.driverId, previous: this.leadCtrl });
        this.leadCtrl = lead.ctrl;
      }
      // Rundenstand-Ansagen, wenn der Führende die Runde beginnt (jede nur einmal)
      if (this.laps && this.leaderLaps() === c.laps) {
        this.calls = this.calls || {};
        const half = Math.floor(this.laps / 2), call = key => { if (!this.calls[key]) { this.calls[key] = true; this.emit(key, { ctrl: c.ctrl, driverId: c.driverId, lap: c.laps }); } };
        if (c.laps === this.laps - 1) call('lastLap');
        else if (c.laps === this.laps - 5 && this.laps >= 8 && this.laps - 5 !== half) call('fiveToGo');
        else if (c.laps === half && this.laps >= 6) call('halfway');
      }
    }

    /**
     * Rundenrückstand im Moment der Zieldurchfahrt des Siegers (Tristan 10.12., auch bei „volle Distanz“):
     * gezählt werden die Durchfahrten bis dahin; die laufende Runde zählt wie bei der Zielflagge mit,
     * wer also weniger als eine Runde zurück liegt, hat 0. Ohne volle Distanz = Rundendifferenz im Ziel.
     */
    lapsDownAtFinish (ctrl) {
      const c = this.cars.get(Number(ctrl));
      const win = this.standings()[0];
      const w = win && this.cars.get(win.ctrl);
      if (!c || !w || c === w || c.status || w.finishT == null) return 0;
      let k = 0;
      for (let n = 1; n <= c.laps; n++) if (c.crossings[n] != null && c.crossings[n] <= w.finishT) k = n;
      if (c.finishT != null && c.finishT <= w.finishT) return Math.max(0, w.laps - c.laps);   // vor dem Sieger im Ziel (Sonderfall)
      return Math.max(0, w.laps - k - 1);
    }
    leaderLaps () { return Math.max(0, ...[...this.cars.values()].map(x => x.laps)); }

    finishCar (c, t) {
      c.finished = true; c.finishT = t;
      this.emit('finish', { ctrl: c.ctrl, driverId: c.driverId, position: this.standings().findIndex(s => s.ctrl === c.ctrl) + 1 });
      this.checkRaceEnd(t);
    }

    /** Rennende: alle (noch gewerteten) Fahrer im Ziel bzw. die eingestellte Anzahl */
    checkRaceEnd (t) {
      if (!this.leaderFinished) return;
      const active = [...this.cars.values()].filter(x => !x.status);
      const done = active.filter(x => x.finished).length;
      if (done === active.length || (this.finishCount && done >= this.finishCount)) this.finish(t);
    }

    onPit ({ ctrl, inPit, t }) {
      const c = this.cars.get(Number(ctrl));
      if (!c || c.inPit === !!inPit) return;
      this.signal(c);
      c.inPit = !!inPit;
      if (c.inPit) {
        c.pitStops += 1;
        c.pitLastT = t; c.pitStandMs = 0; c.pitThisLap = true;
        c.pitLog = [];                                // für die Korrektur beim Rausfahren
        this.emit('pitIn', { ctrl: c.ctrl, driverId: c.driverId, penaltySec: c.penaltyMs / 1000 });
      } else {
        c.inPit = true; this.updatePit(c, t); c.inPit = false;
        c.pitLastT = null;
        this.pitDriveCorrection(c);
        this.emit('pitOut', { ctrl: c.ctrl, driverId: c.driverId, fuel: c.fuel, penaltySec: c.penaltyMs / 1000 });
      }
      this.emit('change');
    }

    /**
     * Beim Rausfahren: Die CU meldet „raus“ erst am nächsten Sensor nach der Box, die Fahrzeit dorthin
     * (pitDriveMs) wurde live mitgezählt. Was in dieser Zeit gutgeschrieben wurde (Strafe bzw. Tanken), wird jetzt wieder abgezogen.
     */
    pitDriveCorrection (c) {
      // Nur was in den letzten pitDriveMs gutgeschrieben wurde, geht zurück (wer schon voll war, verliert nichts)
      let window = this.settings.pitDriveMs, pen = 0, fuel = 0;
      const log = c.pitLog || [];
      for (let k = log.length - 1; k >= 0 && window > 0; k--) {
        const e = log[k], part = e.dt > 0 ? Math.min(1, window / e.dt) : 1;
        pen += e.pen * part; fuel += e.fuel * part; window -= e.dt;
      }
      c.pitLog = [];
      if (fuel > 0) c.fuel = Math.max(0, c.fuel - fuel);
      if (pen > 0) { c.penaltyMs += pen; this.settlePenalty(c); }      // ungerundet: genau das zurück, was abgesessen wurde
      if (fuel > 0 || pen > 0) this.emit('pitCorrection', { ctrl: c.ctrl, driverId: c.driverId, fuelPct: fuel, penaltySec: Math.round(pen) / 1000 });
    }

    /** Box: erst Strafe absitzen (auch teilweise), dann tanken (refuelPctPerSec). Läuft über tick(). Fahrzeit siehe pitDriveCorrection. */
    onReleased ({ t }) {
      this.startOffset(t);
      if (this.pitHoldUntil == null) return;
      this.pitHoldUntil = null;
      for (const c of this.cars.values()) if (c.inPit) c.pitLastT = t;
    }

    /**
     * „Los“ (CU-Stufe 6) kommt eine Stufe vor der echten Freigabe (Stufe 7). Rennzeit-Start bzw. Ende der Rot-Pause
     * auf die Freigabe verschieben. Bleibt sie aus (max. 4 s), gilt weiter „Los“.
     */
    startOffset (t) {
      if (this.goAt == null) return;
      const d = t - this.goAt;
      this.goAt = null;
      if (!(d > 0) || d > 4000) return;
      if (!this.goRestart) { this.goT += d; return; }
      const last = this.pauses?.[this.pauses.length - 1];
      if (last) last[1] += d;
      this.redTotalMs += d;
      for (const c of this.cars.values()) if (c.interrupted && c.lastCross != null && c.lastCross < t - d) c.pausedMs += d;
    }

    updatePit (c, t) {
      if (!c.inPit || c.pitLastT == null) return;
      if (this.phase !== 'green' || (this.pitHoldUntil != null && t < this.pitHoldUntil)) { c.pitLastT = t; return; }
      if (this.pitHoldUntil != null) c.pitLastT = Math.max(c.pitLastT, this.pitHoldUntil);        // Rote Flagge, Startampel danach, Ende: Boxenzeit steht
      let dt = Math.max(0, t - c.pitLastT);
      c.pitLastT = t;
      c.pitStandMs += dt;
      const entry = { dt, pen: 0, fuel: 0 };
      (c.pitLog ??= []).push(entry);
      if (c.pitLog.length > 600) c.pitLog.splice(0, c.pitLog.length - 600);
      if (c.penaltyMs > 0) {
        const serve = Math.min(dt, c.penaltyMs);
        c.penaltyMs -= serve; dt -= serve; entry.pen = serve;
        if (c.penaltyMs <= 0) { c.penaltyMs = 0; this.emit('penaltyServed', { ctrl: c.ctrl, driverId: c.driverId }); }
      }
      if (c.penaltyMs > 0 || !this.fuelOn || dt <= 0) return;
      const before = c.fuel;
      c.fuel = Math.min(100, c.fuel + dt / 1000 * this.settings.refuelPctPerSec);
      entry.fuel = c.fuel - before;
      if (c.fuel > this.settings.pitCallFuelPct) c.pitCalled = false;
      if (c.fuel > this.settings.fuelCritPct) c.fuelCritCalled = false;
      if (c.fuelEmpty && c.fuel > 0) { c.fuelEmpty = false; this.emit('fuelRestored', { ctrl: c.ctrl, driverId: c.driverId }); }
      if (c.fuel >= 100 && before < 100) this.emit('refueled', { ctrl: c.ctrl, driverId: c.driverId });
    }

    /**
     * Ein Fahrzeug hat sich gemeldet (Durchfahrt oder Box): Warnung „kein Signal“ aufheben.
     * Die Runde seitdem enthält vermutlich nicht gezählte Runden → zählt nicht für Bestzeiten und Rekorde.
     */
    signal (c) {
      c.silentMs = 0;
      if (!c.noSignal) return;
      c.noSignal = false;
      if (c.lastCross != null) c.interrupted = true;
      this.emit('signalBack', { ctrl: c.ctrl, driverId: c.driverId });
    }

    /** Regelmäßig aufrufen (z. B. alle 100 ms) mit der Uhr der Quelle */
    tick (t) {
      this.lastT = t;
      if (this.goAt != null && t - this.goAt > 4000) this.goAt = null;   // keine Freigabe gemeldet: Rennzeit ab „Los“ wie bisher
      for (const c of this.cars.values()) if (c.inPit) this.updatePit(c, t);
      this.watchSignals(t);
    }

    /**
     * Rennen: Kommt von einem Fahrzeug etwa 20 s (noSignalSec) lang keine Durchfahrt, ist vielleicht die Diode
     * ausgefallen → Ereignis 'noSignal'. Gezählt wird nur Fahrzeit bei grüner Strecke: nicht in der Box
     * (Strafe, Tanken), nicht bei Roter Flagge, nicht nach Zieleinlauf, Ausfall oder DQ.
     */
    watchSignals (t) {
      const prev = this.watchT;
      this.watchT = this.phase === 'green' ? t : null;
      const limit = this.settings.noSignalSec * 1000;
      if (this.mode !== 'race' || prev == null || this.watchT == null || !limit) return;
      const dt = Math.max(0, t - prev);
      for (const c of this.cars.values()) {
        if (c.inPit || c.finished || c.status) continue;
        c.silentMs = (c.silentMs || 0) + dt;
        if (!c.noSignal && c.silentMs >= limit) {
          c.noSignal = true;
          this.emit('noSignal', { ctrl: c.ctrl, driverId: c.driverId, carId: c.carId, sec: Math.round(c.silentMs / 1000) });
        }
      }
    }

    /** Rennzeit (ohne Unterbrechungen) und Gesamtzeit seit dem Start, in ms */
    clocks (t) {
      if (this.goT == null) return { race: 0, total: 0 };
      const end = this.phase === 'finished' ? (this.endT ?? t) : t;
      const openRed = this.redAt != null ? end - this.redAt : 0;
      // zwischen „Los“ und Freigabe steht die Rennzeit (beim ersten Start auch die Gesamtzeit), höchstens 4 s
      const hold = this.goAt != null && end - this.goAt <= 4000 ? Math.max(0, end - this.goAt) : 0;
      return { race: Math.max(0, end - this.goT - this.redTotalMs - openRed - hold), total: Math.max(0, end - this.goT - (this.goRestart ? 0 : hold)) };
    }

    redFlag (t, reason = 'manual') {
      if (!['green', 'lights'].includes(this.phase)) return;
      if (this.phase === 'lights' && this.goT == null && reason !== 'falseStart') { this.phase = 'ready'; this.lights = 0; this.emit('redFlag', { reason, beforeStart: true }); return; }
      if (this.phase === 'green') { this.startOffset(t); this.redAt = t; this.leadAtRed = this.leadCtrl; }
      for (const c of this.cars.values()) if (c.inPit) this.updatePit(c, t);
      this.phase = 'red';
      this.lights = 0;
      this.emit('redFlag', { reason });
      this.emit('change');
    }

    /** Laufende Rundenzeit eines Reglers im Moment der Roten Flagge (null: noch keine Zeitnahme) */
    redLapMs (ctrl) {
      const c = this.cars.get(Number(ctrl));
      if (!c || this.phase !== 'red' || this.redAt == null || c.lastCross == null) return null;
      return Math.max(0, this.redAt - c.lastCross - (c.pausedMs || 0));
    }

    /** Ist „+1 Rd.“ für diesen Fahrer überhaupt möglich? Laufende Runde muss länger als die minimale Rundenzeit der Strecke sein. */
    canAddManualLap (ctrl) {
      const c = this.cars.get(Number(ctrl));
      if (!c || this.phase !== 'red' || this.redAt == null || c.lastCross == null || c.manualUndo || c.status || c.finished || c.done) return false;
      const raw = this.redLapMs(ctrl);
      return raw != null && raw > (MD().trackSetup(this.track).minLapMs || 0);
    }

    /**
     * Rote Flagge genau an Start/Ziel, die CU hat die Durchfahrt nicht mehr gezählt: Runde von Hand dazuzählen.
     * Die Überquerung gilt als echt: Zeitpunkt = Rote Flagge − Startversatz (settings.manualLapStartMs, Standard 250 ms),
     * das Auto steht also schon so weit hinter der Linie und die neue Runde läuft ab diesem Wert. Abstände werden an
     * dieser Linie ganz normal gemessen (in Rennzeit). Die Runde gilt als unterbrochen (keine Bestzeit/Rekorde),
     * der Tank wird normal abgezogen.
     * Rückgängig mit undoManualLap, solange die Rote Flagge noch steht.
     */
    addManualLap (ctrl) {
      const c = this.cars.get(Number(ctrl));
      if (!this.canAddManualLap(ctrl)) return false;
      const raw = this.redLapMs(ctrl);
      const keep = ['leaderFinished', 'leadCtrl', 'phase', 'endT'];
      c.manualUndo = { car: structuredClone({ ...c, manualUndo: null }), session: Object.fromEntries(keep.map(k => [k, this[k]])) };
      const off = Math.min(raw, Math.round(this.settings.manualLapStartMs ?? 250));
      const t0 = this.redAt - off;                    // Linie überquert; im Moment der Roten Flagge schon „off“ dahinter
      this.deferCtrl = c.ctrl;
      try { this.countLap(c, t0, raw - off, true, { manual: true }); } finally { this.deferCtrl = null; }
      c.interrupted = true;                           // beim Weiterfahren kommt die Pause in pausedMs dazu
      c.silentMs = 0;                                 // gilt als Durchfahrt: „Keine Runde mehr gezählt“ zählt neu (Tristan 10.12.)
      if (this.phase === 'finished') this.flushDeferred();   // Rennen ist damit komplett vorbei: nichts mehr zurückzunehmen
      this.emit('change');
      return true;
    }

    undoManualLap (ctrl) {
      const c = this.cars.get(Number(ctrl));
      if (!c?.manualUndo || this.phase === 'green') return false;
      const { car, session } = c.manualUndo;
      for (const k of Object.keys(c)) delete c[k];
      Object.assign(c, car, { manualUndo: null });
      Object.assign(this, session);
      this.deferred = (this.deferred || []).filter(e => e.ctrl !== c.ctrl);   // Ansagen dieser Runde verwerfen
      this.emit('change');
      return true;
    }

    /** Zurückgehaltene Ansagen aus „+1 Rd.“ jetzt ausgeben */
    flushDeferred () {
      const list = this.deferred || [];
      this.deferred = [];
      for (const e of list) this.emit(e.type, e.data);
    }

    /** Nach Roter Flagge: „Weiter geht's!“, danach volle Startampel (Quelle schickt lights/go); Training sofort */
    resume (t) {
      if (this.phase === 'red') {
        this.phase = 'lights'; this.restarts++;
        this.emit('resume', { lights: this.needsLights });
        if (!this.needsLights) this.onGo({ t });      // Training: ohne Ampel sofort weiter
        return true;
      }
      if (this.phase === 'ready') { this.start(); return true; }
      return false;
    }

    finish (t) {
      if (this.phase === 'finished') return;
      for (const c of this.cars.values()) if (c.inPit) this.updatePit(c, t);
      this.phase = 'finished';
      this.endT = t;
      if (this.mode === 'race' && this.dqOpenPenalties) {
        for (const c of this.cars.values()) if (!c.status && c.penaltyMs >= PEN_REST_MS) { c.status = 'dq'; c.dqReason = 'offene Strafe'; }
      }
      if (this.mode === 'quali') {
        const pole = this.standings()[0];
        if (pole?.best != null) this.emit('pole', { ctrl: pole.ctrl, driverId: pole.driverId, ms: pole.best });
      }
      this.emit('end', { standings: this.standings() });
      this.emit('change');
    }

    /** Gesamtzeit im Ziel inkl. nicht abgesessener Strafen */
    totalMs (c) {
      if (c.finishT == null || this.goT == null) return null;
      // nur Unterbrechungen bis zur eigenen Zieldurchfahrt abziehen: Rote Flaggen, nachdem jemand schon
      // im Ziel war, betreffen nur die noch Fahrenden (sonst wirken die Abstände viel zu groß, Tristan 10.12.)
      return this.raceTime(c.finishT) - this.raceTime(this.goT) + c.penaltyMs;
    }

    /**
     * Aktuelle Reihenfolge mit Anzeige-Werten.
     * Rennen: Runden ↓, dann wer die Runde zuerst beendet hat; im Ziel zählt die Gesamtzeit inkl. offener Strafen.
     * Training/Quali: beste Runde ↑ (ohne Zeit hinten).
     */
    standings () {
      const list = [...this.cars.values()];
      const rank = c => (c.status === 'dq' ? 2 : c.status === 'dnf' ? 1 : 0);
      if (this.mode === 'race') {
        list.sort((a, b) => {
          if (rank(a) !== rank(b)) return rank(a) - rank(b);
          if (b.laps !== a.laps) return b.laps - a.laps;
          if (a.finished && b.finished) return this.totalMs(a) - this.totalMs(b);
          const ta = a.crossings[a.laps], tb = b.crossings[b.laps];
          if (ta == null || tb == null) return (ta == null) - (tb == null) || a.grid - b.grid;
          return ta - tb;
        });
      } else {
        list.sort((a, b) => (a.best ?? Infinity) - (b.best ?? Infinity) || b.laps - a.laps || a.grid - b.grid);
      }
      const lead = list[0];
      return list.map((c, i) => {
        let gap = null, gapLaps = 0;
        if (i > 0 && lead) {
          if (this.mode === 'race') ({ gap, gapLaps } = this.raceGap(c, lead));
          else if (c.best != null && lead.best != null) gap = c.best - lead.best;
        }
        const rec = this.recordInfo(c);
        return {
          pos: i + 1, ctrl: c.ctrl, driverId: c.driverId, carId: c.carId,
          laps: c.laps, last: c.last, best: c.best, gap, gapLaps,
          fuel: this.fuelOn ? c.fuel : null, fuelEmpty: c.fuelEmpty, inPit: c.inPit, pitStops: c.pitStops, pitStandMs: c.inPit ? c.pitStandMs : 0,
          penaltySec: c.penaltyMs / 1000, penaltyTotalSec: Math.max(0, c.penaltyLog.reduce((a, p) => a + p.sec, 0)), servingPenalty: c.inPit && c.penaltyMs > 0, status: c.status, dqReason: c.dqReason || null,
          finished: c.finished, done: c.done, started: c.started, noSignal: !!c.noSignal && !c.finished && !c.status,
          lastInterrupted: c.lapTimes.at(-1)?.interrupted || false,
          sessionBest: this.sessionBest?.ctrl === c.ctrl && c.best === this.sessionBest.ms,
          personalRecord: rec.personal, carRecord: rec.car, total: this.totalMs(c)
        };
      });
    }

    /**
     * Abstand zum Führenden wie bei der Zeitnahme üblich: an der letzten gemeinsamen Linie gemessen.
     * Rundenrückstand erst, wenn der Führende das Fahrzeug wirklich überrundet hat.
     */
    /** Rennzeit eines Zeitpunkts: ohne die Unterbrechungen durch Rote Flaggen (auch die laufende) */
    raceTime (t) {
      let off = 0;
      for (const [from, to] of this.pauses || []) if (from < t) off += Math.min(t, to) - from;
      if (this.phase === 'red' && this.redAt != null && t > this.redAt) off += t - this.redAt;
      return t - off;
    }

    raceGap (c, lead) {
      if (c.status) return { gap: null, gapLaps: 0 };
      if (c.finished && lead.finished && c.laps === lead.laps) return { gap: this.totalMs(c) - this.totalMs(lead), gapLaps: 0 };
      const mine = c.crossings[c.laps];
      if (mine == null) return { gap: null, gapLaps: lead.laps - c.laps };
      // Führender war nach meiner letzten Durchfahrt erst einmal über der Linie → weniger als eine Runde zurück
      const diff = lead.laps - c.laps;
      const gapLaps = diff - (diff > 0 && lead.crossings[c.laps + 1] > mine ? 1 : 0);
      if (gapLaps) return { gap: null, gapLaps };
      const ref = lead.crossings[c.laps];
      // „+1 Rd.“: Der Führende hat die nächste Linie nachgezählt (echte Überquerung, Rote Flagge − Startversatz),
      // ich noch nicht: kein Zeitrechnen, nur Rundendifferenz („+1 Rd.“, wer schon zurück lag eine mehr),
      // bis ich selbst über die Linie komme – dann wieder echter Abstand an der Linie.
      if (lead.crossings[c.laps + 1] != null && lead.lapTimes[c.laps]?.manual) return { gap: null, gapLaps: lead.laps - c.laps };
      // in Rennzeit (eine Rote Flagge zwischen den Durchfahrten zählt nicht mit);
      // negativ nur, wenn der Führende an dieser Linie noch hinten lag (z. B. Überholen nach Boxenstopp) → 0
      return { gap: ref == null ? null : Math.max(0, this.raceTime(mine) - this.raceTime(ref)), gapLaps: 0 };
    }

    /**
     * Sicherung für „Rennen nach Absturz fortsetzen“ (reines JSON). t = aktuelle Uhr der Quelle.
     * Nach einem Neuladen beginnt die Uhr bei 0 – restore() verschiebt deshalb alle Zeitpunkte.
     */
    snapshot (t) {
      const keep = ['phase', 'lights', 'goT', 'redAt', 'endT', 'lastT', 'restarts', 'redTotalMs', 'pauses', 'leadAtRed', 'deferred', 'sessionBest', 'leaderFinished', 'lapsCounted', 'leadCtrl', 'calls', 'goAt', 'goRestart'];
      return JSON.parse(JSON.stringify({
        v: 1, savedT: t ?? this.lastT ?? 0,
        opts: { mode: this.mode, laps: this.laps, track: this.track, settings: this.settings, records: this.records, fuel: this.fuelOn, finishCount: this.finishCount, dqOpenPenalties: this.dqOpenPenalties, fullDistance: this.fullDistance, lapFalseStart: this.lapFalseStart },
        state: Object.fromEntries(keep.map(k => [k, this[k] ?? null])),
        cars: [...this.cars.values()],
        retired: this.retired
      }));
    }

    /** Sitzung aus snapshot() wiederherstellen; was lief, steht danach auf Rot (Rennen: „Weiter geht's“ + Startampel) */
    static restore (snap, t, { live = false } = {}) {
      const s = new Session({ ...snap.opts, entries: snap.cars });
      Object.assign(s, snap.state);
      const d = t - snap.savedT;
      const sh = x => (x == null ? x : x + d);
      s.goT = sh(s.goT); s.redAt = sh(s.redAt); s.endT = sh(s.endT); s.goAt = sh(s.goAt); s.lastT = t;
      s.pauses = (s.pauses || []).map(([a, b]) => [sh(a), sh(b)]);
      if (s.endT == null) delete s.endT;
      for (const c of snap.cars) {
        if (!Array.isArray(c.carLaps)) c.carLaps = c.laps > 0 ? [{ carId: c.carId, laps: c.laps, best: c.best ?? null }] : [];   // ältere Sicherung
        Object.assign(c, { lastCross: sh(c.lastCross), finishT: sh(c.finishT), pitLastT: sh(c.pitLastT), crossings: (c.crossings || []).map(sh) });
        s.cars.set(Number(c.ctrl), c);
      }
      s.retired = (snap.retired || []).map(c => (Array.isArray(c.carLaps) ? c : { ...c, carLaps: c.laps > 0 ? [{ carId: c.carId, laps: c.laps, best: c.best ?? null }] : [] }));
      if (live) return s;                                                    // Zuschauer-Spiegel: Stand unverändert übernehmen
      s.lights = 0;
      if (s.phase === 'green') { s.phase = 'red'; s.redAt = t; }
      else if (s.phase === 'lights' && s.goT != null) s.phase = 'red';       // Neustart-Ampel lief gerade: wieder Rot
      s.restored = true;
      return s;
    }

    /** Für das Ergebnis: Reihenfolge + Paarungen, so wie sie später bestätigt und gespeichert werden */
    result () {
      return this.standings().map(s => ({ position: s.pos, driverId: s.driverId, carId: s.carId, laps: s.laps, best: s.best, total: s.total, penaltySec: s.penaltySec, carLaps: Session.carLapsOf(this.cars.get(s.ctrl)) }));
    }
  }

  window.RaceEngine = { Session, MODES };
})();
