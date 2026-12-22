// Carrera GRP Racing Web-App
// Hinweis: Datenspeicherung durch Firebase-Integration.

// Globale Variablen
let appData = {
    drivers: [],
    cars: [],
    races: [],
    raceCounter: 0
};

let currentSection = 'rankings';

// → global verfügbar für andere Module
window.appData = appData;

// Neue Modul-Imports
const { showToast, tsForRace, escapeHtml } = window.Helpers;

// Chart handling
let eloChartInstance=null;
let currentChartType='pos';let currentEntityType=null;let currentEntityId=null;

// Aktuelle Rangliste (wie in elo.js storeOverallPositions): aktive, nicht archivierte, nach G!RP sortiert
function activeRanking(type){
  const min=window.Elo.MIN_RACES_FOR_RANK;
  const list = type==='driver'
      ? appData.drivers.filter(d=>d.races>=min && window.Elo.isActive(d))
      : appData.cars.filter(c=>c.races>=window.Elo.MIN_RACES_FOR_CAR_RANK && window.Elo.isActive(c));
  return [...list].sort((a,b)=>b.elo-a.elo);
}

function renderChart(mode){
  const canvas=document.getElementById('eloChart');
  if(!canvas||!currentEntityType) return;
  const ordered=[...appData.races].sort((a,b)=>tsForRace(a)-tsForRace(b));
  const numMap=new Map();ordered.forEach((r,i)=>numMap.set(r.id,i+1));
  const labels=[];const data=[];const dateArr=[];const posArr=[];const totalArr=[];const raceNrArr=[];const partnerArr=[];
  if(currentEntityType==='driver'){
    const driver=appData.drivers.find(d=>d.id==currentEntityId);
    if(!driver) return;
    let cnt=0;
    ordered.forEach(r=>{
      const res=r.results.find(x=>x.driverId==currentEntityId);
      if(res){
        cnt++;
        const rankVal=res.positionOverallDriver;
        const shouldInclude = mode==='elo' || rankVal!=null;
        if(!shouldInclude) return;
        labels.push(cnt.toString());
        if(mode==='elo') data.push(res.newDriverElo); else data.push(rankVal);
        dateArr.push(r.date);
        posArr.push(res.position);
        totalArr.push(r.results.length);
        raceNrArr.push(numMap.get(r.id));
        partnerArr.push(appData.cars.find(c=>c.id===res.carId)?.name??res.carName);
      }
    });
  }else{
    const car=appData.cars.find(c=>c.id==currentEntityId);
    if(!car) return;
    let cnt=0;
    ordered.forEach(r=>{
      const res=r.results.find(x=>x.carId==currentEntityId);
      if(res){
        cnt++;
        const rankVal=res.positionOverallCar;
        const shouldInclude = mode==='elo' || rankVal!=null;
        if(!shouldInclude) return;
        labels.push(cnt.toString());
        if(mode==='elo') data.push(res.newCarElo); else data.push(rankVal);
        dateArr.push(r.date);
        posArr.push(res.position);
        totalArr.push(r.results.length);
        raceNrArr.push(numMap.get(r.id));
        partnerArr.push(appData.drivers.find(d=>d.id===res.driverId)?.name??res.driverName);
      }
    });
  }
  // ▼ Synthetischer Schluss-Punkt (heutiger Rang)
  if(mode==='pos'){
    const active=activeRanking(currentEntityType);
    const idx=active.findIndex(x=>x.id==currentEntityId);
    if(idx!==-1){
      labels.push('heute');
      data.push(idx+1);
      dateArr.push(new Date().toLocaleDateString('de-DE'));
      posArr.push(idx+1);
      totalArr.push(active.length);
      raceNrArr.push('-');
      partnerArr.push(null);
    }
  }
  if(!labels.length){
    if(eloChartInstance){eloChartInstance.destroy(); eloChartInstance=null;}
    const ctx=canvas.getContext('2d');
    ctx.clearRect(0,0,canvas.width,canvas.height);
    ctx.fillStyle='#5A5A5E';ctx.textAlign='center';ctx.font="16px 'Source Sans 3', system-ui, sans-serif";
    const msg='Noch keine Rennen in dieser Saison';
    ctx.fillText(msg, canvas.width/2, canvas.height/2);
    return;
  }

  if(eloChartInstance) eloChartInstance.destroy();
  Chart.defaults.font.family="'Source Sans 3', system-ui, sans-serif";
  Chart.defaults.color='#5A5A5E';
  const yOpts = mode==='elo'
      ? {title:{display:true,text:'G!RP'},beginAtZero:false}
      : (()=>{
          const activeCount = activeRanking(currentEntityType).length;
          const maxRank=Math.max(activeCount, ...data,1);
          return {title:{display:true,text:'Rang'},reverse:true,min:1,max:maxRank,ticks:{stepSize:1,callback:v=>Number.isInteger(v)?v:''}};
        })();
  eloChartInstance=new Chart(canvas.getContext('2d'),{
    type:'line',
    data:{labels,datasets:[{label:mode==='elo'?'G!RP':'Rang',data,borderColor:'#1D1D1F',backgroundColor:getComputedStyle(document.documentElement).getPropertyValue('--iu-accent').trim(),pointBorderColor:'#1D1D1F',pointBorderWidth:2,borderWidth:2,tension:0.2,pointRadius:4,pointHoverRadius:8}]},
    options:{
      scales:{y:yOpts},
      interaction:{mode:'index',intersect:false},
      responsive:true,
      plugins:{
        legend:{display:false},
        tooltip:{
          displayColors:false,
          callbacks:{
            title:(ctx)=>`${mode==='elo'?'GRP':'Rang'}: ${data[ctx[0].dataIndex]}`,
            label:(ctx)=>{
              const idx=ctx.dataIndex;
              return raceNrArr[idx]==='-' ? `${dateArr[idx]}` : `#${raceNrArr[idx]} – ${dateArr[idx]}`;
            },
            afterLabel:(ctx)=>{
                const part = partnerArr[ctx.dataIndex];
                const line1 = `${posArr[ctx.dataIndex]}. von ${totalArr[ctx.dataIndex]} ${currentEntityType==='driver'?'Fahrern':'Fahrzeugen'}`;
                return part? [line1, part] : [line1];
            }
          }
        }
      }
    }
  });
}

