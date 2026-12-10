/* Session-Log fürs Livecenter (Tristan 10.12.2026): jedes CU-Ereignis, jeder Befehl an die CU und jedes
 * Ereignis der Rennlogik mit Zeitstempel. Zur Fehlersuche nach einem Rennabend.
 *
 * - Während der Sitzung nur lokal (localStorage), damit das schwache Garagen-Internet die Ansagen nicht stört.
 * - Hochladen erst nach dem Ende (Ergebnis-Screen, Schließen) nach Firestore sessionLogs/{id}.
 *   Was nicht hochkommt, bleibt in der Warteschlange und wird beim nächsten Mal nachgeholt.
 * - Keine Namen im Log (Firestore ist öffentlich lesbar): nur Reglernummern, Fahrer-/Auto-IDs.
 * - Logs älter als 60 Tage löscht die App beim Hochladen.
 *
 * Eintrag: [ms seit Logbeginn, Art, Daten]. Arten: cu (Status-Änderung), tm (Zeitmeldung), tx (Befehl an CU),
 * bt (Verbindung), ev (Rennlogik), app (Bedienung/Livecenter).
 */
(function () {
  'use strict';
  const CUR = 'sessLogCur', QUEUE = 'sessLogQueue';
  const MAX_ENTRIES = 15000;          // ~600 KB, Firestore-Dokument max. 1 MB
  const KEEP_DAYS = 60;
  let cur = null, dirty = false, saveTimer = null, lastStatus = '';

  const load = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } };
  const pad = n => String(n).padStart(2, '0');
  const idFor = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

  /** Nur einfache Werte übernehmen (keine Objekte mit Namen, keine riesigen Listen) */
  function slim (d) {
    if (d == null || typeof d !== 'object') return d ?? null;
    const o = {};
    for (const [k, v] of Object.entries(d)) {
      if (v == null || typeof v === 'number' || typeof v === 'boolean') o[k] = typeof v === 'number' ? Math.round(v * 10) / 10 : v;
      else if (typeof v === 'string' && v.length < 60 && !/name/i.test(k)) o[k] = v;
      else if (Array.isArray(v) && v.length <= 8 && v.every(x => typeof x !== 'object')) o[k] = v;
    }
    return o;
  }

  function persist () { if (cur && dirty) { dirty = false; store(CUR, cur); } }
  function scheduleSave () { dirty = true; if (!saveTimer) saveTimer = setTimeout(() => { saveTimer = null; persist(); }, 2000); }

  function add (kind, data) {
    if (!cur) return;
    if (cur.e.length >= MAX_ENTRIES) { if (!cur.full) { cur.full = true; cur.e.push([Date.now() - cur.at, 'app', { msg: 'Log voll' }]); } return; }
    cur.e.push([Date.now() - cur.at, kind, data]);
    scheduleSave();
  }

  function queue (log) {
    if (!log?.e?.length) return;
    const q = load(QUEUE) || [];
    if (!q.some(x => x.id === log.id)) q.push(log);
    // Speicher knapp: älteste Logs zuerst opfern
    while (q.length && !store(QUEUE, q)) q.shift();
  }

  const SessionLog = {
    /** Neue Sitzung: ein noch offenes Log (Absturz ohne Fortsetzen) kommt in die Warteschlange */
    start (meta = {}) {
      const old = cur || load(CUR);
      if (old) queue(old);
      const now = new Date();
      cur = { id: idFor(now), at: now.getTime(), v: 1, app: window.APP_VERSION || window.Version?.full || '', meta: slim(meta), e: [] };
      lastStatus = '';
      dirty = true; persist();
    },
    /** Nach Neuladen: Sitzung wird fortgesetzt → dasselbe Log weiterschreiben */
    resume () {
      cur = cur || load(CUR);
      if (cur) add('app', { msg: 'fortgesetzt nach Neuladen' });
    },
    /** Sitzung zu Ende: in die Warteschlange und (verzögert, nach den Ansagen) hochladen */
    finish (reason = '') {
      if (!cur) return;
      add('app', { msg: 'Ende', reason });
      queue(cur);
      cur = null; clearTimeout(saveTimer); saveTimer = null;
      try { localStorage.removeItem(CUR); } catch (e) {}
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
    bt (state, error) { if (cur) add('bt', error ? { state, error: String(error).slice(0, 80) } : { state }); },
    ev (type, d) { if (cur && type !== 'change') add('ev', d == null ? { type } : { type, ...slim(d) }); },
    app (msg, d) { if (cur) add('app', d ? { msg, ...slim(d) } : { msg }); },

    /** Warteschlange nach Firestore schreiben (nur Admin), danach alte Logs aufräumen */
    async flush () {
      const db = window.db;
      if (!db || !window.isAdmin || SessionLog.flushing) return;
      const q = load(QUEUE) || [];
      if (!q.length) return;
      SessionLog.flushing = true;
      try {
        const left = [];
        for (const log of q) {
          try {
            await db.collection('sessionLogs').doc(log.id).set({ at: log.at, v: log.v, app: log.app || '', meta: log.meta || {}, n: log.e.length, data: JSON.stringify(log.e) });
          } catch (e) { left.push(log); }
        }
        store(QUEUE, left);
        if (left.length < q.length) {
          const old = await db.collection('sessionLogs').where('at', '<', Date.now() - KEEP_DAYS * 864e5).get();
          await Promise.all(old.docs.map(d => d.ref.delete()));
        }
      } catch (e) { console.warn('Session-Log', e); }
      finally { SessionLog.flushing = false; }
    },

    _reset () { cur = null; lastStatus = ''; clearTimeout(saveTimer); saveTimer = null; }
  };

  window.SessionLog = SessionLog;
  window.addEventListener?.('pagehide', persist);
})();
