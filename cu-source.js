// cu-source.js – Datenquelle „Control Unit“ für das Livecenter (window.LiveCU)
//
// Gleiche Schnittstelle wie der Simulator (live-sim.js): on, now, prepare, release, startLights,
// stopCars, limitSpeed, setTuning, close. Grundlage ist der Test an der Bahn vom 17.11.2026:
// • Ampel der CU: 0 = frei, 1 = Rot (Start-Taste/Buzzer bzw. Befehl START), 2–6 = Lampen 1–5,
//   7 ~1 s, danach 0. Ansagen eine Stufe früher: START aus Rot = „5“, 2–5 = „4“–„1“, 6 = „Los“. 8/9 = Fehlstart (ohne Angabe, wer).
// • Start-Taste und Buzzer während der Fahrt: 0 → 1 = Rote Flagge. Kurzschluss meldet die CU nicht.
// • START aus der App wirkt wie die Taste, ESC bei Ampel 1 gibt die Strecke frei (→ 0).
// • Box: Bit „in der Box“ ab dem Box-Sensor bis zum nächsten Sensor.
// • Gas/Bremse (Stufe 0–15) per Befehl, wird im Auto gespeichert.
(function () {
  const hub = {
    state: 'idle',            // idle | connecting | connected | lost
    conn: null,
    name: '',
    version: '',
    lastStatus: null,
    error: '',
    subs: new Set(),
    stateSubs: new Set(),
    progSubs: new Set(),
    restoring: {},            // ctrl → { speed, left }: eigenes Tempo nach dem Tanken bei den nächsten Durchfahrten nachsenden
    pending: {},              // ctrl → Zeitpunkt, seit dem Gas/Bremse gesendet, aber noch kein Sensor gemeldet ist
    // Wegen leerem Tank gedrosselte Autos: ctrl → eigenes Tuning { speed, brake }. Das Tempo bleibt im Auto
    // gespeichert, deshalb gemerkt (auch über Neuladen), bis es wieder zurückgesetzt ist.
    throttled: (() => { try { return JSON.parse(localStorage.getItem('cuThrottled') || '{}') || {}; } catch (e) { return {}; } })(),

    available () { return !!window.CU?.Connection?.available?.(); },

    setState (s, error = '') { this.state = s; this.error = error; window.SessionLog?.bt(s, error); this.stateSubs.forEach(fn => { try { fn(s); } catch (e) {} }); },
    onState (fn) { this.stateSubs.add(fn); return () => this.stateSubs.delete(fn); },
    subscribe (fn) { this.subs.add(fn); return () => this.subs.delete(fn); },

    ensureConn () {
      if (!this.conn) {
        this.conn = new window.CU.Connection({
          onMessage: raw => {
            const ev = window.CU.parse(raw);
            if (ev.ok === false) return;
            window.SessionLog?.cu(ev);
            if (ev.type === 'status') this.lastStatus = ev;
            if (ev.type === 'version') this.version = ev.version;
            // Programmieren endet, wenn das Auto über einen Sensor fährt (Bahntest 17.11.2026)
            if (ev.type === 'timer' && this.pending[ev.address] && performance.now() - this.pending[ev.address] > 300) {
              delete this.pending[ev.address];
              this.progSubs.forEach(fn => { try { fn(ev.address); } catch (e) {} });
            }
            this.subs.forEach(fn => { try { fn(ev); } catch (e) { console.error(e); } });
          },
          onDisconnect: () => this.setState('lost', 'Verbindung zur CU getrennt'),
          onRetry: () => this.setState('connecting', 'Verbindung weg – verbinde neu …'),
          onReconnect: () => { this.clockReset = true; this.setState('connected'); },   // CU evtl. aus/an: Uhr darf neu beginnen
          log: msg => window.SessionLog?.btLog(msg)   // Verbindungsversuche ins Session-Log
        });
      }
    },

    async connect () {
      if (this.state === 'connected' || this.state === 'connecting') return;
      this.setState('connecting');
      this.ensureConn();
      try {
        this.name = await this.conn.connect({ variant: 'name' });
        this.conn.startPolling();
        this.conn.requestVersion();
        this.pickNext = false;
        this.setState('connected');
      } catch (err) {
        this.setState(this.conn.connected ? 'connected' : 'idle', err.message);
      }
    },

    /** Livecenter „CU neu verbinden“: bekannte CU ohne Auswahlfenster (getDevices), sonst bzw. wenn das
     *  scheitert beim nächsten Tippen mit Auswahlfenster (braucht den Fingertipp, darum nicht automatisch). */
    reconnect () {
      if (this.state === 'connected' || this.state === 'connecting') return;
      let known = false;
      try { known = !this.pickNext && !!navigator.bluetooth?.getDevices && !!localStorage.getItem('cuDeviceId'); } catch (e) {}
      if (!known) { this.pickNext = false; return this.connect(); }
      this.setState('connecting', '');
      this.ensureConn();
      this.conn.reconnectKnown().then(name => {
        if (!name) throw new Error('CU nicht gefunden');
        this.name = name; this.clockReset = true;
        this.conn.startPolling();
        this.setState('connected');
      }).catch(err => { this.pickNext = true; this.setState('lost', `${err.message} – nochmal tippen und die CU auswählen`); });
    },

    /** Beim Laden der Seite: zuletzt gewählte CU still wieder verbinden (klappt nur, wenn der Browser
     *  getDevices kennt und die CU an ist). Sonst bleibt alles wie bisher: „Mit CU verbinden“. */
    async autoConnect () {
      if (!this.available() || this.state !== 'idle' || !navigator.bluetooth?.getDevices) return;
      try { if (!localStorage.getItem('cuDeviceId')) return; } catch (e) { return; }
      this.setState('connecting');
      this.ensureConn();
      for (let i = 0; i < 3 && this.state === 'connecting'; i++) {
        try {
          const name = await Promise.race([this.conn.reconnectKnown(), new Promise((_, no) => setTimeout(() => no(new Error('Zeit')), 6000))]);
          if (!name) break;
          this.name = name;
          this.conn.startPolling();
          this.conn.requestVersion();
          this.setState('connected');
          return;
        } catch (err) { await new Promise(r => setTimeout(r, 1500)); }
      }
      if (this.state === 'connecting') this.setState('idle');
    },

    disconnect () { this.conn?.disconnect(); this.lastStatus = null; this.setState('idle'); },

    send (cmd) { if (this.state === 'connected') { window.SessionLog?.tx(cmd); this.conn.command(cmd); } },

    /** Gas/Bremse (Stufe 0–15) ins Auto auf diesem Regler programmieren */
    // Bei Rot (Ampel 1) nimmt die CU kein Tuning an (Tristan 18.11.2026): mit release vorher per ESC freigeben.
    // release nur, wo nichts gewertet wird: Vorbereitung und Quali-Ergebnis.
    program (ctrl, { speed, brake } = {}, { release = false, after = null } = {}) {
      if (this.state !== 'connected') return false;
      const C = window.CU.Commands;
      this.pending[ctrl] = performance.now();
      this.progSubs.forEach(fn => { try { fn(ctrl); } catch (e) {} });
      const go = () => { this.send(C.speed(ctrl, speed ?? 15)); this.send(C.brake(ctrl, brake ?? 15)); after?.(); };
      const free = () => [0, undefined, null].includes(this.lastStatus?.start);
      if (free() || !release) { go(); return true; }
      const t0 = performance.now(), esc = () => { this.send(C.press(window.CU.BUTTON.ESC)); lastEsc = performance.now(); };
      let lastEsc = 0;
      const wait = () => {
        if (free() || performance.now() - t0 > 3000) { go(); return; }
        if (performance.now() - lastEsc > 900) esc();                       // Befehle gehen per Bluetooth auch mal verloren
        setTimeout(wait, 150);
      };
      esc(); setTimeout(wait, 150);
      return true;
    },
    saveThrottled () { try { localStorage.setItem('cuThrottled', JSON.stringify(this.throttled)); } catch (e) {} },
    /** Leerer Tank: nur Tempo senden, Bremse bleibt (ein Befehl, damit die CU möglichst kurz programmiert) */
    throttle (ctrl, level, own) {
      if (this.state !== 'connected') return false;
      this.throttled[ctrl] = { speed: own?.speed ?? 15, brake: own?.brake ?? 15 };
      delete this.restoring[ctrl];
      this.saveThrottled();
      this.pending[ctrl] = performance.now();
      this.send(window.CU.Commands.speed(ctrl, level));
      return true;
    },
    /** Getankt: eigenes Tempo zurück ins Auto */
    unthrottle (ctrl, { release = false } = {}) {
      const own = this.throttled[ctrl];
      if (!own || this.state !== 'connected') return false;
      if (!release) {
        this.pending[ctrl] = performance.now();
        this.send(window.CU.Commands.speed(ctrl, own.speed));
        // Ein einzelner Befehl ging an der Bahn verloren (Training 2.12., 4 Fahrer): bei den nächsten
        // zwei Durchfahrten dieses Autos noch einmal senden
        this.restoring[ctrl] = { speed: own.speed, left: 2 };
      } else if (!this.program(ctrl, own, { release: true })) return false;
      delete this.throttled[ctrl];
      this.saveThrottled();
      return true;
    },
    /** Vorbereitung: Autos, die noch gedrosselt im Auto stehen (Rennende/Absturz mit leerem Tank), zurücksetzen */
    restoreThrottled () {
      return Object.keys(this.throttled).map(Number).filter(ctrl => this.unthrottle(ctrl, { release: true }));
    },
    onProgram (fn) { this.progSubs.add(fn); return () => this.progSubs.delete(fn); }
  };

  const C = () => window.CU.Commands;
  const B = () => window.CU.BUTTON;
  const RESEND_MS = 900;
  const HOLD_RESEND_MS = 2500;   // Rot halten: START nur selten wiederholen (zweites START = Ampel der CU)

  /**
   * Vorbereitung (keine Sitzung): Strecke freigeben, falls die CU noch auf Rot steht, z. B. nach einem Rennen
   * (Tristan 20.11.2026). ESC wiederholen, bis die Ampel 0 meldet (Befehle gehen per Bluetooth mal verloren), höchstens 8 s.
   * Eine neue Sitzung (CuSource) bricht das ab, damit sich Freigabe und „Rot halten“ nicht abwechseln.
   */
  hub.releaseTrack = function () {
    clearInterval(this.releaseLoop);
    const until = performance.now() + 8000;
    let last = -Infinity;
    const step = () => {
      const st = this.lastStatus?.start;
      if (this.state !== 'connected' || performance.now() > until || st === 0) { clearInterval(this.releaseLoop); this.releaseLoop = null; return; }
      if (st == null || (st >= 2 && st <= 7) || performance.now() - last < RESEND_MS) return;   // Countdown nicht abbrechen
      this.send(C().press(B().ESC)); last = performance.now();
    };
    this.releaseLoop = setInterval(step, 150);
    step();
  };
  hub.cancelRelease = function () { clearInterval(this.releaseLoop); this.releaseLoop = null; };

  class CuSource {
    constructor () {
      hub.cancelRelease();
      this.listeners = [];
      this.ctrls = new Set();
      this.tuning = {};          // ctrl → { speed, brake }
      this.limit = {};           // ctrl → Stufe bei leerem Tank
      this.offset = null;        // performance.now() − CU-Zeitstempel (kleinster gesehener Wert)
      this.lastTs = {};
      this.maxTs = null;         // größter CU-Zeitstempel (Neustart erkennen)
      this.recent = [];          // [App-Zeit, Verzögerung] der Zeitmeldungen der letzten 30 s (Gangunterschied CU ↔ iPad)
      this.drift = 0;            // so weit liegt die Zeitachse der Runden hinter performance.now() zurück
      this.pit = {};
      this.prevStart = null;
      this.prevMode = null;      // Statuswert „mode“ der CU (Neustart erkennen)
      this.counting = false;     // Countdown der CU läuft
      this.want = null;          // null | 'start' | 'release' | 'hold'
      this.lastSend = -Infinity;
      this.diag = { timers: 0, used: 0, last: null, msgs: 0 };   // Anzeige im Livecenter zur Fehlersuche
      // Boxen-Bits aus der vorigen Sitzung gelten nicht: nur Änderungen ab jetzt melden (Tristan 17.11.)
      (hub.lastStatus?.pit || []).forEach((inPit, i) => { this.pit[i + 1] = !!inPit; });
      this.unsub = hub.subscribe(ev => this.onCu(ev));
      this.loop = setInterval(() => this.drive(), 150);
    }

    get kind () { return 'cu'; }
    on (fn) { this.listeners.push(fn); }
    emit (ev) { ev.t ??= this.now(); for (const fn of this.listeners) fn(ev); }
    now () { return performance.now() - this.drift; }

    prepare (cars) { this.ctrls = new Set(cars.map(c => Number(c.ctrl))); }
    /** Training: Regler dazunehmen / freigeben (nur noch Durchfahrten bekannter Regler zählen) */
    addCar ({ ctrl }) { this.ctrls.add(Number(ctrl)); }
    removeCar (ctrl) { this.ctrls.delete(Number(ctrl)); }

    /** Training/Quali und nach Roter Flagge im Training: Strecke freigeben */
    release () { this.want = 'release'; this.drive(); }
    /** Startampel über die CU (START, ggf. zweimal) – lights/go kommen von der CU zurück */
    startLights () { this.want = 'start'; this.drive(); }
    /** Rote Flagge / Rennende: CU auf Rot halten */
    stopCars () { this.want = 'hold'; this.lastSend = -Infinity; this.drive(); }
    /**
     * Rote Flagge: Strecke von Hand freigeben, um ein Auto zu binden oder Tuning zu senden (Tristan 29.11.2026).
     * Die Sitzung bleibt auf Rot (Renn-, Tank- und Strafzeit stehen, Durchfahrten zählen nicht).
     * Zurück mit stopCars(); Buzzer/START an der CU geht ebenfalls wieder auf Rot.
     */
    openTrack () { this.want = 'open'; this.lastSend = -Infinity; this.drive(); }
    get trackOpen () { return this.want === 'open'; }

    // Gas/Bremse programmiert die CU ins Auto (Lampen an der CU leuchten, bis das Auto über einen
    // Sensor fährt). Während dieser Zeit meldet die CU Durchfahrten/Ampel unzuverlässig (Test 17.11.2026).
    // Deshalb nur auf ausdrücklichen Wunsch senden (Tuning-Menü), nicht automatisch beim Start.
    setTuning (ctrl, { speed, brake } = {}, { send = false, release = false, atRed = false } = {}) {
      const t = this.tuning[ctrl] = { speed: speed ?? 15, brake: brake ?? 15 };
      if (!send) return;
      // Rote Flagge: Bei Rot nimmt die CU kein Tuning an. Gesendet wird erst, wenn die Strecke von Hand
      // freigegeben ist (openTrack); vorher merkt sich das Livecenter den Wunsch (Rückgabe false).
      if (atRed) {
        if (this.want !== 'open') return false;
        hub.program(ctrl, t, { release: true });
        return true;
      }
      if (release) this.want = null;                                        // Quali-Ergebnis: Rot nicht wieder erzwingen
      hub.program(ctrl, t, { release });
    }

    /** Leerer Tank: nur das Tempo dieses Autos per CU auf level drosseln (null = wieder eigenes Tuning).
     *  Kein ESC: das Auto fährt ja (Ampel 0). Bei Rot nimmt die CU nichts an, dann bleibt es beim alten Stand. */
    limitSpeed (ctrl, level) {
      this.limit[ctrl] = level;
      const t = this.tuning[ctrl] || { speed: 15, brake: 15 };
      if (level == null) { if (hub.throttled[ctrl]) hub.unthrottle(ctrl); return; }
      if (level >= t.speed) return;                                        // ist ohnehin nicht schneller
      hub.throttle(ctrl, level, t);
    }

    press (button) { hub.send(C().press(button)); this.lastSend = performance.now(); }

    /** Sorgt dafür, dass die CU im gewünschten Zustand ist (Befehle gehen per Bluetooth auch mal verloren) */
    drive () {
      const st = hub.lastStatus?.start;
      if (st == null || hub.state !== 'connected' || performance.now() - this.lastSend < RESEND_MS) return;
      const countdown = st >= 2 && st <= 7;
      if (this.want === 'start') {
        if (!countdown && [0, 1, 8, 9].includes(st)) {
          this.press(B().START);                                                // 0/9 → 1 → Countdown
          // Ansagen eine CU-Stufe früher (Tristan 17.11.): „5“ schon mit dem Start-Befehl aus Rot
          if (st === 1 && !this.counting) { this.counting = true; this.emit({ type: 'lights', step: 1 }); }
        }
      } else if (this.want === 'release') {
        if (st === 0) this.want = null;
        else if (!countdown) this.press(B().ESC);                              // 1 → 0
      } else if (this.want === 'open') {
        if (st === 1) this.press(B().ESC);                                     // frei halten, bis „Zurück zu Rot“
      } else if (this.want === 'hold') {
        // START aus 0 frühestens alle 2,5 s wiederholen: Meldet die CU den Wechsel auf 1 verspätet (z. B. gerade nach
        // einem Neustart durch Kurzschluss), startete ein zweites START ihre eigene Ampel → Strecke frei trotz Roter
        // Flagge (Session-Log 20.12.2026). Den ersten Druck schickt stopCars() sofort.
        if ((st === 0 || st === 9) && performance.now() - this.lastSend >= HOLD_RESEND_MS) this.press(B().START);   // → 1 (Rot)
        // Fremder Countdown (z. B. zweiter Buzzer bei Roter Flagge): Die CU nimmt während der Ampel nichts an
        // (Test an der Bahn 08.12.2026), ESC wäre wirkungslos. Nur melden, nach der Ampel sofort START → Rot.
        else if (countdown && !this.counting && !this.foreignWarned) { this.foreignWarned = true; this.emit({ type: 'foreignCountdown' }); }
      }
    }

    onCu (ev) {
      this.diag.msgs++;
      if (ev.type === 'timer') {
        this.diag.timers++; this.diag.last = { addr: ev.address, sector: ev.sector };
        if (ev.sector !== 1 || ev.address < 1 || ev.address > 8) return;
        if (this.lastTs[ev.address] === ev.timestamp) return;
        const diff = performance.now() - ev.timestamp;
        // CU-Uhr → Uhr der App: kleinste gesehene Verzögerung. Neu ausrichten nur, wenn die CU-Uhr
        // zurückspringt (CU neu gestartet). Früher auch bei > 3 s Verspätung einer Meldung – dann wurde
        // die nächste Runde zu kurz gerechnet und als Fehlimpuls verworfen (Bahn 24.11.).
        // Neustart nur, wenn die CU-Uhr wirklich neu beginnt (kleiner Wert, > 2 min zurück, oder Kurzschluss/
        // Neuverbindung gemeldet). Training mit 6 Autos (Session-Log 19.12.): Die CU lieferte Durchfahrten bis zu 80 s
        // verspätet und durcheinander. Das wurde als Neustart gedeutet, die Uhr neu ausgerichtet und daraus falsche
        // Runden gemacht (z. B. 7,141 s als Rekord) – danach zählte kaum noch eine Runde.
        const back = this.maxTs != null && ev.timestamp < this.maxTs - 1000;
        const restarted = back && (ev.timestamp < 30000 || ev.timestamp < this.maxTs - 120000 || hub.clockReset);
        hub.clockReset = false;
        // Verspätete Meldung: älter als die neueste schon gezählte Durchfahrt dieses Autos → nicht als Runde werten
        if (!restarted && this.lastTs[ev.address] != null && ev.timestamp < this.lastTs[ev.address]) {
          this.diag.late = (this.diag.late || 0) + 1;
          window.SessionLog?.app('late', { ctrl: ev.address, ts: ev.timestamp, behind: this.lastTs[ev.address] - ev.timestamp });
          return;
        }
        if (restarted) this.lastTs = {};
        this.lastTs[ev.address] = ev.timestamp;
        if (this.offset == null || restarted || diff < this.offset) this.offset = diff;
        // Die Uhren von CU und iPad laufen nicht exakt gleich schnell. Geht die CU nach, wächst die Verzögerung
        // stetig und die Runden-Zeitachse fällt hinter die App-Uhr zurück (Rennen 09.12.: laufende Runde bei
        // Roter Flagge ~1 s zu lang). Kleinste Verzögerung der letzten 30 s minus offset = Rückstand; now() zieht
        // ihn ab, damit Rote Flagge, Ampel und Rundenzeiten dieselbe Zeitachse haben.
        const at = performance.now();
        if (restarted) this.recent = [];
        this.recent.push([at, diff]);
        while (this.recent.length > 1 && this.recent[0][0] < at - 30000) this.recent.shift();
        this.drift = Math.max(0, Math.min(...this.recent.map(r => r[1])) - this.offset);
        this.maxTs = restarted || this.maxTs == null ? ev.timestamp : Math.max(this.maxTs, ev.timestamp);
        if (this.ctrls.size && !this.ctrls.has(ev.address)) return;
        this.diag.used++;
        const rs = hub.restoring[ev.address];
        if (rs && !hub.throttled[ev.address]) {
          hub.send(C().speed(ev.address, rs.speed));
          if (--rs.left <= 0) delete hub.restoring[ev.address];
        }
        this.emit({ type: 'lap', ctrl: ev.address, t: ev.timestamp + this.offset });
        return;
      }
      if (ev.type !== 'status') return;
      // Kurzschluss: Die CU startet dabei komplett neu (Session-Log 18.12.2026: Statuswert „mode“ springt von 4 auf 0,
      // Uhr beginnt bei 0, alle Box-Bits sind weg). Sofort Rote Flagge (Tristan 18.12.); wer in der Box stand, wird
      // vor den Box-Sensor gesetzt und fährt beim Weiterfahren nochmal drüber.
      const pm = this.prevMode;
      this.prevMode = ev.mode;
      if (pm != null && pm !== 0 && ev.mode === 0) { hub.clockReset = true; this.emit({ type: 'short' }); }   // Box-Bits fallen danach normal weg
      const st = ev.start, prev = this.prevStart;
      this.prevStart = st;
      if (prev !== st && prev != null) {
        if (st >= 2 && st <= 5) {
          // Countdown eine Stufe früher als die Lampen der CU: 2 → „4“ … 5 → „1“, 6 → „Los“ (Tristan 17.11. an der Bahn)
          this.counting = this.counting || this.want === 'start' || this.want === null;
          if (this.counting) this.emit({ type: 'lights', step: st });
        } else if ((st === 6 || st === 7 || st === 0) && this.counting) {
          this.counting = false;
          if (this.want === 'start') this.want = null;
          this.emit({ type: 'go' });
          this.awaitRelease = true;
        } else if (st === 9 || st === 8) {
          if (prev !== 8 && prev !== 9) { this.counting = false; this.want = 'hold'; this.emit({ type: 'falseStart' }); }
        } else if (st === 1 && prev === 0 && this.want !== 'start' && this.want !== 'hold') {
          this.want = 'hold';
          this.emit({ type: 'stop' });                                          // Start-Taste oder Buzzer
        }
      }
      // Echte Freigabe = Stufe 7 (alle Lampen aus), nicht 6 („Los“) und nicht erst 0 (~1 s später): Session-Log 21.12.2026,
      // Autos fuhren schon bei 7 in/aus der Box. Ab hier läuft die Boxenzeit.
      if ((st === 7 || st === 0) && this.awaitRelease) { this.awaitRelease = false; this.emit({ type: 'released' }); }
      else if (st === 1 || st === 8 || st === 9) this.awaitRelease = false;
      if (st === 1) this.foreignWarned = false;
      // Rote Flagge: Ist die Strecke frei geworden (Ampel nach Doppel-Buzzer durch), ohne Wartezeit zurück auf Rot
      // Nur direkt nach einer Ampel (2–7 → 0): Beim Öffnen einer Sitzung (prev null) gingen sonst zwei START
      // kurz hintereinander raus und die CU startete ihre eigene Ampel (Session-Log 17./18.12.2026).
      if (this.want === 'hold' && st === 0 && prev >= 2 && prev <= 7) { this.lastSend = -Infinity; this.drive(); }
      ev.pit.forEach((inPit, i) => {
        const ctrl = i + 1;
        if (!!this.pit[ctrl] === inPit) return;
        this.pit[ctrl] = inPit;
        if (!this.ctrls.size || this.ctrls.has(ctrl)) this.emit({ type: 'pit', ctrl, inPit });
      });
    }

    close () {
      clearInterval(this.loop);
      this.unsub?.();
      this.listeners = [];
    }
  }

  window.LiveCU = { hub, CuSource };
  // Nach Neuladen automatisch wieder mit der CU verbinden (Tristan 20.11.2026)
  if (typeof setTimeout === "function") setTimeout(() => hub.autoConnect(), 300);   // fehlt in den Tests
})();
