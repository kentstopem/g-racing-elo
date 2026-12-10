/* Session-Log fürs Livecenter (Tristan 10./14.12.2026): jedes CU-Ereignis, jeder Befehl an die CU, jedes
 * Ereignis der Rennlogik und alles rund um Neuladen/Bluetooth mit Zeitstempel. Zur Fehlersuche nach einem Rennabend.
 *
 * - Während der Sitzung nur lokal (localStorage), damit das schwache Garagen-Internet die Ansagen nicht stört.
 *   Gespeichert wird in Stücken (je ~20 KB), alle 2 s nur das jüngste Stück – nicht jedes Mal das ganze Log.
 * - Übersteht ein komplettes Neuladen der Seite: Herzschlag alle 5 s; nach dem Neuladen kommt ein Eintrag
 *   „Seite neu geladen“ mit der Zeit seit dem letzten Herzschlag dazu, „Fortsetzen“ schreibt dasselbe Log weiter.
 * - Hochladen erst nach dem Ende (Ergebnis-Screen, Schließen) nach Firestore sessionLogs/{id}.
 *   Was nicht hochkommt, bleibt in der Warteschlange (höchstens ~1,5 MB, älteste fliegen zuerst raus).
 * - Keine Namen im Log (Firestore ist öffentlich lesbar): nur Reglernummern, Fahrer-/Auto-IDs.
 * - Logs älter als 60 Tage löscht die App beim Hochladen.
 *
 * Eintrag: [ms seit Logbeginn, Art, Daten]. Arten: cu (Status-Änderung), tm (Zeitmeldung), tx (Befehl an CU),
 * bt (Verbindung), ev (Rennlogik), app (Livecenter, Seite, Fehler).
 */