function openEloModal(type,id){
    currentEntityType=type;currentEntityId=id;currentChartType='details';   // öffnet mit „Details“
    const modal=document.getElementById('eloModal');
    const titleEl=document.getElementById('eloModalTitle');
    if(!modal||!titleEl) return;
    if(type==='driver'){
      const d=appData.drivers.find(x=>x.id==id);if(!d){showToast('Fahrer nicht gefunden');return;}
      titleEl.textContent=`${d.name}`;
    }else{
      const c=appData.cars.find(x=>x.id==id);if(!c){showToast('Fahrzeug nicht gefunden');return;}
      titleEl.textContent=`${c.name}`;
    }
    const eloBtn=document.getElementById('modeEloBtn');
    const posBtn=document.getElementById('modePosBtn');
    const detBtn=document.getElementById('modeDetailsBtn');
    eloBtn?.classList.remove('active');
    posBtn?.classList.remove('active');
    detBtn?.classList.add('active');
    renderView();
    modal.classList.remove('hidden');
}
window.openEloModal=openEloModal;

const eloBtn=document.getElementById('modeEloBtn');
const posBtn=document.getElementById('modePosBtn');
const detBtn=document.getElementById('modeDetailsBtn');
eloBtn?.addEventListener('click',()=>{currentChartType='elo';eloBtn.classList.add('active');posBtn.classList.remove('active');detBtn?.classList.remove('active');renderView();});
posBtn?.addEventListener('click',()=>{currentChartType='pos';posBtn.classList.add('active');eloBtn.classList.remove('active');detBtn?.classList.remove('active');renderView();});
detBtn?.addEventListener('click',()=>{currentChartType='details';detBtn.classList.add('active');eloBtn.classList.remove('active');posBtn.classList.remove('active');renderView();});

function renderView(){
  const canvas=document.getElementById('eloChart');
  const detailsDiv=document.getElementById('detailsContent');
  if(currentChartType==='details'){
     canvas.classList.add('hidden');
     detailsDiv.classList.remove('hidden');
     renderDetails();
  }else{
     detailsDiv.classList.add('hidden');
     canvas.classList.remove('hidden');
     renderChart(currentChartType);
  }
}

function renderDetails(){
    const div=document.getElementById('detailsContent'); if(!div) return;
    let stats={races:0,wins:0,rounds:0,dates:[]};
    const races=appData.races||[];
    races.forEach(r=>{
        const res=r.results||[];
        res.forEach(entry=>{
            if((currentEntityType==='driver'&&entry.driverId==currentEntityId)||
               (currentEntityType==='car'&&entry.carId==currentEntityId)){
                 stats.races++;
                 if(entry.position===1) stats.wins++;
                 if(currentEntityType==='driver') stats.rounds+=r.rounds||0;
                 if(r.date) stats.dates.push(r.date);
            }
        });
    });
    stats.dates.sort((a,b)=>{
        const partsA=a.split(/[.\-]/);
        const partsB=b.split(/[.\-]/);
        if(partsA.length===3&&partsB.length===3){
            const [d1,m1,y1]=partsA.map(Number);
            const [d2,m2,y2]=partsB.map(Number);
            return y1-y2 || m1-m2 || d1-d2;
        }
        return a.localeCompare(b);
    });
    // Fahrzeug: Runden je Auto (nach Autotausch aus carLaps, sonst Renndistanz) – auch Rennen, in denen es nur zeitweise fuhr
    if(currentEntityType==='car') stats.rounds=races.reduce((n,r)=>n+(window.MasterData.raceCarLaps(r,currentEntityId)||0),0);
    const firstDate=stats.dates[0]||'-';
    // Runden gesamt: gewertete Rennen aller Saisons + Training/Quali/nicht gewertete Rennen (practiceLaps)
    const isMine=e=>currentEntityType==='driver'?e.driverId==currentEntityId:e.carId==currentEntityId;
    const allRaceLaps=(appData.allRaces||appData.races||[]).reduce((n,r)=>n+(currentEntityType==='car'
        ? (window.MasterData.raceCarLaps(r,currentEntityId)||0)
        : ((r.results||[]).some(isMine)?(r.rounds||0):0)),0);
    const entity=(currentEntityType==='driver'?appData.drivers:appData.cars).find(x=>x.id==currentEntityId);
    const totalLaps=allRaceLaps+(entity?.practiceLaps||0);
    const S=window.Seasons, sel=S?.selectedSeason?.();
    const seasonTxt=S?.isAll?.()?'(alle Saisons)':sel?`(${S.label(sel)})`:'(diese Saison)';
    const lastDate=stats.dates[stats.dates.length-1]||'-';
    let imgHTML='';
    if(currentEntityType==='car'){
        const car=appData.cars.find(c=>c.id==currentEntityId);
        if(car){
           const src=window.MasterData.carAssetSrc(car);
           if(src){
               imgHTML=`<div style="flex:0 0 200px;text-align:center;"><img src="${src}" alt="${car.name}" class="stats-img"></div>`;
           }
        }
    }
    // Bestzeit ermitteln – Daten kommen jetzt aus lapRecords
    // Bestzeiten gelten je Strecke: die Strecke der gewählten Saison (bei „Alle Saisons“ die aktuelle)
    const bestTrack = window.Seasons.track(window.Seasons.viewTrackId())?.name;
    const bestLbl = `Bestzeit${bestTrack ? ` (${escapeHtml(bestTrack)})` : ''}`;
    let bestLine = `${bestLbl}: <strong>-</strong>`;
    const recs = recordsInView();
    if (recs.length) {
        if (currentEntityType === 'driver') {
            const rec = recs.filter(r => r.driverId == currentEntityId)
                            .sort((a, b) => a.time - b.time)[0];
            if (rec) {
                const car = appData.cars.find(c => c.id === rec.carId)?.name || '?';
                bestLine = `${bestLbl}: <strong>${Number(rec.time).toFixed(3)} Sek.</strong> – ${car}`;
            }
        } else { // car
            const rec = recs.filter(r => r.carId == currentEntityId)
                            .sort((a, b) => a.time - b.time)[0];
            if (rec) {
                const drv = appData.drivers.find(d => d.id === rec.driverId)?.name || '?';
                bestLine = `${bestLbl}: <strong>${Number(rec.time).toFixed(3)} Sek.</strong> – ${drv}`;
            }
        }
    }
    // Werkstatttagebuch (nur Fahrzeuge): Reparaturen, Runden seit letzter Reparatur, Schäden pro 100 Runden
    let dmgHTML='';
    if(currentEntityType==='car'&&entity&&window.Damage){
        const D=window.Damage;
        const st=D.stats(entity,{totalLaps,races:appData.allRaces||appData.races||[],tsForRace});
        const open=D.openDamages(entity);
        dmgHTML=`<li>Reparaturen: <strong>${st.repairs}</strong></li>
        <li>Runden seit letzter Reparatur: <strong>${st.lapsSinceRepair??'–'}</strong></li>
        <li>Schäden pro 100 Runden: <strong>${st.per100Laps==null?'–':String(+st.per100Laps.toFixed(1)).replace('.',',')}</strong></li>
        ${open.length?`<li>Offene Schäden: ${open.map(d=>`<span class="dmg-badge ${d.critical?'crit':'warn'}">${escapeHtml(D.entryLabel(d))}</span>`).join(' ')}${D.isLocked(entity)?' <span class="dmg-badge crit locked">gesperrt</span>':''}</li>`:''}`;
    }
    const listHTML=`<ul style="list-style:none;padding-left:0;font-size:14px;line-height:1.6;">
        <li>Rennen: <strong>${stats.races}</strong></li>
        <li>Siege: <strong>${stats.wins}</strong></li>
        <li>Siegquote: <strong>${stats.races?((stats.wins/stats.races*100).toFixed(1)):0}%</strong></li>
        <li>Rennrunden ${seasonTxt}: <strong>${stats.rounds}</strong></li>
        <li>Runden insgesamt (alle Saisons, mit Training und Quali): <strong>${totalLaps}</strong></li>
        ${dmgHTML}
        <li>${bestLine}</li>
        <li>Erstes Rennen: <strong>${firstDate}</strong></li>
        <li>Letztes Rennen: <strong>${lastDate}</strong></li>
    </ul>`;
    div.innerHTML=`<div style="display:flex;gap:20px;align-items:center;flex-wrap:wrap;">${listHTML}${imgHTML}</div>`;
}

