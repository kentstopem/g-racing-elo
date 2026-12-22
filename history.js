(function(){
  const { tsForRace, showToast, escapeHtml: esc } = window.Helpers;

  // Filter wie bei den Rekorden (Tristan 22.12.): je ein Fahrer und/oder ein Auto, Auswahl als Kachel-Galerie
  const filt={ driver:null, car:null, pick:null };

  // Fahrer + Auto ⇒ genau diese Paarung; sonst nur Fahrer bzw. nur Auto
  function matchesFilter(r, f=filt){
    const d=f.driver, c=f.car;
    if(d==null&&c==null) return true;
    return r.results.some(res=>(d==null||res.driverId===d)&&(c==null||res.carId===c));
  }

  const nameOf=(set,id)=>(window.appData[set].find(x=>x.id===id)?.name)??'?';

  function renderFilter(){
    const box=document.getElementById('historyFilters'); if(!box) return;
    const field=(which,label,cur)=>`<span class="lc-rec-filter ${cur!=null?'on':''}"><button class="lc-rec-field" data-hf-pick="${which}">${esc(cur!=null?nameOf(which==='driver'?'drivers':'cars',cur):label)}</button>${cur!=null?`<button class="lc-rec-x" data-hf-clear="${which}" aria-label="Filter entfernen">✕</button>`:''}</span>`;
    let pick='';
    if(filt.pick){
      const isDrv=filt.pick==='driver', cur=isDrv?filt.driver:filt.car;
      const races=window.appData.races;
      const ids=[...new Set(races.flatMap(r=>r.results.map(x=>isDrv?x.driverId:x.carId)).filter(x=>x!=null))];
      const items=ids.map(id=>[id,nameOf(isDrv?'drivers':'cars',id)]).sort((a,b)=>a[1].localeCompare(b[1],'de'));
      const other=isDrv?{driver:null,car:filt.car}:{driver:filt.driver,car:null};
      const tile=([id,n])=>{
        const f=isDrv?{...other,driver:id}:{...other,car:id};
        const mine=races.filter(r=>matchesFilter(r,f));
        const wins=mine.filter(r=>r.results.some(x=>x.position===1&&(f.driver==null||x.driverId===f.driver)&&(f.car==null||x.carId===f.car))).length;
        const stats=mine.length?`${mine.length} Rennen<br>${wins} Sieg${wins===1?'':'e'}`:'kein Rennen in dieser Auswahl';
        return `<button class="lc-pick-car ${isDrv?'lc-pick-drv':''} ${cur===id?'on':''}" data-hf-set="${filt.pick}" data-hf-id="${id}" ${mine.length?'':'disabled'}>
          ${isDrv?'':`<span class="lc-pick-img">${window.RankingUI?window.RankingUI.carImg({id},'lc-hf-img'):''}</span>`}
          <span class="lc-pick-name">${esc(n)}</span>
          <span class="lc-pick-stats">${stats}</span>
        </button>`;
      };
      pick=`<div class="lc-pick-back lc-rec-pickback" data-hf-close="1"></div>
        <div class="lc-pick lc-rec-pick" role="dialog" aria-label="${isDrv?'Fahrer':'Auto'} wählen">
          <div class="lc-pick-head"><b>${isDrv?'Fahrer':'Auto'} wählen</b>
            ${cur!=null?`<button class="lc-btn lc-ghost" data-hf-clear="${filt.pick}">${isDrv?'Alle Fahrer':'Alle Autos'}</button>`:''}
            <button class="lc-btn lc-ghost" data-hf-close="1">Schließen</button></div>
          <div class="lc-pick-grid ${isDrv?'lc-pick-grid-drv':''}">${items.map(tile).join('')}</div>
        </div>`;
    }
    box.innerHTML=`<div class="lc-rec-filters">${field('driver','Alle Fahrer',filt.driver)}${field('car','Alle Autos',filt.car)}</div>${pick}`;
    if(filt.pick) window.RankingUI?.fillCarImgs(box);
  }

  // ▼ Öffentliche Funktion: Liste neu zeichnen
  function updateHistory(){
    const historyContainer = document.getElementById('raceHistory');
    if(!historyContainer) return;

    if(window.appData.races.length===0){
      historyContainer.innerHTML='<p style="text-align:center;color:var(--text-muted);">Noch keine Rennen gefahren.</p>';
      return;
    }

    // Renn-Nummern (#1 = ältestes Rennen)
    const asc=[...window.appData.races].sort((a,b)=>tsForRace(a)-tsForRace(b));
    const raceNumberMap=new Map();
    asc.forEach((r,idx)=>raceNumberMap.set(r.id,idx+1));

    renderFilter();
    if(!window.appData.races.some(r=>matchesFilter(r))){
      historyContainer.innerHTML='<p style="text-align:center;color:var(--text-muted);">Keine Rennen für diese Auswahl.</p>';
      return;
    }
    historyContainer.innerHTML=[...window.appData.races]
      .sort((a,b)=>tsForRace(b)-tsForRace(a)) // neueste zuerst
      .filter(r=>matchesFilter(r))
      .map(race=>{
          const header=`<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;">
              <div class="race-date">#${raceNumberMap.get(race.id)} · ${window.Helpers.icon('calendar')}${race.date} – ${race.time||''} – ${race.rounds} Rd.</div>
              <span style="display:flex;gap:8px;align-items:center;">${window.isAdmin?`<button class="btn btn-danger btn-small" onclick="event.stopPropagation();deleteRace(${race.id})">Löschen</button>`:''}${race.details?'<span class="race-next" aria-hidden="true"></span>':''}</span>
          </div>`;

          const sortedRes=[...race.results].sort((a,b)=>a.position-b.position);
          const rows=sortedRes.map(res=>{
              const drvChange=(res.driverEloChange!==undefined)?res.driverEloChange:res.eloChange;
              const carChange=(res.carEloChange!==undefined)?res.carEloChange:drvChange;
              const drvColor=drvChange>=0?'elo-up':'elo-down';
              const carColor=carChange>=0?'elo-up':'elo-down';
              // Fahrer + Fahrzeug bilden ein Paar (eigener tbody); Trennlinie nur zwischen den Paaren
              return `<tbody class="pair">
                      <tr class="pair-driver">
                        <td class="pos" rowspan="2">${res.position}.</td>
                        <td class="img" rowspan="2">${res.carId!=null&&window.RankingUI?window.RankingUI.carImg({id:res.carId},'race-car-img'):''}</td>
                        <td class="who"><strong>${esc((window.appData.drivers.find(d=>d.id===res.driverId)?.name)??res.driverName)}</strong></td>
                        <td class="pts"><span class="old">${res.oldDriverElo} → </span><span class="${drvColor}">${res.newDriverElo} (${drvChange>=0?'+':''}${drvChange})</span></td>
                      </tr>
                      <tr class="pair-car">
                        <td class="who">${esc((window.appData.cars.find(c=>c.id===res.carId)?.name)??res.carName)}</td>
                        <td class="pts"><span class="old">${res.oldCarElo} → </span><span class="${carColor}">${res.newCarElo} (${carChange>=0?'+':''}${carChange})</span></td>
                      </tr>
                    </tbody>`;
          }).join('');
          // Mit Renndetails (Livecenter): ganze Karte antippbar
          const click=race.details?` is-clickable" role="button" tabindex="0" onclick="window.Livecenter?.openDetails(${race.id})" onkeydown="if(event.key==='Enter')this.click()`:'';
          return `<div class="race-history-item${click}"><table class="race-table"><tbody>${header}</tbody></table><table class="race-table">${rows}</table></div>`;
      }).join('');
      window.RankingUI?.fillCarImgs(historyContainer);
  }

  // ▼ Filter: Felder + Kachel-Auswahl
  function initFilter(){
      const box=document.getElementById('historyFilters'); if(!box) return;
      box.addEventListener('click',e=>{
          const b=e.target.closest('[data-hf-pick],[data-hf-clear],[data-hf-set],[data-hf-close]'); if(!b||b.disabled) return;
          const d=b.dataset, before=`${filt.driver}|${filt.car}`;
          if(d.hfClose) filt.pick=null;
          else if(d.hfPick) filt.pick=d.hfPick;
          else if(d.hfSet){ filt[d.hfSet]=+d.hfId; filt.pick=null; }
          else if(d.hfClear){ filt[d.hfClear]=null; filt.pick=null; }
          renderFilter();
          if(`${filt.driver}|${filt.car}`!==before) updateHistory();
      });
      renderFilter();
  }

  function init(){
     initFilter();
     // Erstmaliges Rendering, falls History-Tab Default ist
     if(document.getElementById('history').classList.contains('active')){
        updateHistory();
     }
  }

  window.HistoryUI={ init, update:updateHistory };
  // automatisch initialisieren, wenn DOM fertig
  document.addEventListener('DOMContentLoaded', init);
})(); 