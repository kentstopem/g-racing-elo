(function(){
  // gespeichert als JJJJ-MM-TT, angezeigt als TT.MM.JJJJ
  const deDate=d=>{const m=/^(\d{4})-(\d{2})-(\d{2})/.exec(d||'');return m?`${m[3]}.${m[2]}.${m[1]}`:(d||'');};
  const db=firebase.firestore();
  const RECORD_COLL='lapRecords';
  let currentMode='all';
  let filt={}; // Filter { driver, car } (Tristan 22.12.) // 'all' | 'driver' | 'car' – Schalter wie in der Livecenter-Rekordübersicht (Tristan 07.12.)

  const viewDiv=document.getElementById('recordsView');
  const formDiv=document.getElementById('recordForm');

  // Rekorde kommen per Live-Listener aus appData.lapRecords (siehe app.js/storage.js)
  function renderView(){
    if(!viewDiv) return;
    const all=window.recordsInView?.()||window.appData.lapRecords||[];
    const t=window.Seasons?.track?.(window.Seasons?.viewTrackId?.());
    const sel=window.seasonSelHtml?.('track')||'';
    const title='Rekorde'+(!sel&&t?.name?` · ${t.name}`:'');
    viewDiv.innerHTML=window.Livecenter?.recordsView?.(all,currentMode,title,filt)||'';
    // Saison-/Streckenauswahl direkt im Titel (Tristan 22.12.)
    if(sel) viewDiv.querySelector('.lc-pick-head b')?.insertAdjacentHTML('beforeend',`<span class="season-sep">·</span>${sel}`);
  }

  function renderForm(){
    if(!formDiv) return;
    formDiv.innerHTML=`
      <div class="form-group"><label>Fahrer:</label><select id="recDriverSel"></select></div>
      <div class="form-group"><label>Fahrzeug:</label><select id="recCarSel"></select></div>
      <div class="form-group"><label>Bestzeit (Sekunden):</label><input type="number" id="recTime" step="0.001" min="0"></div>
      <div class="form-group"><label>Datum:</label><input type="date" id="recDate"></div>
      <button class="btn btn-primary" id="saveRecordBtn">Speichern</button>`;
    fillDropdowns();
    document.getElementById('saveRecordBtn')?.addEventListener('click',saveRecord);
  }

  function fillDropdowns(){
    const carSel=document.getElementById('recCarSel');
    const drvSel=document.getElementById('recDriverSel');
    if(carSel) carSel.innerHTML='<option value="">— wählen —</option>'+[...window.appData.cars].sort((a,b)=>a.name.localeCompare(b.name)).map(c=>`<option value="${c.id}">${c.name}</option>`).join('');
    if(drvSel) drvSel.innerHTML='<option value="">— wählen —</option>'+[...window.appData.drivers].sort((a,b)=>a.name.localeCompare(b.name)).map(d=>`<option value="${d.id}">${d.name}</option>`).join('');
  }

  // Rekord speichern bzw. verbessern (auch von der Live-Zeitnahme genutzt).
  // Rekorde gelten pro Strecke: Strecke ergibt sich aus der Saison des Datums.
  // Rückgabe: 'new' | 'improved' | 'slower'
  async function persistRecord({carId,driverId,time,date}){
    const S=window.Seasons;
    const trackId=S.seasonAt(new Date(`${date}T12:00:00`).getTime()).trackId??null;
    const col=db.collection(RECORD_COLL);
    const snap=await col.where('driverId','==',driverId).where('carId','==',carId).get();
    const existing=snap.docs.find(d=>S.trackOfRecord(d.data())===trackId);
    const data={carId,driverId,time,date,trackId,createdAt:firebase.firestore.FieldValue.serverTimestamp()};
    if(existing){
      if(time>=existing.data().time) return 'slower';
      await existing.ref.set(data);
      return 'improved';
    }
    await col.add(data);
    return 'new';
  }

  async function saveRecord(){
    if(!window.isAdmin){window.Helpers.showToast('Nur Admin');return;}
    const carId=+document.getElementById('recCarSel')?.value;
    const driverId=+document.getElementById('recDriverSel')?.value;
    const time=parseFloat(document.getElementById('recTime').value);
    const date=document.getElementById('recDate').value;
    if(!(carId&&driverId&&time>0&&date)){window.Helpers.showToast('Alle Felder ausfüllen');return;}

    const res=await persistRecord({carId,driverId,time,date});
    window.Helpers.showToast(res==='new'?'Rekord gespeichert':res==='improved'?'Rekord verbessert!':'Langsamer als aktueller Rekord');
    // Anzeige aktualisiert der Live-Listener
  }

  // Nur Ansicht aktualisieren (Formulareingaben bleiben erhalten)
  function reload(){
    if(formDiv && !document.getElementById('saveRecordBtn')) renderForm();
    renderView();
  }

  const visible=()=>!!viewDiv&&viewDiv.offsetParent!==null;
  const idOf=v=>(v===''||isNaN(+v))?v:+v;

  function init(){
    viewDiv?.addEventListener('click',e=>{
      const seg=e.target.closest('[data-act=pageRecKind]');
      if(seg){ currentMode=window.Livecenter.recordsAction(seg,currentMode,filt); renderView(); return; }
      const tile=e.target.closest('.lc-rl-slot'); if(!tile) return;
      if(currentMode==='car'&&!filt.driver&&!filt.car) window.openEloModal?.('car',idOf(tile.dataset.car));
      else window.openEloModal?.('driver',idOf(tile.dataset.driver));
    });
    // Fahrzeugbilder laden nach und nach → Ansicht neu zeichnen
    let raf=0;
    window.addEventListener('grp:carimg',()=>{ if(visible()&&!raf) raf=requestAnimationFrame(()=>{raf=0;renderView();}); });
    renderForm();
    reload();
  }

  document.addEventListener('DOMContentLoaded',init);

  window.RecordsUI={ reload, persistRecord };
})(); 