// Daten laden und live halten (Firestore-Listener)
// Jede Änderung – auch von einem anderen Gerät – aktualisiert die Anzeige sofort.
let dataReady = null;
function loadData() {
    if (dataReady) return dataReady;
    dataReady = window.Storage.subscribe((state, info) => {
        rawState = state;
        buildView();
        if (appStarted) refreshViews(info);
        if (info.remote) showToast('Daten von einem anderen Gerät aktualisiert', { icon: 'refresh' });
        // Abgeleitete Werte prüfen/reparieren, sobald echte Serverdaten vorliegen
        if (!info.fromCache) window.Sync.schedule();
    });
    return dataReady;
}

// ---------- Saison-Ansicht ----------
// rawState: Daten wie in Firestore. appData: Sicht auf die gewählte Saison.
//   appData.allRaces – alle Rennen (für Berechnung/Synchronisation)
//   appData.races    – Rennen der gewählten Saison (bzw. alle bei „Alle Saisons“)
//   appData.drivers/cars – Stammdaten mit G!RP/Rennen/Siegen/Runden der gewählten Saison
let rawState = null;
function buildView() {
    if (!rawState) return;
    const S = window.Seasons;
    S.setData(rawState.seasons, rawState.tracks);
    appData.allRaces   = rawState.races;
    appData.lapRecords = rawState.lapRecords;
    appData.seasons    = S.list();
    appData.tracks     = S.tracks();
    appData.raceSettings = window.MasterData.raceSettings((rawState.settings || []).find(d => d.id === 'race'));

    const calc = structuredClone({ drivers: rawState.drivers, cars: rawState.cars, races: rawState.races });
    const per  = window.Elo.recomputeSeasons(calc, S.seasonOfRace);
    const pick = (sid, kind, id) => per.get(sid)?.[kind].find(x => x.id === id);
    const currentId = S.current().id;

    const withStats = (kind) => rawState[kind].map(x => {
        const base = { ...x, elo: 1000, races: 0, wins: 0, totalRounds: 0 };
        if (S.isAll()) {
            // Alle Saisons: Rennen/Siege/Runden aufsummiert, G!RP der aktuellen Saison
            for (const st of per.values()) {
                const v = st[kind].find(y => y.id === x.id);
                if (v) { base.races += v.races; base.wins += v.wins; base.totalRounds += v.totalRounds; }
            }
            base.elo = pick(currentId, kind, x.id)?.elo ?? 1000;
        } else {
            const v = pick(S.selectedSeason().id, kind, x.id);
            if (v) Object.assign(base, { elo: v.elo, races: v.races, wins: v.wins, totalRounds: v.totalRounds });
        }
        return base;
    });
    appData.drivers = withStats('drivers');
    appData.cars    = withStats('cars');
    // Immer aktuelle Saison – unabhängig von der Saison-Auswahl. Fürs Auslosen (Gewicht nach Rennen der
    // laufenden Saison) und die Paarung nach G!RP (Tristan 28.11.): neue Saison = alle wieder gleich.
    const nowStats = (kind) => rawState[kind].map(x => {
        const v = pick(currentId, kind, x.id);
        return { ...x, elo: v?.elo ?? 1000, races: v?.races ?? 0, wins: v?.wins ?? 0, totalRounds: v?.totalRounds ?? 0 };
    });
    appData.nowDrivers = nowStats('drivers');
    appData.nowCars    = nowStats('cars');
    appData.races   = S.isAll() ? rawState.races : rawState.races.filter(r => S.seasonOfRace(r) === S.selectedSeason().id);
    renderSeasonSelect();
}

