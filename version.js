// version.js – Versionsanzeige „3.3.<Build>“
// APP_VERSION_BASE pflegst du von Hand (z. B. '3.4' bei größeren Änderungen).
// Beim Veröffentlichen setzt der GitHub-Workflow automatisch:
//   APP_BUILD   = Commits seit dem Commit, der APP_VERSION_BASE zuletzt geändert hat (3.3.0, 3.3.1, …)
//   APP_RELEASE = Anzahl aller Commits in main – nur intern fürs Auto-Update (steigt immer weiter)
// Lokal bleiben beide null → „dev“.
window.APP_VERSION_BASE = '3.4';
window.APP_RELEASE = null;
window.APP_BUILD = null;
window.APP_VERSION = `${window.APP_VERSION_BASE}.${window.APP_BUILD ?? 'dev'}`;
// Fußzeile: Version plus Gesamtzahl aller Commits, z. B. „3.4.7 (grp-v-310)“ (Tristan 22.12.)
window.APP_VERSION_LABEL = window.APP_VERSION + (window.APP_RELEASE != null ? ` (grp-v-${window.APP_RELEASE})` : '');
// Sofort in die Fußzeile schreiben (das Skript steht nach der Fußzeile), damit beim Laden keine alte Nummer aufblitzt
{ const el = document.getElementById('appVersion'); if (el) el.textContent = window.APP_VERSION_LABEL; }