(function () {
  'use strict';
  const HEAD = 'sessLogCur', PART = 'sessLogCur:', QUEUE = 'sessLogQueue';
  const MAX_ENTRIES = 15000;          // ~600 KB, Firestore-Dokument max. 1 MB
  const PART_BYTES = 20000;           // Stückgröße in localStorage
  const QUEUE_BYTES = 1500000;        // Warteschlange: Platz für die Absturz-Sicherung lassen
  const KEEP_DAYS = 60;
  const BEAT_MS = 5000;
  let cur = null;                     // { id, at, v, app, meta, n, parts, beat }  (Einträge nur in den Stücken)
  let part = [], partBytes = 0;       // aktuelles (letztes) Stück
  let dirty = false, saveTimer = null, beatTimer = null, lastStatus = '';
  let reloadInfo = null;              // beim Laden gefundenes offenes Log: Seite wurde neu geladen

  const read = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
  const store = (k, v) => { try { localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); return true; } catch (e) { return false; } };
  const drop = k => { try { localStorage.removeItem(k); } catch (e) {} };
  const pad = n => String(n).padStart(2, '0');
  const idFor = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

  /** Nur einfache Werte übernehmen (keine Objekte mit Namen, keine riesigen Listen) */
  function slim (d) {
    if (d == null || typeof d !== 'object') return d ?? null;
    const o = {};
    for (const [k, v] of Object.entries(d)) {
      if (v == null || typeof v === 'number' || typeof v === 'boolean') o[k] = typeof v === 'number' ? Math.round(v * 10) / 10 : v;
      else if (typeof v === 'string' && v.length < 120 && !/name/i.test(k)) o[k] = v;
      else if (Array.isArray(v) && v.length <= 8 && v.every(x => typeof x !== 'object')) o[k] = v;
    }
    return o;
  }

  // ---- lokal speichern: Kopf + Stücke ----
  function persist () {
    if (!cur) return;
    if (dirty) {
      dirty = false;
      store(PART + (cur.parts - 1), part);
      if (partBytes >= PART_BYTES) { cur.parts++; part = []; partBytes = 0; }
    }
    cur.beat = Date.now();
    store(HEAD, cur);
  }
  function scheduleSave () { dirty = true; if (!saveTimer) saveTimer = setTimeout(() => { saveTimer = null; persist(); }, 2000); }
  function startBeat () { clearInterval(beatTimer); beatTimer = setInterval(persist, BEAT_MS); }

  /** Gespeichertes offenes Log komplett lesen → { …kopf, e: [...] } */
  function readStored () {
    const head = read(HEAD);
    if (!head) return null;
    const e = [];
    for (let i = 0; i < (head.parts || 0); i++) e.push(...(read(PART + i) || []));
    return { ...head, e };
  }
  function clearStored (head = read(HEAD)) {
    for (let i = 0; i < (head?.parts || 0) + 1; i++) drop(PART + i);
    drop(HEAD);
  }

  function add (kind, data) {
    if (!cur) return;
    if (cur.n >= MAX_ENTRIES) { if (!cur.full) { cur.full = true; push([Date.now() - cur.at, 'app', { msg: 'Log voll' }]); } return; }
    push([Date.now() - cur.at, kind, data]);
  }
  function push (entry) {
    part.push(entry); cur.n++;
    partBytes += JSON.stringify(entry).length + 1;
    scheduleSave();
  }

  function queue (log) {
    if (!log?.e?.length) return;
    delete log.parts; delete log.beat;
    const q = (read(QUEUE) || []).filter(x => x.id !== log.id);
    q.push(log);
    // Größe begrenzen (älteste zuerst opfern), damit die Absturz-Sicherung des Livecenters immer Platz hat
    let json = JSON.stringify(q);
    while (q.length > 1 && json.length > QUEUE_BYTES) { q.shift(); json = JSON.stringify(q); }
    while (q.length && !store(QUEUE, json)) { q.shift(); json = JSON.stringify(q); }
  }

  /** Offenes Log aus dem Speicher übernehmen (nach Neuladen) und den Neulade-Eintrag anhängen */
  function adopt () {
    const old = readStored();
    if (!old) return null;
    cur = { ...old, n: old.e.length }; delete cur.e;
    part = read(PART + (cur.parts - 1)) || []; partBytes = JSON.stringify(part).length;
    if (reloadInfo && reloadInfo.id === cur.id) {
      add('app', { msg: 'Seite neu geladen', downMs: reloadInfo.downMs, nav: reloadInfo.nav, upMs: reloadInfo.upMs });
      reloadInfo = null;
    }
    return old;
  }

  const SessionLog = {
    /** Neue Sitzung: ein noch offenes Log (Absturz ohne Fortsetzen) kommt in die Warteschlange */
    start (meta = {}) {
      if (!cur) adopt();
      if (cur) { add('app', { msg: 'abgebrochen (neue Sitzung)' }); persist(); queue(readStored()); clearStored(); }
      const now = new Date();
      cur = { id: idFor(now), at: now.getTime(), v: 2, app: window.APP_VERSION || '', meta: slim(meta), n: 0, parts: 1, beat: now.getTime() };
      part = []; partBytes = 0; lastStatus = '';
      add('app', { msg: 'Start', nav: navType() });
      persist(); startBeat();
    },
    /** Nach Neuladen: Sitzung wird fortgesetzt → dasselbe Log weiterschreiben */
    resume () {
      if (!cur) adopt();
      if (!cur) return;
      add('app', { msg: 'fortgesetzt' });
      lastStatus = '';
      startBeat();
    },
    /** Sitzung zu Ende: in die Warteschlange und (verzögert, nach den Ansagen) hochladen */
    finish (reason = '') {
      if (!cur) return;
      add('app', { msg: 'Ende', reason });
      persist();
      queue(readStored());
      clearStored();
      cur = null; part = []; partBytes = 0;
      clearTimeout(saveTimer); saveTimer = null; clearInterval(beatTimer); beatTimer = null;
      setTimeout(() => SessionLog.flush(), 8000);
    },
    get active () { return !!cur; },
    get id () { return cur?.id || null; },

    // ---- Quellen ----
    cu (ev) {
      if (!cur || !ev) return;
      if (ev.type === 'status') {
        const key = `${ev.start}|${ev.mode}|${(ev.pit || []).map(Number).join('')}`;
        if (key === lastStatus) return;
        lastStatus = key;
        add('cu', { st: ev.start, mode: ev.mode, pit: (ev.pit || []).map(Number).join('') });
      } else if (ev.type === 'timer') {
        add('tm', { a: ev.address, s: ev.sector, ts: ev.timestamp, now: Math.round(performance.now()) });
      }
    },
    tx (cmd) { if (cur) add('tx', String(cmd).slice(0, 24)); },
    bt (state, error) { if (cur) add('bt', error ? { state, error: String(error).slice(0, 100) } : { state }); },
    btLog (msg) { if (cur) add('bt', { msg: String(msg).slice(0, 100) }); },
    ev (type, d) { if (cur && type !== 'change') add('ev', d == null ? { type } : { type, ...slim(d) }); },
    app (msg, d) { if (cur) add('app', d ? { msg, ...slim(d) } : { msg }); },

    /** Warteschlange nach Firestore schreiben (nur Admin), danach alte Logs aufräumen */
    async flush () {
      const db = window.db;
      if (!db || !window.isAdmin || SessionLog.flushing) return;
      const q = read(QUEUE) || [];
      if (!q.length) return;
      SessionLog.flushing = true;
      try {
        const done = new Set();
        for (const log of q) {
          try {
            await db.collection('sessionLogs').doc(log.id).set({ at: log.at, v: log.v, app: log.app || '', meta: log.meta || {}, n: log.e.length, data: JSON.stringify(log.e) });
            done.add(log.id);
          } catch (e) { /* später wieder */ }
        }
        // inzwischen neu dazugekommene Logs nicht verlieren
        store(QUEUE, (read(QUEUE) || []).filter(x => !done.has(x.id)));
        if (done.size) {
          const old = await db.collection('sessionLogs').where('at', '<', Date.now() - KEEP_DAYS * 864e5).get();
          await Promise.all(old.docs.map(d => d.ref.delete()));
        }
      } catch (e) { console.warn('Session-Log', e); }
      finally { SessionLog.flushing = false; }
    },

    _reset () { cur = null; part = []; partBytes = 0; lastStatus = ''; clearTimeout(saveTimer); saveTimer = null; clearInterval(beatTimer); beatTimer = null; reloadInfo = null; }
  };

  function navType () {
    try { return performance.getEntriesByType?.('navigation')?.[0]?.type || ''; } catch (e) { return ''; }
  }

  // Beim Laden: offenes Log gefunden → die Seite wurde mitten in einer Sitzung neu geladen
  {
    const head = read(HEAD);
    if (head?.id) reloadInfo = { id: head.id, downMs: head.beat ? Date.now() - head.beat : null, nav: navType(), upMs: Math.round(performance.now()) };
  }

  // Seite, Sichtbarkeit und Fehler mitschreiben (nur während einer Sitzung)
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', e => { SessionLog.app('pagehide', { persisted: !!e?.persisted }); persist(); });
    window.addEventListener('pageshow', e => { if (e?.persisted) SessionLog.app('pageshow', { persisted: true }); });
    window.addEventListener('error', e => { SessionLog.app('Fehler', { text: String(e?.message || '').slice(0, 110), src: String(e?.filename || '').split('/').pop(), line: e?.lineno }); });
    window.addEventListener('unhandledrejection', e => { SessionLog.app('Fehler', { text: String(e?.reason?.message || e?.reason || '').slice(0, 110) }); });
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', () => { SessionLog.app('sichtbar', { state: document.visibilityState }); if (document.visibilityState === 'hidden') persist(); });
  }

  window.SessionLog = SessionLog;
})();