// Rekorde der Strecke, die zur gewählten Saison gehört
function recordsInView() {
    const trackId = window.Seasons.viewTrackId();
    const recs = appData.lapRecords || [];
    return trackId ? recs.filter(r => window.Seasons.trackOfRecord(r) === trackId) : recs;
}
window.recordsInView = recordsInView;
// Fahrzeug-Rangliste der laufenden Saison nach Bestzeit (Strecke der aktuellen Saison), unabhängig von der Saison-Auswahl
function nowCarRanking() {
    const S = window.Seasons, trackId = S.current()?.trackId ?? null;
    const recs = (appData.lapRecords || []).filter(r => !trackId || S.trackOfRecord(r) === trackId);
    return window.MasterData.carTimeRanking(recs);
}
window.nowCarRanking = nowCarRanking;

// Saison-Auswahl steht in den Überschriften unter Saison (Tristan 22.12.): ein gemeinsamer Zustand für alle Reiter.
// variant 'track' (Rekorde): Optionen nennen die Strecke zuerst, weil Rekorde pro Strecke gelten.
function seasonSelHtml(variant = '') {
    const S = window.Seasons;
    if (!S?.hasSeasons()) return '';
    const opts = [...S.list()].reverse().map(s => {
        const t = S.track(s.trackId);
        // nur die Jahreszahlen, ohne „Saison“ (Tristan 22.12.)
        const yrs = S.label(s).replace(/^Saison\s+/, '');
        const label = variant === 'track' ? `${t ? (t.name || t.short) + ' · ' : ''}${yrs}` : yrs;
        // Rekorde kennen kein „Alle Saisons“ (Tristan 22.12.): dann ist die laufende Saison gewählt
        const cur = variant === 'track' && S.isAll() ? S.current()?.id : S.selectedId();
        return `<option value="${escapeHtml(String(s.id))}"${String(s.id) === String(cur) ? ' selected' : ''}>${escapeHtml(label)}</option>`;
    });
    if (variant !== 'track' && S.list().length > 1) opts.push(`<option value="${S.ALL}"${S.isAll() ? ' selected' : ''}>Alle</option>`);
    // Angezeigt wird „Saison 2026/27“ bzw. „Alle Saisons“, in der Liste nur „2026/27“ bzw. „Alle“ (Tristan 22.12.):
    // sichtbarer Text + unsichtbares natives Select darüber
    const selS = variant === 'track' && S.isAll() ? S.current() : S.selectedSeason();
    const selT = selS ? S.track(selS.trackId) : null;
    const shown = !selS ? 'Alle Saisons' : variant === 'track' ? `${selT ? (selT.name || selT.short) + ' · ' : ''}${S.label(selS)}` : S.label(selS);
    return `<span class="season-inline${variant ? ' season-inline-' + variant : ''}"><span>${escapeHtml(shown)}</span><select class="season-native" data-season-sel aria-label="Saison wählen">${opts.join('')}</select></span>`;
}
window.seasonSelHtml = seasonSelHtml;

function renderSeasonSelect() {
    document.querySelectorAll('[data-season-slot]').forEach(el => { el.innerHTML = seasonSelHtml(el.dataset.seasonSlot); });
}

function changeSeason(id) {
    window.Seasons.select(id);
    buildView();
    refreshViews({ collection: 'lapRecords' });
    renderSeasonSelect();
}

// Alle sichtbaren Bereiche neu zeichnen (Formulareingaben bleiben erhalten)
let appStarted = false;
function refreshViews(info = {}) {
    updateTagline();
    RankingUI.update();
    HistoryUI.update();
    updateDriversList();
    updateCarsList();
    RaceUI.refreshPredictions?.();
    if (currentSection === 'stats') window.StatsUI?.reload();
    if (currentSection === 'halloffame') window.HallOfFame?.render(document.getElementById('halloffame'), rawState);
    if (currentSection === 'workshop' && (!info.collection || ['cars', 'races'].includes(info.collection))) window.WorkshopUI?.render();
    if (currentSection === 'records' && info.collection === 'lapRecords') window.RecordsUI?.reload();
    if (currentSection === 'seasons' && ['seasons', 'tracks', 'races'].includes(info.collection)) window.SeasonsUI?.render();
    if (currentSection === 'setup' && ['seasons', 'tracks', 'settings'].includes(info.collection)) window.SetupUI?.render();
    if (currentSection === 'live' && ['lapRecords', 'drivers', 'cars', 'seasons'].includes(info.collection)) window.LiveUI?.refresh();
    const modal = document.getElementById('eloModal');
    if (modal && !modal.classList.contains('hidden')) renderView();
}

// Schreibvorgang absichern: Fehler werden sichtbar gemeldet statt nur in der Konsole
function persist(promise) {
    return promise.catch(err => {
        console.error('Speicherfehler:', err);
        showToast('Speichern fehlgeschlagen – Verbindung prüfen!', { icon: 'alert' });
    });
}

// --- Kopfzeile Spitzenreiter-Tagline ---
function updateTagline() {
    const taglineEl = document.getElementById('tagline');
    if (!taglineEl) return;

    const topDriver = appData.races?.length ? activeRanking('driver')[0] : null;
    taglineEl.textContent = topDriver
        ? `Kannst Du mit ${topDriver.name} mithalten?`
        : 'Neue Saison – wer legt vor?';
}

// Navigation
function initNavigation() {
    document.querySelectorAll('#seasonSubNav .sub-tab').forEach(b => b.addEventListener('click', () => showSection(b.dataset.seasonTab)));
    document.querySelectorAll('#setupSubNav .sub-tab').forEach(b => b.addEventListener('click', () => showSection(b.dataset.setup)));
    document.getElementById('addRaceBtn')?.addEventListener('click', () => { showSection('race'); window.RaceUI?.resetDateTime?.(); });   // Handeingabe ohne Livecenter
    const navButtons = document.querySelectorAll('.nav-btn');
    navButtons.forEach(button => {
        button.addEventListener('click', function () {
            if (this.dataset.open === 'livecenter') { window.Livecenter?.open(); return; }   // „Live“ springt direkt ins Livecenter
            const sectionName = this.getAttribute('data-section');
            showSection(sectionName);
        });
    });
}

let lastSetupTab = 'race-settings';
let lastSeasonTab = 'rank-drivers';
// „Saison“ fasst Ranglisten (Fahrer-/Auto-G!RP), Rennen, Rekorde und Statistik zusammen (Tristan 21.12.)
const SEASON_TABS = ['rank-drivers', 'records', 'history', 'stats', 'rank-cars'];
function showSection(sectionName) {
    // Alle Sections verstecken
    document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));

    // Default: beide Sub-Navigations ausblenden
    document.getElementById('recordSubNav')?.classList.add('hidden');
    document.getElementById('setupSubNav')?.classList.add('hidden');
    document.getElementById('seasonSubNav')?.classList.add('hidden');

    // „Saison“ fasst Rennen, Rekorde und Statistik zusammen (Handeingabe „race“ gehört zu Rennen)
    if (sectionName === 'season') sectionName = lastSeasonTab;
    if (sectionName === 'rankings') sectionName = lastSeasonTab.startsWith('rank-') ? lastSeasonTab : 'rank-drivers';
    const seasonTab = SEASON_TABS.includes(sectionName) ? sectionName : sectionName === 'race' ? 'history' : null;
    if (seasonTab) {
        lastSeasonTab = seasonTab;
        const sub = document.getElementById('seasonSubNav');
        sub.classList.remove('hidden');
        sub.querySelectorAll('.sub-tab').forEach(b => b.classList.toggle('active', b.dataset.seasonTab === seasonTab));
        if (seasonTab.startsWith('rank-')) { window.RankingUI?.setView(seasonTab === 'rank-cars' ? 'cars' : 'drivers'); sectionName = 'rankings'; }
    }

    // Mit Feature Flag "live" sind Fahrer, Fahrzeuge, Strecken, Saisons und Renneinstellungen Unterbereiche von „Setup“
    let setupTab = null;
    if (window.SetupUI?.enabled()) {
        if (sectionName === 'setup') sectionName = lastSetupTab;
        if (['tracks', 'race-settings'].includes(sectionName)) { setupTab = sectionName; window.SetupUI.setTab(sectionName === 'tracks' ? 'tracks' : 'race'); sectionName = 'setup'; }
        else if (['drivers', 'cars', 'seasons'].includes(sectionName)) setupTab = sectionName;
        if (setupTab) lastSetupTab = setupTab;
    } else if (['tracks', 'race-settings'].includes(sectionName)) {
        sectionName = 'rankings';
    }

    const section = document.getElementById(sectionName);
    if (section) section.classList.add('active');

    const button = document.querySelector(`.nav-btn[data-section="${setupTab ? 'setup' : seasonTab ? 'season' : sectionName}"]`);
    if (button) button.classList.add('active');
    if (setupTab) {
        const sub = document.getElementById('setupSubNav');
        sub.classList.remove('hidden');
        sub.querySelectorAll('.sub-tab').forEach(b => b.classList.toggle('active', b.dataset.setup === setupTab));
    }

    currentSection = sectionName;

    if (sectionName === 'rankings') {
        RankingUI.update();
    } else if (sectionName === 'history') {
        HistoryUI.update();
    } else if (sectionName === 'race') {
        // Neue Rennen gehören immer zur aktuellen Saison
        if (window.Seasons.selectedId() !== window.Seasons.current().id) {
            changeSeason(window.Seasons.current().id);
            showToast(`Ansicht auf ${window.Seasons.label(window.Seasons.current())} umgestellt`);
        }
        RaceUI.updateForm();
    } else if (sectionName === 'live') {
        window.LiveUI?.render();
    } else if (sectionName === 'seasons') {
        window.SeasonsUI?.render();
    } else if (sectionName === 'setup') {
        window.SetupUI?.render();
    } else if (sectionName === 'halloffame') {
        window.HallOfFame?.render(document.getElementById('halloffame'), rawState);
    } else if (sectionName === 'workshop') {
        window.WorkshopUI?.render();
    } else if (sectionName === 'stats') {
        window.StatsUI?.reload();
    } else if (sectionName==='records'){
        if(window.RecordsUI?.reload) window.RecordsUI.reload();
    }
}

// Fahrer Management
function initDriverManagement() {
    const addBtn = document.getElementById('addDriverBtn');
    const input = document.getElementById('newDriverName');

    addBtn.addEventListener('click', addDriver);
    // Mit Feature „live“ (Setup): „+ Neuer Fahrer“ öffnet den Bearbeiten-Dialog zum Anlegen
    document.getElementById('newDriverBtn')?.addEventListener('click', () => window.SetupUI?.editDriver(null));
    input.addEventListener('keypress', function (e) {
        if (e.key === 'Enter') {
            addDriver();
        }
    });
}

function addDriver() {
    const input = document.getElementById('newDriverName');
    const name = input.value.trim();

    if (!name) {
        showToast('Bitte einen Namen eingeben!');
        return;
    }

    if (appData.drivers.some(d => d.name.toLowerCase() === name.toLowerCase())) {
        showToast('Fahrer existiert bereits!');
        return;
    }

    const driver = { id: Date.now(), name, elo: 1000, races: 0, wins: 0, totalRounds: 0 };
    appData.drivers.push(driver);

    input.value = '';
    persist(window.Storage.addDriver(driver));
    updateDriversList();
    RaceUI.updateForm();
}

// Mit Feature „live“ wird über den +-Button im Dialog angelegt, sonst über das Eingabefeld oben
function toggleAddUI(box, plus) {
    const setup = !!window.SetupUI?.enabled();
    document.getElementById(box)?.classList.toggle('hidden', setup);
    document.getElementById(plus)?.classList.toggle('hidden', !setup);
}

// Fahrer/Fahrzeuge mit Rennen werden archiviert statt gelöscht, damit die Historie vollständig bleibt.
// Archivierte erscheinen nicht mehr in Rangliste, Rennformular und Auto-Setup.
function hasRaces(field, id) {
    return (appData.allRaces || appData.races).some(r => (r.results || []).some(res => res[field] === id));
}

function deleteDriver(id) {
    if (hasRaces('driverId', id)) {
        showToast('Fahrer hat bereits Rennen – bitte archivieren statt löschen');
        return;
    }
    if (!confirm('Fahrer wirklich löschen?')) return;
    appData.drivers = appData.drivers.filter(d => d.id !== id);
    persist(window.Storage.deleteDriver(id));
    updateDriversList();
    RaceUI.updateForm();
}

function toggleArchiveDriver(id) {
    const d = appData.drivers.find(x => x.id === id);
    if (!d) return;
    d.archived = !d.archived;
    persist(window.Storage.updateDriverFields(id, { archived: d.archived }));
    updateDriversList();
    RankingUI.update();
    RaceUI.updateForm();
}

function updateDriversList() {
    const list = document.getElementById('driversList');
    if (!list) return;
    toggleAddUI('driverAddBox', 'newDriverBtn');

    if (appData.drivers.length === 0) {
        list.innerHTML = '<p style="text-align: center; color:var(--text-muted);">Noch keine Fahrer hinzugefügt.</p>';
        return;
    }

    const setup = !!window.SetupUI?.enabled();
    // Filter „Nur aktive“ (aktiv-Haken gesetzt, nicht archiviert) / „Alle“, Auswahl bleibt pro Gerät
    const filter = document.getElementById('driverFilter');
    if (filter && !filter._bound) {
        try { filter.value = localStorage.getItem('grp.driverFilter') || 'active'; } catch (e) {}
        filter.addEventListener('change', () => { try { localStorage.setItem('grp.driverFilter', filter.value); } catch (e) {} updateDriversList(); });
        filter._bound = true;
    }
    // Freitextsuche (Name oder gesprochener Name); beim Suchen werden alle Fahrer durchsucht, auch inaktive
    const search = document.getElementById('driverSearch');
    if (search && !search._bound) { search.addEventListener('input', () => updateDriversList()); search._bound = true; }
    const norm = s => String(s || '').toLocaleLowerCase('de').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const q = norm(search?.value.trim());
    const onlyActive = (filter?.value || 'active') === 'active';
    const shown = q ? appData.drivers.filter(d => norm(d.name).includes(q) || norm(d.voiceText).includes(q) || norm(d.voiceTextLeni).includes(q))
      : onlyActive ? appData.drivers.filter(d => !d.archived && !d.hideFromRanking) : appData.drivers;
    if (shown.length === 0 && q) {
        list.innerHTML = '<p style="text-align: center; color:var(--text-muted);">Kein Fahrer gefunden.</p>';
        return;
    }
    if (shown.length === 0) {
        list.innerHTML = '<p style="text-align: center; color:var(--text-muted);">Keine aktiven Fahrer – Filter auf „Alle“ stellen.</p>';
        return;
    }
    const sortedDrivers=[...shown].sort((a,b)=>(!!a.archived-!!b.archived)||a.name.localeCompare(b.name,'de',{sensitivity:'base'}));
    list.innerHTML = sortedDrivers.map(driver => `
        <div class="list-item${driver.archived?' archived':''}" data-id="${driver.id}">
            <div>
                <strong>${escapeHtml(driver.name)}</strong>${driver.archived?' <span class="status-inactive">archiviert</span>':''}${setup?' '+window.SetupUI.controllerChip(driver.preferredController,{small:true}):''}
                <div style="font-size: 0.9em; color:var(--text-muted);">
                    ${driver.races||0} Rennen · ${driver.wins||0} Siege · ${driver.totalRounds||0} Rd.${driver.practiceLaps?` <span class="muted">+ ${driver.practiceLaps} Rd. Training/Quali</span>`:''}${setup&&window.Voice?.listText(driver)?` · <span class="spoken-name" title="Gesprochener Name">${window.Helpers.icon('speech')}${escapeHtml(window.Voice.listText(driver))}</span>`:''}
                </div>
            </div>
            <div style="display: flex; align-items: center; gap:8px;">
                ${window.isAdmin && !driver.archived?`<label style="display:flex;align-items:center;gap:4px;font-size:12px;">
                    <input type="checkbox" class="toggle-hide" data-id="${driver.id}" ${driver.hideFromRanking?'' :'checked'}>
                    aktiv
                </label>`:''}
                <span class="elo-score">${driver.elo}</span>
                ${setup?`<button class="btn edit-driver" data-id="${driver.id}">Bearbeiten</button>`:''}
                ${hasRaces('driverId', driver.id)
                  ? `<button class="btn archive-driver" data-id="${driver.id}">${driver.archived?'Reaktivieren':'Archivieren'}</button>`
                  : `<button class="btn btn-danger delete-driver" data-id="${driver.id}">Löschen</button>`}
            </div>
        </div>
    `).join('');

    // Event-Delegation nur einmal binden
    if (!list._delegationBound) {
        list.addEventListener('click', (e) => {
            const id = parseInt(e.target.dataset.id, 10);
            if (e.target.classList.contains('delete-driver')) deleteDriver(id);
            if (e.target.classList.contains('archive-driver')) toggleArchiveDriver(id);
            if (e.target.classList.contains('edit-driver')) window.SetupUI?.editDriver(id);
        });
        list.addEventListener('change',(e)=>{
            if(e.target.classList.contains('toggle-hide')){
               const id=parseInt(e.target.dataset.id,10);
               const driver=appData.drivers.find(d=>d.id===id);
               if(driver){driver.hideFromRanking=!e.target.checked;persist(window.Storage.updateDriverFields(id,{hideFromRanking:driver.hideFromRanking}));RankingUI.update();}
            }
        });
        list._delegationBound = true;
    }
}

// Fahrzeug Management
function initCarManagement() {
    const addBtn = document.getElementById('addCarBtn');
    const input = document.getElementById('newCarName');

    addBtn.addEventListener('click', addCar);
    document.getElementById('newCarBtn')?.addEventListener('click', () => window.SetupUI?.editCar(null));
    input.addEventListener('keypress', function (e) {
        if (e.key === 'Enter') {
            addCar();
        }
    });
}

function addCar() {
    const input = document.getElementById('newCarName');
    const name = input.value.trim();

    if (!name) {
        showToast('Bitte einen Namen eingeben!');
        return;
    }

    if (appData.cars.some(c => c.name.toLowerCase() === name.toLowerCase())) {
        showToast('Fahrzeug existiert bereits!');
        return;
    }

    const car = { id: Date.now(), name, elo: 1000, races: 0, wins: 0, totalRounds: 0, hideFromRanking: false };
    appData.cars.push(car);

    input.value = '';
    persist(window.Storage.addCar(car));
    updateCarsList();
    RaceUI.updateForm();
}

function deleteCar(id) {
    if (hasRaces('carId', id)) {
        showToast('Fahrzeug hat bereits Rennen – bitte archivieren statt löschen');
        return;
    }
    if (!confirm('Fahrzeug wirklich löschen?')) return;
    appData.cars = appData.cars.filter(c => c.id !== id);
    persist(window.Storage.deleteCar(id));
    updateCarsList();
    RaceUI.updateForm();
}

function toggleArchiveCar(id) {
    const c = appData.cars.find(x => x.id === id);
    if (!c) return;
    c.archived = !c.archived;
    persist(window.Storage.updateCarFields(id, { archived: c.archived }));
    updateCarsList();
    RankingUI.update();
    RaceUI.updateForm();
}

const carDamageFilter = new Set();   // Setup → Fahrzeuge: Schadens-Filter (mehrere Kategorien, leer = Alle, ODER-verknüpft)
function updateCarsList() {
    const list = document.getElementById('carsList');
    if (!list) return;
    toggleAddUI('carAddBox', 'carTools');

    if (appData.cars.length === 0) {
        list.innerHTML = '<p style="text-align: center; color:var(--text-muted);">Noch keine Fahrzeuge hinzugefügt.</p>';
        return;
    }

    const setup = !!window.SetupUI?.enabled();
    const D = window.Damage;
    // Schadens-Filter (nur im Setup): Alle / Licht / Motor / Sensor – zeigt Fahrzeuge mit offenen Schäden dieser Kategorie
    const tools = document.getElementById('carTools');
    if (setup && D && tools && !tools.querySelector('.dmg-filter')) {
        tools.insertAdjacentHTML('beforeend', `<div class="dmg-filter" role="group" aria-label="Schäden filtern">
            ${[['all', 'Alle'], ...Object.values(D.CATEGORIES).map(c => [c.key, c.label])].map(([k, l]) => `<button type="button" class="dmg-chip${k === 'all' ? '' : ' cat-' + k}" data-dmgcat="${k}">${l}</button>`).join('')}
        </div>`);
        tools.querySelector('.dmg-filter').addEventListener('click', e => {
            const b = e.target.closest('[data-dmgcat]'); if (!b) return;
            const k = b.dataset.dmgcat;
            if (k === 'all') carDamageFilter.clear();
            else if (carDamageFilter.has(k)) carDamageFilter.delete(k);
            else carDamageFilter.add(k);
            updateCarsList();
        });
    }
    tools?.querySelectorAll('[data-dmgcat]').forEach(b => {
        const k = b.dataset.dmgcat;
        const n = k === 'all' ? 0 : appData.cars.filter(c => D.openDamages(c).some(d => d.category === k)).length;
        const on = k === 'all' ? !carDamageFilter.size : carDamageFilter.has(k);
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
        b.classList.toggle('crit', k !== 'all' && appData.cars.some(c => D.openDamages(c).some(d => d.category === k && d.critical)));
        b.innerHTML = `${escapeHtml(k === 'all' ? 'Alle' : D.categoryLabel(k))}${n ? ` <span class="dmg-chip-n">${n}</span>` : ''}`;
    });
    const filt = setup && D ? [...carDamageFilter] : [];
    const shownCars = !filt.length ? appData.cars : appData.cars.filter(c => filt.some(k => D.hasOpenCategory(c, k)));
    if (!shownCars.length) {
        list.innerHTML = `<p style="text-align: center; color:var(--text-muted);">Keine Fahrzeuge mit offenem Schaden (${escapeHtml(filt.map(D.categoryLabel).join(' / '))}).</p>`;
        return;
    }
    // Badges: offene Schäden je Kategorie (kritisch rot, Licht gelb), „gesperrt“ bei offenem Motor-/Sensorschaden
    const dmgBadges = car => {
        if (!D) return '';
        const open = D.openDamages(car);
        if (!open.length) return '';
        const byCat = {};
        open.forEach(d => { byCat[d.category] = (byCat[d.category] || 0) + 1; });
        return ' ' + Object.entries(byCat).map(([cat, n]) => {
            const crit = open.some(d => d.category === cat && d.critical);   // Sonstige: je Eintrag
            const title = open.filter(d => d.category === cat).map(D.entryLabel).join(', ');
            return `<span class="dmg-badge ${crit ? 'crit' : 'warn'}" title="${escapeHtml(title)}">${window.Helpers.icon('alert')}${escapeHtml(D.categoryLabel(cat))}${n > 1 ? ' ×' + n : ''}</span>`;
        }).join(' ');
    };
    // „aktiv“ bleibt unabhängig von der Sperre (nur Verlosung/Rangliste) – Hinweis, wenn das Auto wegen Schaden gesperrt ist
    const lockHint = car => (D?.isLocked(car) ? '<span class="dmg-lock-hint" title="Offener kritischer Schaden – im Livecenter und bei der Auslosung nicht wählbar, bis repariert">gesperrt wegen Schaden</span>' : '')
        + (car.practiceOnly ? '<span class="practice-only-hint" title="Im Livecenter nur im Freien Training wählbar, nicht in Qualifying, Rennen und Auslosung fürs Rennen">nur Training</span>' : '');
    const sortedCars=[...shownCars].sort((a,b)=>(!!a.archived-!!b.archived)||a.name.localeCompare(b.name,'de',{sensitivity:'base'}));
    list.innerHTML = sortedCars.map(car => `
        <div class="list-item${car.archived?' archived':''}" data-id="${car.id}">
            <div class="car-row-main">
                <span class="rank-car-thumb">${window.RankingUI?.carImg ? window.RankingUI.carImg(car, 'rank-car-img') : ''}</span>
                <div class="car-row-txt">
                <strong>${escapeHtml(car.name)}</strong>${car.archived?' <span class="status-inactive">archiviert</span>':''}${dmgBadges(car)}
                <div style="font-size: 0.9em; color:var(--text-muted);">
                    ${car.races||0} Rennen · ${car.wins||0} Siege · ${car.totalRounds||0} Rd.${setup&&car.tuning?' · '+window.SetupUI.tuningLabel(car):''}
                </div>
                </div>
            </div>
            <div style="display: flex; align-items: center; gap:8px;">
                ${window.isAdmin && !car.archived?`<label style="display:flex;align-items:center;gap:4px;font-size:12px;">
                    <input type="checkbox" class="toggle-hide" data-id="${car.id}" ${car.hideFromRanking?'' :'checked'}>
                    aktiv
                </label>${lockHint(car)}`:lockHint(car)}
                <span class="elo-score">${car.elo}</span>
                ${setup?`<button class="btn edit-car" data-id="${car.id}">Bearbeiten</button>`:''}
                ${hasRaces('carId', car.id)
                  ? (car.archived ? `<button class="btn archive-car" data-id="${car.id}">Reaktivieren</button>` : '')
                  : `<button class="btn btn-danger delete-car" data-id="${car.id}">Löschen</button>`}
            </div>
        </div>
    `).join('');
    window.RankingUI?.fillCarImgs?.(list);

    if (!list._delegationBound) {
        list.addEventListener('click', (e) => {
            const id = parseInt(e.target.dataset.id, 10);
            if (e.target.classList.contains('delete-car')) deleteCar(id);
            if (e.target.classList.contains('archive-car')) toggleArchiveCar(id);
            if (e.target.classList.contains('edit-car')) window.SetupUI?.editCar(id);
        });
        list.addEventListener('change',(e)=>{
            if(e.target.classList.contains('toggle-hide')){
               const id=parseInt(e.target.dataset.id,10);
               const car=appData.cars.find(c=>c.id===id);
               if(car){car.hideFromRanking=!e.target.checked;persist(window.Storage.updateCarFields(id,{hideFromRanking:car.hideFromRanking}));RankingUI.update();}
            }
        });
        list._delegationBound = true;
    }
}

// Auth UI Handling
function updateAuthUI() {
    const admin = window.isAdmin;
    // Nav-Buttons
    // data-feature: nur sichtbar, wenn das Feature Flag auf diesem Gerät an ist
    document.querySelectorAll('.admin-only').forEach(btn => {
        const f = btn.dataset.feature;
        const hf = btn.dataset.hideFeature;   // mit diesem Flag unter „Setup“ einsortiert
        btn.style.display = admin && (!f || window.Helpers.feature(f)) && !(hf && window.Helpers.feature(hf)) ? '' : 'none';
    });

    const authBtn = document.getElementById('authBtn');
    if (authBtn) authBtn.textContent = admin ? 'Logout' : 'Login';

    // Wenn aktueller Tab admin-only und kein Admin → Rankings zeigen
    const activeBtn = document.querySelector('.nav-btn.active');
    if (!admin && activeBtn && activeBtn.classList.contains('admin-only')) {
        showSection('rankings');
    }
}

// Auth-Event Listener (nach Login als Admin: Werte einmal prüfen/reparieren)
document.addEventListener('auth-changed', () => { updateAuthUI(); if (appStarted) { updateDriversList(); updateCarsList(); if (currentSection === 'workshop') window.WorkshopUI?.render(); } if (window.isAdmin) window.Sync?.schedule(); });

// Auth-Button Click
document.addEventListener('DOMContentLoaded', () => {
    const authBtn = document.getElementById('authBtn');
    if (authBtn) {
        const modal = document.getElementById('loginModal');
        const emailInput = document.getElementById('loginEmail');
        const pwInput    = document.getElementById('loginPassword');
        const submitBtn  = document.getElementById('loginSubmitBtn');
        const cancelBtn  = document.getElementById('loginCancelBtn');

        function openModal() {
            emailInput.value = '';
            pwInput.value = '';
            modal.classList.remove('hidden');
            emailInput.focus();
        }
        function closeModal() { modal.classList.add('hidden'); }

        authBtn.addEventListener('click', () => {
            if (window.isAdmin) {
                window.logout();
            } else {
                openModal();
            }
        });

        cancelBtn.addEventListener('click', closeModal);
        submitBtn.addEventListener('click', () => {
            const mail = emailInput.value.trim();
            const pw   = pwInput.value;
            if (!mail || !pw) { showToast('Bitte E-Mail und Passwort eingeben'); return; }
            window.login(mail, pw)
                .then(closeModal)
                .catch(err => showToast('Login fehlgeschlagen: '+err.message));
        });
    }

    // Close GRP modal
    document.getElementById('eloModalClose')?.addEventListener('click',()=>{
        document.getElementById('eloModal')?.classList.add('hidden');
    });
  
    // Neuberechnung: siehe race.js / elo.js
});

// App Initialisierung
async function init() {
    try {
        await loadData();
        updateAuthUI();
        updateTagline();
        const v = document.getElementById('appVersion');
        if (v && window.APP_VERSION) v.textContent = window.APP_VERSION_LABEL || window.APP_VERSION;
        // © 2025–<aktuelles Jahr>
        const year = new Date().getFullYear();
        const cy = document.getElementById('copyrightYear');
        if (cy && year > 2025) cy.textContent = `–${year}`;
        showSection('rankings');
        initNavigation();
        document.addEventListener('change', e => { if (e.target.matches?.('[data-season-sel]')) changeSeason(e.target.value); });
        initDriverManagement();
        initCarManagement();
        appStarted = true;
        updateDriversList();
        updateCarsList();
        RaceUI.updateForm();
        console.log('App erfolgreich initialisiert');
    } catch (error) {
        console.error('Fehler bei der Initialisierung:', error);
        showToast('Fehler beim Starten der App. Bitte Seite neu laden.');
    }
}

// App starten, wenn DOM geladen
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => init());
} else {
    init();
}

// ————————————————————————————————————
// Funktionen global verfügbar machen (wegen Inline-HTML-Handlers)
// ————————————————————————————————————
window.updateTagline = updateTagline; 