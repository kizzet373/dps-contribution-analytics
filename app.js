'use strict';
const $ = s => document.querySelector(s);
const isShared = document.body.dataset.mode === 'shared';
const isPublic = isShared || document.body.dataset.mode === 'public';
const state = { explorerViews: new Map(), damageMode:'active', entries: [], total: 0, session: null, manifest: null, lastCheck: 0, failures: 0, filter: '', outcome: 'all', model: 'all', quality: 'all', scope: 'all', kind: 'all', report: null, timer: null, hierarchy: null, includeSynthetic: false };
const number = n => new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(n);
const date = s => s ? new Date(s).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Date unknown';
const duration = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) { if (key === 'class') node.className = value; else if(key==='style') node.style.cssText=value; else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value); else if (key === 'text') node.textContent = value; else if (value !== undefined && value !== false) node.setAttribute(key, value === true ? '' : value); }
  for (const child of children.flat(Infinity)) if (child !== undefined && child !== null) node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return node;
}
const button = (text, action, className = '') => el('button', { type: 'button', class: className, onClick: async event => { const b = event.currentTarget; b.disabled = true; try { await action(); } catch (e) { toast(e.message); } finally { b.disabled = false; } } }, text);
const encounterKind = e => EncounterHierarchy.fightKind(e);
const encounterScope = e => e.details?.scope || 'unknown';
const encounterLabel = e => `${encounterScope(e)} · ${encounterKind(e) === 'boss' ? 'boss encounter' : 'combat encounter'}`;
const badge = outcome => el('span', { class: 'badge ' + outcome }, outcome.toUpperCase());
function toast(message) { $('#toast').textContent = message; $('#toast').hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(() => { $('#toast').hidden = true; }, 7000); }
function modal(title, ...content) { $('#modal').classList.remove('character-modal'); $('#modal-title').textContent = title; $('#modal-content').replaceChildren(...content); if (!$('#modal').open) $('#modal').showModal(); }
$('#close-modal').onclick = () => $('#modal').close();
async function api(path, data) {
  const response = await fetch('./api/' + path, { cache: 'no-store', ...(data !== undefined ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-FCR-CSRF': state.session.csrf }, body: JSON.stringify(data) } : {}) });
  const value = await response.json(); if (!response.ok) throw new Error(value.error?.message || 'Request failed'); return value;
}
const digest = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('');
async function verifiedJson(path, expectedHash) {
  if (!/^(?:catalog\/[a-f0-9]{64}\/page-\d+\.json|data\/encounters\/\d{4}\/\d{2}\/[a-f0-9]{64}\/[a-f0-9]{64}\.json)$/.test(path)) throw new Error('Invalid catalog path');
  const response = await fetch('./' + path, { cache: 'no-cache' }); if (!response.ok) throw new Error('Report is still propagating. Your previous view has been kept.');
  const bytes = await response.arrayBuffer(); if (await digest(bytes) !== expectedHash) throw new Error('Report integrity check failed. Your previous view has been kept.');
  return JSON.parse(new TextDecoder().decode(bytes));
}
async function refresh(force = false) {
  const previous=state.entries.map(e=>e.revision).join(':');
  const opened=[...document.querySelectorAll('.character-panel[open] .character-name')].map(n=>n.title);
  const search=document.querySelector('[aria-label="Find a character"]')?.value||'';
  if (isShared) {
    const manifestResponse=await fetch('./shared-manifest.json',{cache:'no-store'});if(!manifestResponse.ok)throw new Error('The latest snapshot is not available yet; keeping the previous view.');
    const manifest=await manifestResponse.json();if(manifest.schemaVersion!=='shared-dashboard-v1')throw new Error('Unsupported shared snapshot');
    if(manifest.generation!==state.manifest?.generation){
      const response=await fetch('./shared-snapshot.json.gz?generation='+encodeURIComponent(manifest.generation),{cache:'no-store'});if(!response.ok)throw new Error('Snapshot is still deploying. Your previous view has been kept.');
      const bytes=await response.arrayBuffer();if(await digest(bytes)!==manifest.sha256)throw new Error('Snapshot is still deploying. Your previous view has been kept.');
      const snapshot=await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
      if(snapshot.schemaVersion!=='shared-dashboard-v1'||snapshot.generation!==manifest.generation||!Array.isArray(snapshot.reports)||!snapshot.hierarchy?.sessions)throw new Error('Unsupported shared snapshot');
      for(const report of snapshot.reports)checkDisplayReport(report);
      const byId=new Map(snapshot.reports.map(r=>[r.encounterId,r]));
      const hierarchy={...snapshot.hierarchy,overall:EncounterHierarchy.aggregate(snapshot.reports,'Overall'),sessions:snapshot.hierarchy.sessions.map(s=>({...s,report:EncounterHierarchy.aggregate(s.encounters.map(e=>byId.get(e.encounterId)),s.name)}))};
      state.sharedReports=snapshot.reports;state.hierarchy=hierarchy;
      state.entries=hierarchy.sessions.flatMap(s=>s.encounters).sort((a,b)=>(b.startAt||'').localeCompare(a.startAt||''));state.total=state.entries.length;
      state.manifest={generation:snapshot.generation,catalogPages:[],reportCount:state.total};state.loadedPages=0;state.nextCursor=null;state.publishedAt=snapshot.publishedAt;
    }
    $('#storage-caption').textContent='PC snapshot '+date(state.publishedAt)+' · automatic updates';
  } else if (isPublic) {
    const response = await fetch('./manifest.json', { cache: 'no-cache' }); if (!response.ok) throw new Error('Dashboard unavailable; keeping the previous view.');
    const manifest = await response.json(); if (manifest.schemaVersion !== '1.0.0') throw new Error('Unsupported dashboard version');
    if (manifest.generation !== state.manifest?.generation) {
      const entries = []; for (const p of manifest.catalogPages.slice(0, 1)) { const page = await verifiedJson(p.path, p.sha256); entries.push(...page); }
      state.entries = entries; state.total = manifest.reportCount; state.manifest = manifest; state.loadedPages = Math.min(1, manifest.catalogPages.length);
    }
    $('#storage-caption').textContent = 'Deployed ' + date(manifest.generatedAt);
  } else {
    const result = await api('history'); state.entries = result.entries; state.total = result.total; state.nextCursor = result.nextCursor;
    state.hierarchy = await api('hierarchy?synthetic=' + (state.includeSynthetic ? '1' : '0'));
    state.session = await api('session'); $('#queue-count').textContent = state.session.publishing.jobs.filter(j => ['pending', 'retry-wait', 'uploading'].includes(j.state)).length;
    $('#mode-badge').textContent = state.session.pages?.enabled ? 'AUTO PUBLISHING' : state.session.publishing.enabled ? 'APPROVE EACH UPLOAD' : 'LOCAL ONLY';
    $('#storage-caption').textContent = `${number(state.session.storage.freeBytes / 1024 ** 3)} GB free · archives retained`;
  }
  state.lastCheck = Date.now(); state.failures = 0; $('#connection').textContent = 'Checked '+new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
  let fresh=$('#freshness');if(!fresh){fresh=el('button',{id:'freshness',class:'freshness',onClick:()=>refresh(true)});$('.top-actions').prepend(fresh);}
  const changed=previous && previous!==state.entries.map(e=>e.revision).join(':');state.pendingUpdates=force?false:(state.pendingUpdates||changed);fresh.textContent=state.pendingUpdates?'New reports available · Refresh':'Checked '+new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});fresh.classList.toggle('has-updates',!!state.pendingUpdates);
  if (force || !document.querySelector('.character-panel[open]')) { await route(); state.pendingUpdates=false;fresh.textContent=isShared?'Snapshot '+date(state.publishedAt):'Updated '+new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});fresh.classList.remove('has-updates'); for(const panel of document.querySelectorAll('.character-panel')){const name=panel.querySelector('.character-name');if(opened.includes(name.title))panel.open=true;panel.hidden=!name.textContent.toLowerCase().includes(search.toLowerCase());}const input=document.querySelector('[aria-label="Find a character"]');if(input)input.value=search;}
}
async function loadMore() {
  if (isPublic) { const p = state.manifest.catalogPages[state.loadedPages]; if (!p) return; state.entries.push(...await verifiedJson(p.path, p.sha256)); state.loadedPages++; }
  else { const result = await api('history?cursor=' + state.nextCursor); state.entries.push(...result.entries); state.nextCursor = result.nextCursor; }
  history();
}
function heading(eyebrow, title, description, actions = []) { return el('div', { class: 'page-heading' }, el('div', {}, el('p', { class: 'eyebrow' }, eyebrow), el('h1', {}, title), el('p', { class: 'muted' }, description)), el('div', { class: 'actions' }, actions)); }
function stat(label, value, note, accent = false) { return el('div', { class: 'stat' }, el('div', { class: 'stat-label' }, label), el('div', { class: 'stat-value' + (accent ? ' accent' : '') }, value), el('div', { class: 'stat-note' }, note)); }
function table(headers, rows, numeric = []) { return el('div', { class: 'table-wrap' }, el('table', {}, el('thead', {}, el('tr', {}, headers.map((h, i) => el('th', { scope: 'col', class: numeric.includes(i) ? 'numeric' : '' }, h)))), el('tbody', {}, rows.map(row => el('tr', {}, row.map((cell, i) => el('td', { class: numeric.includes(i) ? 'numeric' : '' }, cell))))))); }
function select(label, options, value, onChange) { const s = el('select', { 'aria-label': label, onChange: e => onChange(e.target.value) }, options.map(([v, title]) => el('option', { value: v }, title))); s.value = value; return s; }
async function addDemo() { const result = await api('demo', {}); toast(result.saved.length ? 'Three synthetic encounters saved locally.' : 'The synthetic encounters are already in your archive.'); await refresh(true); }
async function importDialog() {
  const input = el('input', { type: 'file', accept: '.txt,.log,.jsonl', 'aria-label': 'Combat log file' });
  modal('Import a combat log', el('p', { class: 'muted' }, 'Choose a file to preview. The original bytes will be archived locally. Browser imports support files up to 16 MiB; use the CLI for larger files.'), input, el('hr', { class: 'divider' }), button('Preview import', async () => {
    const file = input.files[0]; if (!file) throw new Error('Choose a log file first.'); if (file.size > 16 * 1024 ** 2) throw new Error('Use node cli.js import for files larger than 16 MiB.');
    const buffer = new Uint8Array(await file.arrayBuffer()); let binary = ''; for (let i = 0; i < buffer.length; i += 8192) binary += String.fromCharCode(...buffer.subarray(i, i + 8192));
    const preview = await api('import/preview', { base64: btoa(binary) });
    modal('Review local import', el('p', {}, file.name), el('div', { class: 'notice info' }, preview.notice), el('p', { class: 'muted' }, `${preview.format} · ${number(preview.bytes)} bytes`), button('Archive & import locally', async () => { const result = await api('import/commit', { importId: preview.importId }); $('#modal').close(); await refresh(true); toast(`${result.saved.length} reports saved · ${result.duplicates.length} duplicates skipped · ${result.errors} parse errors. Raw bytes archived.`); }, 'primary'));
  }, 'primary'));
}
const shortName = name => String(name).replace(/-Roleplay PvP-US$/, '');
const compact = n => new Intl.NumberFormat(undefined,{notation:'compact',maximumFractionDigits:1}).format(n);
function bars(rows, tone='own', format=number) {
  const max=Math.max(1,...rows.map(x=>x.value));
  return el('div',{class:'chart-bars'},rows.map(x=>el('div',{class:'chart-row'},el('span',{title:x.label},x.label),el('span',{class:'chart-track'},el('span',{class:'chart-fill '+tone,style:`width:${Math.max(0,x.value/max)*100}%`})),el('strong',{},format(x.value)))));
}
function waterfall(m) {
  const steps=[['Damage dealt',m.rawMilli,0,'raw'],['− Received',m.receivedMilli,m.ownMilli,'received'],['Own contribution',m.ownMilli,0,'own'],['+ Given',m.givenMilli,m.ownMilli,'given'],['Contribution',m.contributionMilli,0,'total']];
  const max=Math.max(1,m.rawMilli,m.contributionMilli);
  return el('section',{class:'waterfall','aria-label':'How contribution is calculated'},el('div',{class:'waterfall-steps'},steps.map(([label,value,base,tone])=>el('div',{class:'waterfall-step '+tone},el('div',{class:'waterfall-plot'},el('span',{style:`bottom:${base/max*100}%;height:${value/max*100}%`})),el('strong',{},compact(value/1000)),el('small',{},label)))),el('p',{class:'subtext'},'Damage dealt − estimated support received + estimated support given = contribution. Support reallocates damage; it does not add damage.'));
}
function supportSummary(r,edges,direction) {
  const box=el('section',{class:'support-summary'}); let grouping='character';
  function draw(){const values=new Map();for(const e of edges){const key=grouping==='effect'?e.effectId:(direction==='given'?e.recipientId:e.providerId);values.set(key,(values.get(key)||0)+e.damageMilli);}
    const rows=[...values].map(([key,value])=>({label:grouping==='effect'?key.replace('upstream:',''):shortName(r.actors.find(a=>a.id===key)?.displayName||'Unknown'),value:value/1000})).sort((a,b)=>b.value-a.value);
    box.replaceChildren(el('div',{class:'section-head'},el('h3',{},direction==='given'?'Who you helped':'Who helped you'),select('Group support '+direction,[['character','By character'],['effect','By effect']],grouping,v=>{grouping=v;draw();})),bars(rows.slice(0,5),direction==='given'?'given':'received'),rows.length>5?el('details',{},el('summary',{},`Show all ${rows.length}`),bars(rows.slice(5),direction==='given'?'given':'received')):document.createTextNode(''),rows.length?document.createTextNode(''):el('p',{class:'muted'},'No attributed support in this selection.'));
  }draw();return box;
}
function manaView(r,a){
  const m=CharacterDetails.manaBreakdown(r,a.id),seconds=(r.actorDurations?.[a.id]??r.encounter.durationMs)/1000;
  if(!m.available)return el('p',{class:'notice'},'Mana measurements are unavailable in this older report. Reprocess the source log to add them.');
  const wrap=el('section',{}),body=el('div',{});let units=state.rankingUnits||'rate';
  const names=id=>shortName(r.actors.find(x=>x.id===id)?.displayName||'Unknown owner');
  function draw(){
    const fmt=n=>{const v=CharacterDetails.metricValue(r,a.id,n,units);return v===null?'—':units==='damage'?number(v):v.toFixed(2);},suffix=units==='damage'?'':units==='alive'?' / sec alive':' / sec';
    const group=rows=>{const map=new Map();for(const row of rows){const key=JSON.stringify([row.spellId,row.providerId,row.recipientId,row.sourceName]);if(!map.has(key))map.set(key,{...row,amountMilli:0,wastedMilli:0,events:0});const x=map.get(key);x.amountMilli+=row.amountMilli;x.wastedMilli+=row.wastedMilli;x.events+=row.events;}return [...map.values()].sort((a,b)=>b.amountMilli-a.amountMilli);};
    const spell=x=>el('span',{class:'ability-name'},el('img',{class:'spell-icon',src:`./spell-icons/${x.spellId}.jpg`,alt:'',loading:'lazy',onError:e=>{e.currentTarget.hidden=true;}}),x.spellName);
    body.replaceChildren(el('p',{class:'subtext'},'Recorded mana restoration only. Passive regeneration without an energize event is unavailable. Mana gains include abilities, refunds and consumables; rage, energy and combo points are excluded. Rates follow the selected time basis above.'),
      el('div',{class:'stats'},stat('Mana gained'+suffix,fmt(m.gained),'Actual logged gain; waste is separate'),stat('From others'+suffix,fmt(m.external),'Known external player / pet owners'),stat('Supplied to others'+suffix,fmt(m.supplied),'Excludes self-restoration'),stat('Wasted'+suffix,fmt(m.wasted),'Logged over-energize')),
      el('p',{class:'subtext'},'Self-restoration'+suffix+': '+fmt(m.self)+' · Unknown source owner'+suffix+': '+fmt(m.unattributed)+'. Self + others + unknown = mana gained. Supplied mana is the provider view of the same gain, not extra mana.'),
      ...(r.aggregate&&r.mana.reportCount<r.reportCount?[el('p',{class:'notice'},`Mana available in ${r.mana.reportCount} of ${r.reportCount} reports; missing reports are unavailable, not zero.`)]:[]),
      el('h3',{},'Mana received by ability and source'),m.received.length?table(['Ability','Source','Mana gained'+suffix,'Wasted'+suffix,'Events'],group(m.received).map(x=>[spell(x),x.providerId===a.id?'Self':x.providerId?names(x.providerId)+(x.sourceName!==r.actors.find(y=>y.id===x.providerId)?.displayName?' · '+x.sourceName:''):x.sourceName+' · owner unknown',fmt(x.amountMilli/1000),fmt(x.wastedMilli/1000),number(x.events)]),[2,3,4]):el('p',{class:'muted'},'No mana-restoration events recorded in this scope.'),
      el('h3',{class:'character-section'},'Mana supplied to others'),m.given.length?table(['Ability','Recipient','Mana supplied'+suffix,'Wasted'+suffix,'Events'],group(m.given).map(x=>[spell(x),names(x.recipientId),fmt(x.amountMilli/1000),fmt(x.wastedMilli/1000),number(x.events)]),[2,3,4]):el('p',{class:'muted'},'No mana supplied to others recorded.'));
  }
  wrap.append(body);draw();return wrap;
}
function careView(r,a,kind){
  const c=CharacterDetails.careBreakdown(r,a.id),time=r.actorDurations?.[a.id]??r.encounter.durationMs;
  if(!c.available)return el('p',{class:'notice'},'Healing and survival measurements are unavailable in this older report. Reprocess the source log to add them.');
  const units=state.rankingUnits||'rate',fmt=n=>{const v=CharacterDetails.metricValue(r,a.id,n,units);return v===null?'—':units==='damage'?number(v):v.toFixed(1);},suffix=units==='damage'?'':units==='alive'?' / sec alive':' / sec';
  const group=(rows)=>{const m=new Map();for(const row of rows){const key=row.spellId;if(!m.has(key))m.set(key,{...row});else for(const k of ['amount','overheal','healAbsorbed','hits','crits','blocked','resisted','absorbed'])m.get(key)[k]+=row[k];}return [...m.values()];};
  const spell=x=>el('span',{class:'spell-cell'},el('img',{class:'spell-icon',alt:'',loading:'lazy',src:'./spell-icons/'+x.spellId+'.jpg',onError:e=>{e.currentTarget.hidden=true;}}),x.spellName);
  const names=id=>shortName(r.actors.find(x=>x.id===id)?.displayName||'Unknown');
  if(kind==='Healing')return el('section',{},el('p',{class:'subtext'},'Full selected scope; the hostile-target filter does not apply. Effective healing excludes overhealing. Shields count only when consumed and are shown separately.'),el('div',{class:'stats'},stat('Effective healing'+suffix,fmt(c.effective),'Effective logged healing'),stat('Overhealing'+suffix,fmt(c.overheal),c.effective+c.overheal?(100*c.overheal/(c.effective+c.overheal)).toFixed(1)+'% of logged healing':'No healing events'),stat('Shields consumed'+suffix,fmt(c.shields),'Attributed to the logged caster'),stat('Healing received'+suffix,fmt(c.healingReceived),'From all observed healers')),
    bars(group(c.healing).map(x=>({label:x.spellName,value:x.amount-x.overheal})).sort((a,b)=>b.value-a.value),'given',fmt),
    table(['Healing ability','Effective'+suffix,'Overheal'+suffix,'Events','Crits'],group(c.healing).sort((a,b)=>(b.amount-b.overheal)-(a.amount-a.overheal)).map(x=>[spell(x),fmt(x.amount-x.overheal),fmt(x.overheal),number(x.hits),number(x.crits)]),[1,2,3,4]),
    el('h3',{class:'character-section'},'Healing by recipient'),bars([...new Set(c.healing.map(x=>x.recipientId))].map(id=>({label:names(id),value:c.healing.filter(x=>x.recipientId===id).reduce((n,x)=>n+x.amount-x.overheal,0)})).sort((a,b)=>b.value-a.value),'given',fmt),
    el('h3',{class:'character-section'},'Shield absorption by recipient'),table(['Shield','Recipient','Absorbed'],[...new Set(c.absorbs.map(x=>JSON.stringify([x.spellId,x.recipientId])))].map(key=>{const rows=c.absorbs.filter(x=>JSON.stringify([x.spellId,x.recipientId])===key);return [spell(rows[0]),names(rows[0].recipientId),fmt(rows.reduce((n,x)=>n+x.amount,0))];}),[2]),el('p',{class:'note'},'Heal-absorb field: '+fmt(c.healAbsorbed)+'. This is distinct from damage shields. Amounts follow the selected units; event counts remain totals. Zero is no recorded activity, not proof of no contribution.'));
  return el('section',{},el('p',{class:'subtext'},'Full selected scope; the hostile-target filter does not apply. These are observed outcomes, not a tank performance score. Assignment, enemy mix and encounter duration affect comparisons.'),el('div',{class:'stats'},stat('Damage taken'+suffix,fmt(c.taken),'Logged incoming amount'),stat('Blocked + resisted'+suffix,fmt(c.blocked+c.resisted),'Observed amounts; excludes armor'),stat('Shields received'+suffix,fmt(c.shieldsReceived),'Explicit shield-consumption events'),stat('Deaths',number(c.deaths),'Observed death events')),
    el('div',{class:'character-stats'},stat('Dodges',number(c.dodges),'Events'),stat('Parries',number(c.parries),'Events'),stat('Misses',number(c.misses),'Incoming attacks'),stat('Other avoided',number(c.otherAvoidance),'Immune, absorb, etc.'),stat('Absorbed on hits',fmt(c.absorbed),'Damage-event absorption')),
    table(['Incoming ability','Damage taken'+suffix,'Blocked'+suffix,'Resisted'+suffix,'Absorbed'+suffix,'Hits'],group(c.incoming).sort((a,b)=>b.amount-a.amount).map(x=>[x.spellName,fmt(x.amount),fmt(x.blocked),fmt(x.resisted),fmt(x.absorbed),number(x.hits)]),[1,2,3,4,5]),el('p',{class:'note'},'Armor and defensive-cooldown prevention are not inferred. Dodges and parries have event counts, not invented prevented-damage amounts. Shields received includes explicit consumption events, including fully absorbed attacks. Absorbed on hits is the damage-event view and may overlap; do not add these together. Shield credit in Healing is the provider’s view of the same protection.'));
}
const classNames={1:'Warrior',2:'Paladin',3:'Hunter',4:'Rogue',5:'Priest',7:'Shaman',8:'Mage',9:'Warlock',11:'Druid'};
const roleNames={TANK:'Tank',HEALER:'Healer',DAMAGER:'DPS',MIXED:'Mixed / uncertain',NONE:'Unassigned',UNKNOWN:'Unknown'};
function enemyDamageView(r){
  const wrap=el('details',{class:'panel enemy-damage'},el('summary',{},'Enemy damage')),body=el('div');
  wrap.append(body);let built=false;
  wrap.addEventListener('toggle',()=>{if(!wrap.open||built)return;built=true;
    if(!r.enemyDamage){body.append(el('p',{class:'notice'},'Enemy damage is unavailable in this older report. Reprocess its source log to add it.'));return;}
    let units=state.rankingUnits==='damage'?'damage':'rate',query='';const list=el('div');
    const seconds=r.encounter.durationMs/1000;
    const draw=()=>{
      const fmt=n=>units==='rate'?(seconds?(n/seconds).toFixed(1):'—'):number(n),suffix=units==='rate'?' / sec':'';
      const groups=new Map();
      for(const row of r.enemyDamage.rows){if(query&&!`${row.enemyName} ${row.recipientName} ${row.spellName}`.toLowerCase().includes(query))continue;
        const key=r.aggregate?row.enemyName:row.enemyId;if(!groups.has(key))groups.set(key,{name:row.enemyName,ids:new Set(),rows:[],amount:0});const g=groups.get(key);g.ids.add(row.enemyId);g.rows.push(row);g.amount+=row.amount;
      }
      list.replaceChildren(...[...groups.values()].sort((a,b)=>b.amount-a.amount).map(g=>{
        const detail=el('details',{class:'enemy-source'},el('summary',{},g.name+(r.aggregate?' · '+g.ids.size+' observed enemies':' · '+g.rows[0].enemyId.slice(0,6))+' · '+fmt(g.amount)+(units==='rate'?' DPS':' damage')));
        let loaded=false;detail.addEventListener('toggle',()=>{if(!detail.open||loaded)return;loaded=true;
          const grouped=new Map();for(const row of g.rows){const key=JSON.stringify([row.recipientId,row.spellId]);if(!grouped.has(key))grouped.set(key,{...row,amount:0,absorbed:0,blocked:0,resisted:0,hits:0,crits:0,overkill:0});const x=grouped.get(key);for(const k of ['amount','absorbed','blocked','resisted','hits','crits','overkill'])x[k]+=row[k];}
          detail.append(table(['Ability','Damage dealt to','Damage'+suffix,'Share','Hits','Crits','Absorbed'+suffix,'Blocked'+suffix,'Resisted'+suffix,'Overkill'+suffix],[...grouped.values()].sort((a,b)=>b.amount-a.amount).map(x=>[
            el('span',{class:'ability-name'},el('img',{class:'spell-icon',src:`./spell-icons/${x.spellId}.jpg`,alt:'',loading:'lazy',onError:e=>{e.currentTarget.hidden=true;}}),x.spellName),shortName(x.recipientName)+(x.recipientKind==='player'?'':' (pet / unit)'),fmt(x.amount),g.amount?(100*x.amount/g.amount).toFixed(1)+'%':'—',number(x.hits),number(x.crits),fmt(x.absorbed),fmt(x.blocked),fmt(x.resisted),fmt(x.overkill)
          ]),[2,3,4,5,6,7,8,9]));
        });return detail;
      }));
      if(!groups.size)list.append(el('p',{class:'muted'},'No matching enemy damage hits recorded.'));
    };
    body.append(el('p',{class:'subtext'},'Hostile damage to logged self, party and raid players or pets. Expand an enemy for ability × recipient details. Damage uses the logged amount; absorption, blocking and resistance are separate. Overkill is included in logged damage, not added. Misses and fully absorbed miss events are not damage hits. Rates use the full selected scope’s combat time.'),
      ...(r.aggregate?[el('p',{class:'subtext'},`Same-named enemies are grouped in this scope. Available in ${r.enemyDamage.reportCount} of ${r.reportCount} reports; missing reports are unavailable, not zero.`)]:[]),
      select('Enemy damage units',[['rate','Per second'],['total','Totals']],units,v=>{units=v;draw();}),el('input',{type:'search','aria-label':'Find enemy, recipient or ability',placeholder:'Find enemy, recipient or ability…',onInput:e=>{query=e.target.value.trim().toLowerCase();draw();}}),list);draw();
  });return wrap;
}
function auraView(r,unitId){
  if(!r.auras)return el('p',{class:'notice'},'Aura uptime is unavailable in this older report.');
  const unit=r.auras.units.find(u=>u.unitId===unitId);
  if(!unit)return el('p',{class:'muted'},'No aura observation window is available for this unit.');
  const wrap=el('div',{class:'aura-view'}),body=el('div');let type='BUFF',query='';
  const draw=()=>{const rows=r.auras.rows.filter(a=>a.unitId===unitId&&a.auraType===type&&a.spellName.toLowerCase().includes(query)).sort((a,b)=>b.uptimeMs-a.uptimeMs||a.spellName.localeCompare(b.spellName));body.replaceChildren(rows.length?table(['Aura','Uptime','Time present','Applications','Refreshes'],rows.map(a=>[
    el('span',{class:'spell-cell'},el('img',{class:'spell-icon',src:'./spell-icons/'+a.spellId+'.jpg',alt:'',loading:'lazy',onError:e=>{e.currentTarget.hidden=true;}}),el('span',{},a.spellName,a.uncertain?el('small',{class:'subtext',title:'An application or removal boundary is missing. Only the observed interval is counted; earlier presence is unknown.'},' · incomplete history'):null)),
    el('span',{class:'aura-uptime'},el('strong',{},unit.durationMs?(a.uptimeMs*100/unit.durationMs).toFixed(1)+'%':'—'),el('span',{class:'aura-track'},el('span',{style:'width:'+(unit.durationMs?a.uptimeMs*100/unit.durationMs:0)+'%'}))),duration(a.uptimeMs),number(a.applications),number(a.refreshes)
  ]),[1,2,3,4]):el('p',{class:'muted'},'No matching '+(type==='BUFF'?'buff':'debuff')+' events recorded. Missing aura events do not prove zero uptime.'));};
  wrap.append(el('p',{class:'subtext'},'Observed presence on this unit, not contribution credit. '+(unit.kind==='character'?'Denominator: full encounter time, including dead time.':'Denominator: first observed enemy combat activity to recorded death or fight end.')+' '+duration(unit.durationMs)+' measured'+(r.aggregate?' across covered encounters':'')+'. Overlapping casters and stacks count once; refreshes do not add extra time. Death ends the tracked interval. Missing pre-log auras remain unknown.'),
    ...(r.aggregate&&r.auras.reportCount<r.reportCount?[el('p',{class:'notice'},'Aura coverage: '+r.auras.reportCount+' of '+r.reportCount+' reports. Percentages use covered reports only.')]:[]),
    el('div',{class:'ranking-controls'},select('Aura type',[['BUFF','Buffs'],['DEBUFF','Debuffs']],type,v=>{type=v;draw();}),el('input',{type:'search','aria-label':'Find aura',placeholder:'Find a buff or debuff…',onInput:e=>{query=e.target.value.toLowerCase();draw();}})),body);draw();return wrap;
}
function enemyAuraView(r){
  const wrap=el('details',{class:'panel enemy-auras'},el('summary',{},'Enemy buffs & debuffs'));let built=false;
  wrap.addEventListener('toggle',()=>{if(!wrap.open||built)return;built=true;
    const units=r.auras?.units.filter(u=>u.kind==='enemy').sort((a,b)=>a.name.localeCompare(b.name))||[];
    if(!units.length){wrap.append(el('p',{class:'muted'},r.auras?'No enemies recorded in this scope.':'Aura uptime is unavailable in this older report.'));return;}
    const counts=new Map(),totals=new Map();for(const u of units)totals.set(u.name,(totals.get(u.name)||0)+1);const choices=units.map(u=>{const index=(counts.get(u.name)||0)+1;counts.set(u.name,index);return [u.unitId,u.name+(totals.get(u.name)>1?' - '+index:'')];});
    const body=el('div',{},auraView(r,units[0].unitId));wrap.append(el('p',{class:'subtext'},'Choose an individual enemy. Same-named enemies remain separate; a debuff on one target does not count for the others.'),select('Enemy aura target',choices,units[0].unitId,id=>body.replaceChildren(auraView(r,id))),body);
  });return wrap;
}
function identityBadges(a){
  const i=a.identity, knownRoles=['TANK','HEALER','DAMAGER'];
  const assigned=i?.assignedSource==='companion'&&knownRoles.includes(i?.assignedRole);
  const role=assigned?i.assignedRole:i?.inferredRole;
  const className=classNames[a.classId];
  if(!className&&!knownRoles.includes(role))return null;
  return el('span',{class:'identity-badges'},
    className?el('span',{class:'identity-badge class-'+a.classId,title:i?.classSource==='combat-log'?'Recorded COMBATANT_INFO class in the same archived log. Class is not specialization or role.':i?.classSource==='companion'?'Recorded by UnitClass in the companion addon.':'Character class'},className):null,
    knownRoles.includes(role)?el('span',{class:'identity-badge '+(assigned?'recorded':'inferred'),title:assigned?'Assignment returned by UnitGroupRolesAssigned; not an activity estimate.':i?.inferenceReason||'Estimated from encounter activity'},roleNames[role]+(assigned?'':' · inferred')):null);
}

function identityView(a){const i=a.identity;return el('div',{},el('h3',{},'Character information'),table(['Field','Value','Evidence'],[
 ['Class',classNames[a.classId]||'Unknown',i?.classSource==='combat-log'?'Recorded · combat log COMBATANT_INFO, same archived log':i?.classSource==='companion'?'Recorded · companion UnitClass':'Not recorded'],
 ['Race',i?.race||'Unknown',i?.race?'Recorded · companion UnitRace':'Not present in combat log; awaiting companion observation'],
 ['Assigned role',roleNames[i?.assignedRole]||'Unknown',i?.assignedSource==='companion'?'Recorded · companion UnitGroupRolesAssigned':'Not recorded'],
 ['Observed role',roleNames[i?.inferredRole]||'Unknown',i?.inferredRole&&i.inferredRole!=='UNKNOWN'?'Inferred · encounter activity':'Insufficient evidence']
 ]),el('p',{class:'notice info'},i?.inferenceReason||'No activity estimate available.'),el('p',{class:'subtext'},i?.coverage||'Companion observations must fall within this encounter or the preceding 45 seconds. Recorded assignments and inferred activity can disagree. Unassigned means the game returned NONE.'),i?.observedAt?el('p',{class:'subtext'},'Latest matched companion observation: '+date(i.observedAt)):null);}
const damageModeLabels={active:'Active Contribution',basic:'Basic Values',total:'Total Contribution'};
const metricUnitOptions=[['rate','Per Second'],['alive','Per Second While Alive'],['damage','Total']];
function contributionNote(){return state.damageMode==='basic'?'Basic damage uses direct logged damage, including owned pets, with no support reassignment.':state.damageMode==='active'?'Active damage contribution reassigns verified temporary ally buffs (currently Power Infusion); raid buffs and passive enemy debuffs are excluded.':'Total damage contribution includes all modeled active and passive support received and given.';}
function characterPanels(report, sortKey = 'contributionMilli') {
  const basic=report.damageMode==='basic';
  const legend=el('p',{class:'subtext'}),wrap=el('div',{class:'character-panels'+(basic?' basic-dps':'')}),list=el('div');let mode=state.rankingUnits||'rate',view=state.rankingView||'Contribution',query='';
  const mana=new Map(report.actors.map(a=>[a.id,CharacterDetails.manaBreakdown(report,a.id)]));
  const care=new Map(report.actors.map(a=>[a.id,CharacterDetails.careBreakdown(report,a.id)]));
  const value=a=>view==='Mana'?mana.get(a.id).gained:view==='Healing'?care.get(a.id).effective:view==='Survival'?care.get(a.id).taken:a.metrics.contributionMilli/1000;
  const time=a=>(report.actorDurations?.[a.id]??report.encounter.durationMs)/1000;
  const display=n=>n===null?'—':mode!=='damage'?n.toFixed(1):compact(n);
  const rate=(a,n)=>CharacterDetails.metricValue(report,a.id,n,mode);
  const scaled=a=>rate(a,value(a));
  function draw(){
    wrap.classList.toggle('basic-dps',basic&&view==='Contribution');
    legend.textContent=view==='Contribution'&&basic?'Direct logged damage and owned pet damage. No support credits are added or subtracted.':view==='Mana'?'Recorded mana restoration · gained includes self + others + unknown sources. Supplied excludes self. Passive regeneration without logged events is unavailable.':view==='Contribution'?'Blue: own contribution · Teal ↑: given · Purple ↓: received.':view==='Healing'?'Effective healing excludes overhealing. Consumed shields are separate.':'Incoming damage, recorded mitigation and deaths. Higher damage taken does not mean better or worse tanking; assignments differ.';
    legend.textContent+=(view==='Contribution'?' '+contributionNote():' Contribution mode changes damage attribution only; this metric uses recorded values.')+(mode==='alive'?' Rates use estimated time alive. Missing, zero or incomplete alive-time coverage is shown as —.':mode==='rate'?' Rates use observed encounter time.':' Showing totals.');
    for(const control of document.querySelectorAll('[aria-label="Sort scope characters"],[aria-label="Sort players"]'))control.hidden=view!=='Contribution'||basic;
    const actors=[...report.actors].filter(a=>a.displayName.toLowerCase().includes(query.toLowerCase())).sort((a,b)=>view==='Contribution'?((rate(b,b.metrics[sortKey]/1000)??-Infinity)-(rate(a,a.metrics[sortKey]/1000)??-Infinity)):(scaled(b)??-Infinity)-(scaled(a)??-Infinity));
    const max=Math.max(1,...actors.map(a=>rate(a,a.metrics.contributionMilli/1000)||0));
    list.replaceChildren(el('div',{class:'ranking-labels'},el('span',{},view==='Contribution'&&!basic?'Character · own + given':'Character'),el('span',{},view==='Contribution'?(basic?'Damage':damageModeLabels[report.damageMode||'total']):view==='Healing'?'Effective healing':view==='Mana'?'Mana gained':'Damage taken'),el('span',{},view==='Contribution'?(basic?'':'↑ Given'):view==='Healing'?'Overheal':view==='Mana'?'↑ Supplied':'Block + resist'),el('span',{},view==='Contribution'?(basic?'':'↓ Received'):view==='Healing'?'Shields':view==='Mana'?'↓ From others':'Deaths')),
      ...actors.map(actor=>{const life=CharacterDetails.aliveMetric(report,actor),c=view==='Mana'?mana.get(actor.id):care.get(actor.id),t=time(actor),metric=actor.metrics,divisor=mode==='damage'?1:mode==='alive'?(life?.aliveMs?life.aliveMs/1000:Infinity):(t||Infinity);
        const content=el('div',{class:'character-panel-body'});let loaded=false;
        const panel=el('details',{class:'character-panel',onToggle:event=>{if(event.currentTarget.open&&!loaded){playerDetail(report,actor,content,view==='Contribution'?'Abilities':view);loaded=true;}}},el('summary',{},
          el('span',{class:'character-name',title:actor.displayName},shortName(actor.displayName),identityBadges(actor),life?el('span',{class:'alive-badge'+(life.deadMs?' died':''),title:'Estimated time alive from logged deaths and first subsequent living action or positive health. Assumes alive at fight start unless earlier evidence says otherwise. Missing events can affect this estimate.'},'≈'+(life.percent===100?'100':life.percent.toFixed(1))+'% alive'):null,el('small',{},`${duration(t*1000)} observed combat${report.aggregate?' · '+report.actorEncounterCounts[actor.id]+' fights':''}`),view==='Contribution'?el('span',{class:'rank-track','aria-label':basic?'Direct damage':'Own contribution plus support given'},el('span',{class:'own',style:`width:${metric.ownMilli/1000/divisor/max*100}%`}),el('span',{class:'given',style:`width:${metric.givenMilli/1000/divisor/max*100}%`})) : null),
          el('span',{class:'ability-value total'},view!=='Contribution'&&!c.available?'—':display(scaled(actor))),
          el('span',{class:'ability-value given'},view==='Contribution'&&basic?'':view==='Contribution'?display(rate(actor,metric.givenMilli/1000)):!c.available?'—':display(rate(actor,view==='Healing'?c.overheal:view==='Mana'?c.supplied:c.blocked+c.resisted))),
          el('span',{class:'ability-value received'},view==='Contribution'&&basic?'':view==='Contribution'?display(rate(actor,metric.receivedMilli/1000)):!c.available?'—':view==='Healing'?display(rate(actor,c.shields)):view==='Mana'?display(rate(actor,c.external)):number(c.deaths)),el('span',{class:'expand-label'},'Expand character')),content);return panel;}),!actors.length?el('p',{class:'muted'},'No matching characters.'):document.createTextNode(''));
  }
  wrap.append(el('div',{class:'ranking-controls'},select('Contribution mode',[['active','Active Contribution'],['total','Total Contribution'],['basic','Basic Values']],state.damageMode,v=>{state.damageMode=v;route();}),select('Metric',[['Contribution','Damage'],['Healing','Healing'],['Survival','Damage Taken'],['Mana','Mana Restoration']],view,v=>{view=v;state.rankingView=v;draw();}),select('Metric units',metricUnitOptions,mode,v=>{mode=v;state.rankingUnits=v;draw();}),el('input',{type:'search',placeholder:'Find a character…','aria-label':'Find a character',onInput:e=>{query=e.target.value;draw();}})),legend,list);draw();queueMicrotask(()=>{for(const control of document.querySelectorAll('[aria-label="Sort scope characters"],[aria-label="Sort players"]'))control.hidden=view!=='Contribution'||basic;});return wrap;
}
function encounterTitle(e,rows){const session=state.hierarchy?.sessions.find(s=>s.encounters.some(x=>x.encounterId===e.encounterId));return EncounterHierarchy.fightLabels(rows||session?.encounters||state.entries).get(e.encounterId)?.title||e.bossName;}
function fightTypeBadge(e){const boss=encounterKind(e)==='boss';return el('span',{class:'fight-type '+(boss?'fight-boss':'fight-combat'),title:boss?'Explicit boss encounter marker or boss ID in the log.':'No explicit boss marker. Includes ordinary fights and any unmarked boss combat.'},boss?'◆ Boss':'● Non-boss / unmarked');}

function encounterSupport(r){const rows=new Map();for(const e of r.supportEdges){const key=JSON.stringify([e.providerId,e.recipientId,e.effectId]);if(!rows.has(key))rows.set(key,{...e,damageMilli:0});rows.get(key).damageMilli+=e.damageMilli;}const name=id=>shortName(r.actors.find(a=>a.id===id)?.displayName||'Unknown');return el('details',{},el('summary',{},`${rows.size} support relationships · expand breakdown`),table(['Provider → recipient','Effect','Estimated credit'],[...rows.values()].sort((a,b)=>b.damageMilli-a.damageMilli).map(e=>[name(e.providerId)+' → '+name(e.recipientId),e.effectId.replace('upstream:',''),number(e.damageMilli/1000)]),[2]));}
function encounterStrip(session){return el('details',{class:'encounter-strip',open:true},el('summary',{},'Session route · '+session.encounters.length+' encounters'),el('div',{class:'encounter-chips'},session.encounters.map(e=>el('a',{href:`#/encounter/${e.encounterId}?revision=${e.revision}`,class:'encounter-chip '+(encounterKind(e)==='boss'?'boss':'pull')+(!e.rawMilli?' fragment':''),title:encounterTitle(e,session.encounters)+' · '+duration(e.durationMs)+' · '+(e.rawMilli?number(e.rawMilli/1000)+' damage':'No recorded damage')},(encounterKind(e)==='boss'?'◆ ':'● ')+encounterTitle(e,session.encounters)))),el('p',{class:'subtext'},'Chronological fights · gold ◆ boss · blue ● non-boss / unmarked. Numbers count each name within this session and stay fixed when filtering. Dashed outline: no recorded damage.'));}

function scopePage(sessionId) {
  const h = state.hierarchy; if (!h) throw new Error('Hierarchy is not available yet.');
  const session = sessionId ? h.sessions.find(s=>s.id===sessionId) : null;
  if (sessionId && !session) throw new Error('Session not found. It may be synthetic; enable demonstration reports from Overall.');
  const r = CharacterDetails.damageMode(session ? session.report : h.overall,state.damageMode); let sortKey = 'contributionMilli';
  $('#crumb').textContent = session ? 'Session' : 'Overall';
  const characters = el('div', {}, characterPanels(r));
  const check = el('input', {type:'checkbox', 'aria-label':'Include synthetic demonstrations', onChange:async e=>{ state.includeSynthetic=e.target.checked; await refresh(true); }}); check.checked=state.includeSynthetic;
  const summary = session ? `${session.kind} session · ${session.evidence||'inferred'} grouping · ${date(r.encounter.startAt)} · ${session.zones.join(' → ') || 'Zone unavailable'}` : 'All recorded sessions, with damage and contribution grouped by character.';
  $('#main').replaceChildren(...[
    el('nav',{class:'scope-breadcrumbs','aria-label':'Encounter hierarchy'},el('a',{href:'#/overall'},'Overall'),session?[' → ',session.name]:[]),
    heading(session?'SESSION':'ALL SESSIONS',session?session.name:'Overall',summary,!session&&!isPublic?[button('＋ Import log',importDialog,'primary'),el('a',{href:'#/encounters',class:'back'},'Flat encounter history')]:[]),
    !session && !isPublic ? el('details',{class:'secondary-tools'},el('summary',{},'Data options'),state.session?.pages?.enabled?el('p',{class:'subtext'},'Automatic GitHub Pages publishing · every six minutes. ',el('a',{href:state.session.pages.url,target:'_blank',rel:'noopener'},'Open hosted dashboard'),' · Last push: '+date(state.session.pages.lastPublishedAt)+(state.session.pages.lastError?' · '+state.session.pages.lastError:'')):null,el('p',{class:'subtext'},'Local storage: '+(state.session?.storage?.root||'Unavailable')),el('p',{class:'subtext'},'FCR Companion: '+(state.session?.companion?.message||'Unavailable')+' ('+(state.session?.companion?.records||0)+' observations).'),el('label',{class:'check'},check,`Include synthetic demonstrations (${h.excludedSynthetic})`)) : null,
    isShared?el('p',{class:'notice info'},'Shared snapshot from '+date(state.publishedAt)+'. Updates are batched every six minutes while the PC is online, plus deployment time. Experimental parsing and estimated support retain their limitations.'):null,
    el('div',{class:'stats'},stat('Encounters',number(r.reportCount),'One selected revision per encounter'),stat('Observed characters',number(r.actors.length),'Grouped by logged identity'),stat('Combat time',duration(r.encounter.durationMs),'Overlapping timed fights counted once'),stat('Raw damage',number(r.totals.rawMilli/1000),state.damageMode==='basic'?'Logged damage; excludes absorption':'Logged + absorbed damage',true)),
    session?encounterStrip(session):null,
    enemyDamageView(r),enemyAuraView(r),
    el('div',{class:'section-head'},el('h2',{},'Characters in this scope'),select('Sort scope characters',[['contributionMilli','Sort: contribution'],['rawMilli','Sort: raw damage'],['givenMilli','Sort: support given']],sortKey,v=>{sortKey=v;characters.replaceChildren(characterPanels(r,sortKey));})),
    el('p',{class:'subtext'},'Open a character to expand their ability and damage breakdown. Character DPS uses time in encounters where that character was observed, excluding idle time.'), characters,
    !r.reportCount?el('div',{class:'empty'},el('h2',{},'No encounters recorded yet.'),el('p',{},'Record combat or import a log. Synthetic demonstrations can be included above.')):null,
    el('details',{class:'scope-notes'},el('summary',{},'Session grouping & data notes'),el('p',{},h.sessionPolicy),session?el('p',{},'Session boundary: '+session.boundary.replaceAll('-',' ')+(session.instanceId!==null?' · Logged map/instance ID: '+session.instanceId:'')+(session.difficultyId!==null?' · Difficulty: '+session.difficultyId:'')):null,
      session?.locationSummary?.zones?.length?el('p',{class:'subtext'},'Session name: most time in '+session.name+' · '+(session.locationSummary.basis==='logged-zone-time'?'logged location time, including time between fights':'observed combat time fallback')+'. '+session.locationSummary.zones.map(z=>z.name+': '+duration(z.durationMs)).join(' · ')):null,
      el('p',{},'Zone and instance changes do not split a group session. Recorded grouping uses companion group observations; inferred grouping uses combat participation and may miss joins or leaves between fights. Each encounter remains an individual fight.'))].filter(node=>node!==null));
}
function scopeExplorer(sessionId, encounterId) {
  const h = state.hierarchy;
  if (!h) return;
  const current = h.sessions.find(s => s.id === sessionId || s.encounters.some(e => e.encounterId === encounterId));
  const viewKey=current?.id||'overall';
  if(!state.explorerViews.has(viewKey))state.explorerViews.set(viewKey,{scrollTop:0,filter:'all',query:'',open:!window.matchMedia('(max-width:760px)').matches});
  const view=state.explorerViews.get(viewKey);
  view.organization ||= 'grouped';view.expandedNames ||= new Set();
  const nav = el('aside', {class:'scope-explorer', 'aria-label':'Browse sessions and encounters'});
  const overall = el('a', {href:'#/overall', class:'scope-home' + (!current ? ' selected' : ''), 'aria-current':!current?'page':undefined}, 'Overall', el('small',{},`${h.sessions.length} sessions · ${h.overall.reportCount} encounters`));
  const sessionSelect = select('Choose session', [['','All sessions'], ...h.sessions.map(s=>[s.id,`${s.name} · ${date(s.report.encounter.startAt)}`])], current?.id || '', value=>{location.hash=value?'#/session/'+value:'#/overall';});
  const list = el('div',{class:'scope-list','data-view-key':viewKey,onScroll:e=>{if(e.currentTarget.isConnected)view.scrollTop=e.currentTarget.scrollTop;},tabindex:'0','aria-label':current?'Encounters':'Sessions'});
  const rows = current ? current.encounters : h.sessions;
  let encounterFilter=view.filter, searchQuery=view.query;
  function draw(query=searchQuery) {
    searchQuery=query;view.query=query;view.filter=encounterFilter;
    const matches = rows.filter(row => (!current || encounterFilter==='all' || (encounterFilter==='damage'?row.rawMilli>0:encounterFilter==='boss'?encounterKind(row)==='boss':encounterFilter==='combat'?encounterKind(row)!=='boss':encounterScope(row)===encounterFilter)) && (current ? row.bossName+' '+encounterLabel(row) : row.name+' '+row.zones.join(' ')).toLowerCase().includes(query.toLowerCase()));
    const renderRow=row => current ?
      el('a',{href:`#/encounter/${row.encounterId}?revision=${row.revision}`,class:'scope-row fight-row '+(encounterKind(row)==='boss'?'fight-boss':'fight-combat')+(row.encounterId===encounterId?' selected':''),'aria-current':row.encounterId===encounterId?'page':undefined}, el('strong',{title:row.bossName},encounterTitle(row,rows)),fightTypeBadge(row),el('small',{},`${date(row.startAt)} · ${duration(row.durationMs)}`),el('span',{class:'scope-row-metrics'},`${encounterScope(row)} · ${row.rawMilli?compact(row.rawMilli/1000)+' damage':'No recorded damage'}`)) :
      el('a',{href:'#/session/'+row.id,class:'scope-row'},el('small',{class:'scope-kind'},row.kind.toUpperCase()+' SESSION'),el('strong',{},row.name),el('small',{},date(row.report.encounter.startAt)),el('span',{class:'scope-row-metrics'},`${row.encounters.length} encounters · ${row.report.actors.length} characters`),el('small',{},row.zones.join(' · ')));
    if(current&&view.organization==='grouped'){
      const groups=new Map();for(const row of matches){const key=row.bossName.trim().toLowerCase().replace(/\s+/g,' ');if(!groups.has(key))groups.set(key,[]);groups.get(key).push(row);}
      list.replaceChildren(...[...groups].sort((a,b)=>a[0].localeCompare(b[0])).map(([key,group])=>{
        if(group.length===1)return renderRow(group[0]);
        const kinds=new Set(group.map(encounterKind)),tone=kinds.size===1?(kinds.has('boss')?'fight-boss':'fight-combat'):'fight-mixed';
        return el('details',{class:'encounter-name-group '+tone,open:view.expandedNames.has(key),onToggle:e=>{if(!e.currentTarget.isConnected)return;if(e.currentTarget.open)view.expandedNames.add(key);else view.expandedNames.delete(key);}},
          el('summary',{},el('strong',{},group[0].bossName),el('small',{},group.length+' fights'+(kinds.size>1?' · Boss + unmarked':kinds.has('boss')?' · Boss':' · Non-boss / unmarked')+(group.some(e=>e.encounterId===encounterId)?' · Selected':''))),
          group.map(renderRow));
      }));
    }else list.replaceChildren(...matches.map(renderRow));
    if (!matches.length) list.append(el('p',{class:'muted'},'No matching '+(current?'encounters':'sessions')+'.'));
  }
  draw();
  nav.append(el('div',{class:'eyebrow'},'BROWSE COMBAT'),overall,el('label',{class:'scope-select'},'Session',sessionSelect));
  if (current) nav.append(el('a',{href:'#/session/'+current.id,class:'scope-home'+(!encounterId?' selected':''),'aria-current':!encounterId?'page':undefined},'Session overview',el('small',{},`${current.encounters.length} encounters · ${current.report.actors.length} characters`)));
  nav.append(el('details',{class:'scope-browser',open:view.open,onToggle:e=>{if(e.currentTarget.isConnected)view.open=e.currentTarget.open;}},el('summary',{class:'scope-list-heading'},current?'Encounters':'Sessions',el('span',{},String(rows.length))),el('input',{type:'search',placeholder:current?'Find an encounter…':'Find a session…','aria-label':current?'Find an encounter':'Find a session',value:searchQuery,onInput:e=>{view.scrollTop=0;draw(e.target.value);}}),current?select('Filter encounters',[['all','All encounters'],['boss','Bosses'],['combat','Non-boss / unmarked'],['personal','Personal'],['group','Group'],['damage','With recorded damage']],encounterFilter,v=>{encounterFilter=v;view.scrollTop=0;draw();}):null,current?select('Organize encounters',[['chronological','Chronological'],['grouped','Grouped by Encounter Name']],view.organization,v=>{view.organization=v;view.scrollTop=0;draw();list.scrollTop=0;}):null,list));
  const content=el('div',{class:'scope-content'},[...$('#main').childNodes]);
  $('#main').replaceChildren(el('div',{class:'analysis-layout'},nav,content));
  list.scrollTop=view.scrollTop;
}
function history() {
  const entries = state.entries, kills = entries.filter(e => e.outcome === 'kill'), totalDuration = entries.reduce((n, e) => n + e.durationMs, 0), roster = Math.max(0, ...entries.map(e => e.actorCount));
  const filtered = entries.filter(e => (!state.filter || e.bossName.toLowerCase().includes(state.filter.toLowerCase())) && (state.outcome === 'all' || e.outcome === state.outcome) && (state.model === 'all' || e.modelVersion === state.model) && (state.quality === 'all' || e.quality === state.quality) && (state.scope === 'all' || encounterScope(e) === state.scope) && (state.kind === 'all' || encounterKind(e) === state.kind));
  const actions = isPublic ? [] : [button('＋ Import log', importDialog, 'primary')];
  const top = heading('YOUR COMBAT, IN PERSPECTIVE', 'Every pull tells a story.', 'See the damage. Understand the support. Keep the whole encounter.', actions);
  const hero = el('section', { class: 'hero' }, el('div', {}, el('div', { class: 'eyebrow' }, 'BEYOND THE DAMAGE METER'), el('h2', {}, 'Good support deserves to be seen.'), el('p', {}, 'Estimated contribution pairs the damage you deal with the support you give and receive. Every adjustment has an equal, traceable credit.')), el('div', { class: 'orb', 'aria-hidden': 'true' }, '∞'));
  const stats = el('div', { class: 'stats' }, stat('Encounter reports', number(state.total), entries.some(e => e.synthetic) ? 'Includes labeled synthetic data' : 'Immutable encounter history'), stat('Boss kills', number(kills.length), 'Explicit boss kills in loaded history', true), stat('Time in combat', duration(totalDuration), 'Across loaded encounters'), stat('Largest roster', number(roster), 'Players & unresolved owners'));
  const toolbar = el('div', { class: 'toolbar' }, el('input', { class: 'search', type: 'search', placeholder: 'Search encounters…', value: state.filter, 'aria-label': 'Search encounter name', onInput: e => { state.filter = e.target.value; renderHistoryRows(); } }), select('Outcome', [['all', 'All outcomes'], ['kill', 'Kills'], ['wipe', 'Wipes'], ['incomplete', 'Incomplete'], ['ended', 'Ended']], state.outcome, v => { state.outcome = v; history(); }), select('Encounter type', [['all', 'All encounters'], ['boss', 'Boss encounters'], ['combat', 'Non-boss / unmarked']], state.kind, v => { state.kind = v; history(); }), select('Participation', [['all', 'Personal & group'], ['personal', 'Personal'], ['group', 'Group'], ['unknown', 'Unclassified']], state.scope, v => { state.scope = v; history(); }), select('Model', [['all', 'All models'], ...[...new Set(entries.map(e => e.modelVersion))].map(x => [x, x])], state.model, v => { state.model = v; history(); }), select('Quality', [['all', 'All quality'], ['complete', 'Complete'], ['partial', 'Partial'], ['invalid', 'Invalid'], ['estimated', 'Estimated']], state.quality, v => { state.quality = v; history(); }));
  const list = el('div', { id: 'history-rows' });
  $('#main').replaceChildren(top, hero, stats, el('div', { class: 'section-head' }, el('h2', {}, 'Encounter history', el('span', { class: 'count' }, `${state.total} reports`)), el('span', { class: 'subtext' }, isShared ? 'Shared encounter snapshots' : isPublic ? 'Public, pseudonymous reports' : 'Saved on this computer')), toolbar, list);
  renderHistoryRows();
  if (!isPublic && state.session?.watch?.active) {
    const watch = state.session.watch;
    const title = watch.state === 'waiting-for-log' ? 'Waiting for your first combat log' : watch.state === 'error' ? 'Combat-log capture needs attention' : 'Watching your game logs';
    const message = watch.state === 'waiting-for-log' ? 'No WoWCombatLog file exists yet. In the game, type /combatlog once and confirm logging is enabled, then enter combat. New files are detected automatically.' : `${watch.files.length} log file(s) · ${watch.state.replaceAll('-', ' ')} · ${number(watch.files.reduce((n, f) => n + (f.archivedBytes || 0), 0))} bytes archived. Personal and group combat is saved after 8 seconds without combat activity. Boss markers take precedence; an idle end does not prove a kill or wipe. Real-log parsing remains experimental.`;
    top.after(el('section', { class: 'notice info', 'aria-label': 'Game log capture status' }, el('h3', {}, title), el('p', {}, message), el('div', { class: 'small' }, watch.directory), watch.error ? el('div', { class: 'danger' }, watch.error.replaceAll('-', ' ')) : null));
  }
  if (entries.length && !isPublic) $('#main').append(el('p', { class: 'note' }, '✓ Raw bytes retained indefinitely. Importing a log never publishes it.'));
  if (isPublic ? state.loadedPages < state.manifest.catalogPages.length : state.nextCursor !== null) $('#main').append(el('div', { class: 'pagination' }, button('Load more encounters', loadMore)));
  function renderHistoryRows() {
    const visible = entries.filter(e => (!state.filter || e.bossName.toLowerCase().includes(state.filter.toLowerCase())) && (state.outcome === 'all' || e.outcome === state.outcome) && (state.model === 'all' || e.modelVersion === state.model) && (state.quality === 'all' || e.quality === state.quality) && (state.scope === 'all' || encounterScope(e) === state.scope) && (state.kind === 'all' || encounterKind(e) === state.kind));
    if (!visible.length) { list.replaceChildren(el('div', { class: 'table-wrap empty' }, el('h2', {}, entries.length ? 'No encounters match these filters.' : 'Your next encounter starts here.'), el('p', {}, entries.length ? 'Try a different encounter, participation type or outcome.' : isPublic ? 'No encounters have been published yet.' : 'Import a log, or explore three synthetic encounters to see the reporting, support ledger and privacy preview in action.'), !entries.length && !isPublic ? button('Explore synthetic demo', addDemo, 'primary') : null)); return; }
    list.replaceChildren(table(['Encounter', 'Outcome', 'Duration', 'Observed actors', 'Captured', isPublic ? 'Model' : 'Local status', ''], visible.map(e => [el('div', { class: 'boss-cell' }, el('span', { class: 'boss-icon ' + e.outcome, 'aria-hidden': 'true' }, '◇'), el('div', {}, button(encounterTitle(e), () => { location.hash = `#/encounter/${e.encounterId}?revision=${e.revision}`; }, 'row-link boss-name '+(encounterKind(e)==='boss'?'fight-boss':'fight-combat')), el('div', { class: 'boss-meta' }, encounterLabel(e), e.difficultyId !== null ? ` · Difficulty ${e.difficultyId}` : '', e.synthetic ? el('span', { class: 'tag' }, 'SYNTHETIC') : null))), badge(e.outcome), duration(e.durationMs), `${e.actorCount} actors`, el('span', { title: e.startAt || 'Date unknown' }, date(e.startAt)), isPublic ? el('span', { class: 'subtext' }, 'Estimated') : el('span', { class: 'saved' }, e.quality === 'complete' ? 'Saved' : 'Saved · ' + e.quality), el('a', { href: `#/encounter/${e.encounterId}?revision=${e.revision}`, 'aria-label': `View ${e.bossName}` }, '↗')])));
  }
}
function checkDisplayReport(r) {
  if (r.schemaVersion !== '1.0.0' || !Array.isArray(r.actors) || !Array.isArray(r.supportEdges)) throw new Error('Unsupported report version');
  if (isPublic && (r.local || !r.publication)) throw new Error('Invalid public report');
  const actors = new Set(r.actors.map(a => a.id)); if (actors.size !== r.actors.length) throw new Error('Duplicate actors');
  let raw = 0, contribution = 0, received = 0, given = 0;
  for (const a of r.actors) { const m = a.metrics; if (Object.values(m).some(v => !Number.isSafeInteger(v) || v < 0) || m.ownMilli !== m.rawMilli - m.receivedMilli || m.contributionMilli !== m.ownMilli + m.givenMilli) throw new Error('Invalid report arithmetic'); raw += m.rawMilli; contribution += m.contributionMilli; received += m.receivedMilli; given += m.givenMilli; }
  if (raw !== contribution || received !== given || raw !== r.totals.rawMilli) throw new Error('Report conservation failed');
  for (const edge of r.supportEdges) if (edge.providerId === edge.recipientId || !actors.has(edge.providerId) || !actors.has(edge.recipientId)) throw new Error('Invalid support ledger');
}
async function encounter(id, revision) {
  let r;
  if(isShared){r=state.sharedReports.find(x=>x.encounterId===id&&(!revision||x.revision===revision));if(!r)throw new Error('Encounter not found in this snapshot');}
  else if (isPublic) {
    let entry = state.entries.find(e => e.encounterId === id && (!revision || e.revision === revision));
    while (!entry && state.loadedPages < state.manifest.catalogPages.length) { const p = state.manifest.catalogPages[state.loadedPages++]; state.entries.push(...await verifiedJson(p.path, p.sha256)); entry = state.entries.find(e => e.encounterId === id && (!revision || e.revision === revision)); }
    if (!entry) throw new Error('Encounter not found in this deployment'); r = await verifiedJson(entry.path, entry.sha256);
  } else r = await api(`reports/${id}/${revision}`);
  checkDisplayReport(r); state.report = r;
  r=CharacterDetails.damageMode(r,state.damageMode);
  const dps = (metric, key) => r.encounter.durationMs ? number(metric[key] / r.encounter.durationMs) : '—';
  const synthetic = r.completeness.warnings.some(w => w.code === 'synthetic-data');
  const actions = isPublic ? [] : [button('Download JSON', () => download(state.report, `encounter-${id.slice(0, 10)}.json`)), button('Preview publication', () => publicationPreview(state.report))];
  const headingNode = heading('ENCOUNTER REPORT', encounterTitle({...r.encounter,encounterId:r.encounterId}), `${date(r.encounter.startAt)} · ${duration(r.encounter.durationMs)} · ${r.actors.length} observed actors · ${encounterLabel(r.encounter)}`, actions);
  const reportRows = el('div'); let sortKey = 'contributionMilli';
  const renderActors = () => reportRows.replaceChildren(characterPanels(r, sortKey));
  const parent = state.hierarchy?.sessions.find(s=>s.encounters.some(e=>e.encounterId===id));
  $('#main').replaceChildren(el('nav', { class: 'scope-breadcrumbs', 'aria-label': 'Encounter hierarchy' }, el('a', { href: '#/overall' }, 'Overall'), ' → ', parent ? el('a', { href: '#/session/' + parent.id }, parent.name) : el('a', {href:'#/history'}, 'Encounters'), ' → ', r.encounter.bossName), headingNode, el('div', { class: 'detail-top' }, fightTypeBadge(r.encounter),badge(r.encounter.outcome), synthetic ? el('span', { class: 'tag' }, 'SYNTHETIC DATA') : null, el('span', {}, r.completeness.status + ' report'), el('span', {}, isShared ? 'Shared from the local parser' : isPublic ? 'Public timing shifted to minute precision' : 'Immutable local record')), ...(r.completeness.status !== 'complete' ? [el('div', { class: 'notice' }, isShared?'This report is incomplete or uses an experimental parser. Interpret its measurements with the recorded limitations.':'This report is incomplete or uses an experimental parser. It is retained locally and cannot be published.')] : []),
    el('details', { class: 'scope-notes' }, el('summary', {}, 'Encounter details & participation'), el('p', {}, encounterLabel(r.encounter)), el('p', {}, r.encounter.details ? (r.encounter.details.boundary === 'inactivity' ? 'Boundary: first observed attack through last combat activity; closed after an 8-second quiet period. Outcome is unknown, not a confirmed kill or wipe.' : r.encounter.details.boundary === 'encounter-markers' ? 'Boundary: explicit boss encounter markers.' : 'Boundary: log ended before a quiet period could confirm the end of combat.') : 'Older report: participation classification was not recorded.'), el('p', {}, 'Participation is based on observed self/party/raid flags. Personal means no party or raid participant was observed; it does not prove you were ungrouped. Observed actors include damage dealers and players seen receiving attacks or healing. This is not a full group roster.'), el('p', {}, 'Observed participants: ' + (r.actors.map(a => a.displayName).join(', ') || 'None identified')), el('p', {}, 'Targets: ' + (r.targets.map(t => t.name).join(', ') || 'None identified'))),
    el('div', { class: 'stats' }, stat('Observed damage', number(r.totals.rawMilli / 1000), state.damageMode==='basic'?'Logged damage; excludes absorption':'Logged + absorbed damage'), stat('Encounter DPS', dps(r.totals, 'rawMilli'), 'All eligible hostile targets'), ...(state.damageMode==='basic'?[]:[stat('Modeled support', number(r.totals.givenMilli / 1000), 'Damage reassigned, never added', true), stat('Support share',r.totals.rawMilli?(100*r.totals.givenMilli/r.totals.rawMilli).toFixed(1)+'%':'—','Estimated share reassigned') ])),
    enemyDamageView(r),enemyAuraView(r),
    el('div', { class: 'section-head' }, el('h2', {}, 'Within this encounter'), select('Sort players', [['contributionMilli', 'Sort: contribution'], ['rawMilli', 'Sort: raw damage'], ['givenMilli', 'Sort: support given']], sortKey, v => { sortKey = v; renderActors(); })), reportRows,
    el('div', { class: 'formula',hidden:state.damageMode==='basic' }, el('div', {}, el('strong', {}, 'One encounter. A balanced ledger.'), el('p', {}, 'Support received is credited to its provider. Raw damage includes absorption and is not necessarily target health removed.')), el('div', { class: 'formula-equation' }, 'Raw − received + given = contribution')),
    el('div', { class: 'panels' }, el('section', { class: 'panel',hidden:state.damageMode==='basic' }, el('h2', {}, 'Support ledger'), r.supportEdges.length ? encounterSupport(r) : el('p', {}, 'No supported external effects were attributed. Zero modeled support does not establish zero real support.')),
    el('details', { class: 'panel' }, el('summary', {}, 'Model & evidence'), el('p', {}, r.provenance.modelVersion), r.provenance.upstreamCommit ? el('p',{},'Forever Combat Reader · '+r.provenance.upstreamCommit.slice(0,12)+' · estimated, frozen at encounter finalization') : el('p',{},'No external support engine recorded for this revision.'), el('p', {}, 'Recognized-candidate coverage: ' + (r.completeness.attributionCoverage === null ? 'unavailable' : Math.round(r.completeness.attributionCoverage * 100) + '%') + '. This does not measure accuracy or coverage of unseen support.'), el('ul', { class: 'warning-list' }, r.completeness.warnings.map(w => el('li', {}, `${w.code.replaceAll('-', ' ')}${w.count > 1 ? ` (${w.count})` : ''}`))))));
  renderActors();
}
function basicPlayerDetail(r,a,mount,initialView){
  const detail=el('div',{class:'character-detail'}),body=el('div');let target='all',view=initialView,units=state.rankingUnits||'rate';
  const seconds=(r.actorDurations?.[a.id]??r.encounter.durationMs)/1000;
  const name=id=>r.targets.find(t=>t.id===id)?.name||'Unknown target';
  const draw=()=>{
    const b=CharacterDetails.breakdown(r,a.id,target,true),fmt=n=>{const v=CharacterDetails.metricValue(r,a.id,n/1000,units);return v===null?'—':units==='damage'?number(v):v.toFixed(1);},suffix=units==='damage'?'Damage':units==='alive'?'DPS while alive':'DPS';
    if(['Healing','Survival','Mana','Character','Auras'].includes(view)){body.replaceChildren(view==='Auras'?auraView(r,a.id):view==='Character'?identityView(a):view==='Mana'?manaView(r,a):careView(r,a,view));return;}
    const intro=el('p',{class:'subtext'},'Direct logged damage including owned pets. Amounts use the selected units above.');
    if(view==='Targets'){body.replaceChildren(intro,table(['Target',suffix,'Hits'],b.targets.sort((x,y)=>y.rawMilli-x.rawMilli).map(x=>[name(x.targetId),fmt(x.rawMilli),number(x.hits)]),[1,2]));return;}
    body.replaceChildren(intro,el('div',{class:'stats'},stat(suffix,fmt(b.rawMilli),'Direct logged damage'),stat('Damage done',number(b.rawMilli/1000),'Includes owned pets')),el('div',{class:'ability-list'},b.abilities.sort((x,y)=>y.rawMilli-x.rawMilli).map(x=>el('details',{class:'enemy-source'},el('summary',{},el('span',{class:'spell-cell'},el('img',{class:'spell-icon',src:'./spell-icons/'+x.spellId+'.jpg',alt:'',loading:'lazy',onError:e=>{e.currentTarget.hidden=true;}}),x.spellName+(x.sourcePetId?' · '+(r.pets.find(p=>p.id===x.sourcePetId)?.displayName||'Pet'):'')),' · '+fmt(x.rawMilli)+' '+suffix),table(['Target',suffix,'Hits','Crits'],x.targets.map(t=>[name(t.targetId),fmt(t.rawMilli),number(t.hits),number(t.crits)]),[1,2,3])))));
  };
  detail.append(el('div',{class:'ranking-controls'},select('Character breakdown',[['Abilities','Abilities'],['Targets','Targets'],['Healing','Healing'],['Survival','Damage mitigation'],['Mana','Mana restoration'],['Auras','Buffs & Debuffs'],['Character','Character']],view,v=>{view=v;draw();}),select('Character target',[['all','All targets'],...r.targets.map(t=>[t.id,t.name])],target,v=>{target=v;draw();})),body);draw();
  if(mount)mount.replaceChildren(detail);else modal(a.displayName,detail);
}
function playerDetail(r, a, mount = null, initialView = 'Abilities') {
  if(r.damageMode==='basic')return basicPlayerDetail(r,a,mount,initialView);
  const detail = el('div', { class: 'character-detail' });
  state.detailSelections ||= {}; const saved=state.detailSelections[a.id]||{};
  let targetId = r.targets.some(t=>t.id===saved.targetId)?saved.targetId:'all', sortKey = saved.sortKey||'ownMilli', selectedView = initialView==='Abilities'?(saved.selectedView||initialView):initialView;
  const pct = value => value === null ? '—' : (value * 100).toFixed(1) + '%';
  const amount = milli => number(milli / 1000);
  const actorTime = state.rankingUnits==='alive'?(r.aggregate?r.actorAliveDurations?.[a.id]:r.life?.rows.find(x=>x.actorId===a.id)?.aliveMs):(r.actorDurations?.[a.id] ?? r.encounter.durationMs);
  const dps = milli => actorTime ? (milli / actorTime).toFixed(1) : '—';
  const actorName = id => shortName(r.actors.find(x => x.id === id)?.displayName || 'Unknown participant');
  const targetName = id => r.targets.find(x => x.id === id)?.name || 'Unknown target';
  const school = mask => [[1,'Physical'],[2,'Holy'],[4,'Fire'],[8,'Nature'],[16,'Frost'],[32,'Shadow'],[64,'Arcane']].filter(([bit]) => mask & bit).map(([,name]) => name).join(' / ');
  const spellCell = (id, name, note) => el('div', { class: 'spell-cell' }, el('img', { class: 'spell-icon', width: 36, height: 36, alt: '', loading: 'lazy', src: './spell-icons/' + id + '.jpg', onError: event => { event.currentTarget.hidden = true; } }), el('div', {}, el('strong', {}, name), el('div', { class: 'subtext' }, note || (id ? 'Spell ' + id : 'Basic attack'))));
  function render() {
    state.detailSelections[a.id]={targetId,sortKey,selectedView};
    const b = CharacterDetails.breakdown(r, a.id, targetId, true), list = [...b.abilities].sort((x,y) => y[sortKey] - x[sortKey] || x.spellName.localeCompare(y.spellName));
    const hitCount = list.reduce((n,x) => n+x.hits,0), critCount = list.reduce((n,x) => n+x.crits,0);
    const supportTable = (edges, direction) => {
      const grouped=new Map();
      for(const edge of edges){const who=direction==='given'?edge.recipientId:edge.providerId,key=JSON.stringify([who,edge.effectId]);if(!grouped.has(key))grouped.set(key,{who,effect:edge.effectId,damage:0,events:0});const row=grouped.get(key);row.damage+=edge.damageMilli;row.events+=edge.evidenceCount;}
      return grouped.size?table([direction==='given'?'Recipient':'Provider','Support effect','Estimated credit','Credit DPS','Damage events'],[...grouped.values()].sort((a,b)=>b.damage-a.damage).map(e=>[actorName(e.who),e.effect.startsWith('upstream:')?e.effect.slice(9):'Combined modeled effects',amount(e.damage),dps(e.damage),number(e.events)]),[2,3,4]):el('p',{class:'muted'},'No modeled support '+direction+' for this selection. This does not establish zero actual support.');
    };
    detail.replaceChildren(
      el('p', { class: 'muted' }, r.encounter.bossName + ' · ' + (actorTime==null?'Unavailable':duration(actorTime)) + (state.rankingUnits==='alive'?' estimated time alive':' observed encounter time') + (r.aggregate ? ' · ' + (r.actorEncounterCounts[a.id] || 0) + ' encounters' : ' · ' + encounterLabel(r.encounter))),
      el('div', { class: 'toolbar' }, select('Character target', [['all','All targets'], ...r.targets.map(t => [t.id,t.name])], targetId, v => { targetId=v; render(); }), select('Ability sort', [['ownMilli','Sort: own contribution'],['rawMilli','Sort: raw damage'],['hits','Sort: hits'],['receivedMilli','Sort: support received']], sortKey, v => { sortKey=v; render(); })),
      el('div', { class: 'character-stats' }, stat('Raw damage', amount(b.rawMilli), dps(b.rawMilli) + ' DPS'), stat('Support received', amount(b.receivedMilli), 'Subtracted from raw damage'), stat('Own contribution', amount(b.ownMilli), dps(b.ownMilli) + ' DPS', true), stat('Support given', amount(b.givenMilli), 'Credited through others’ attacks'), stat('Net contribution', amount(b.contributionMilli), dps(b.contributionMilli) + ' DPS', true), stat('Hits / crit rate', number(hitCount) + ' / ' + pct(hitCount ? critCount/hitCount : null), number(critCount) + ' critical damage events')),
      el('h3', {}, 'Contribution by damaging ability'),
      el('p', { class: 'subtext' }, 'Own contribution = raw damage − support received. Support given is listed separately below; adding it to own contribution matches the character total. DPS uses encounter time where this character was observed; overlapping timed encounters count once. Expand an ability for its hit, mitigation, target and pet details.'),
      list.length ? el('div', { class: 'ability-list' }, list.map(x => {
        const petName = x.sourcePetId ? r.pets.find(p => p.id === x.sourcePetId)?.displayName || 'Pet' : null;
        const share = b.ownMilli ? x.ownMilli / b.ownMilli : null;
        return el('details', { class: 'ability-item', style:`--ability-share:${Math.max(0,share||0)*100}%` }, el('summary', {}, spellCell(x.spellId, x.spellName, school(x.schoolMask) + (petName ? ' · Pet/totem: ' + petName : '')), el('span', { class: 'ability-value' }, amount(x.ownMilli), el('small', {}, 'own contribution')), el('span', { class: 'ability-value' }, dps(x.ownMilli), el('small', {}, 'own DPS')), el('span', { class: 'ability-value' }, pct(share), el('small', {}, 'of own contribution'))),
          el('div', { class: 'ability-body' }, table(['Raw damage','Received','Own contribution','Hits','Crits','Crit rate','Average hit'], [[amount(x.rawMilli),amount(x.receivedMilli),amount(x.ownMilli),number(x.hits),number(x.crits),pct(x.critRate),x.averageHit === null ? '—' : number(x.averageHit)]], [0,1,2,3,4,5,6]),
          el('p', { class: 'note' }, (x.rankIds?.length>1?'Combined spell IDs: '+x.rankIds.join(', ')+'. ':'')+'Logged amount: ' + number(x.loggedAmount) + ' · Absorbed: ' + number(x.absorbedAmount) + ' · Overkill: ' + number(x.overkillAmount) + ' · Resisted: ' + number(x.resistedAmount) + ' · Blocked: ' + number(x.blockedAmount) + '. Average hit includes absorbed damage. Overkill is shown separately and remains in the logged damage basis.'),
          table(['Target','Spell ID','Raw damage','Received','Own contribution','Hits','Crits'], x.targets.map(t => [targetName(t.targetId),t.spellId,amount(t.rawMilli),amount(t.receivedMilli),amount(t.ownMilli),number(t.hits),number(t.crits)]), [1,2,3,4,5])));
      })) : el('p', { class: 'muted' }, 'No outgoing damage was recorded for this character and target selection.'),
      el('h3', { class: 'character-section' }, 'Target breakdown'),
      b.targets.length ? table(['Target','Raw damage','Own contribution','Own DPS','Hits'], b.targets.map(t => [targetName(t.targetId),amount(t.rawMilli),amount(t.rawMilli-t.receivedMilli),dps(t.rawMilli-t.receivedMilli),number(t.hits)]),[1,2,3,4]) : el('p', {class:'muted'}, 'No outgoing target damage recorded.'),
      el('h3', { class: 'character-section' }, 'Support received'), supportTable(b.received,'received'),
      el('h3', { class: 'character-section' }, 'Support given'), supportTable(b.given,'given'),
      el('div', { class: 'notice info character-section' }, 'Received is the estimated damage added by other characters’ effects. Given is the same credit on the provider’s side. Real-log estimates use the pinned Forever Combat Reader engine with per-attack budget checks; aura, armor, attack-power and crit assumptions apply. Unseen or unsupported buffs remain unattributed. Synthetic reports retain their separate test model.'),
      el('p', { class: 'note' }, 'Cast counts, outgoing miss rates and casting-active DPS are not available in these saved reports. Hits are damage events and can include periodic ticks. Icons are matched by spell ID and name from Wowhead Forever and cached locally; ? means no matching icon is available.'));
    const nodes=[...detail.children];
    const abilityStart=nodes.findIndex(n=>n.tagName==='H3');
    const targetStart=nodes.findIndex(n=>n.textContent==='Target breakdown');
    const supportStart=nodes.findIndex(n=>n.textContent==='Support received' && n.tagName==='H3');
    const notesStart=nodes.findIndex(n=>n.classList.contains('notice'));
    const views={Abilities:nodes.slice(abilityStart,targetStart),Targets:nodes.slice(targetStart,supportStart),Support:nodes.slice(supportStart,notesStart),Notes:[nodes[0],nodes[abilityStart+1],...nodes.slice(notesStart)]};
    views.Mana=[manaView(r,a)];
    views['Buffs & Debuffs']=[auraView(r,a.id)];
    views.Character=[identityView(a)];
    views.Healing=[careView(r,a,'Healing')]; views.Survival=[careView(r,a,'Survival')];
    if(r.aggregate&&r.care&&r.care.reportCount<r.reportCount){const message=`Measurements available for ${r.care.reportCount} of ${r.reportCount} reports; other reports are unavailable, not zero.`;views.Healing.unshift(el('p',{class:'notice'},message));views.Survival.unshift(el('p',{class:'notice'},message));}
    views.Support=[el('div',{class:'support-pair'},supportSummary(r,b.received,'received'),supportSummary(r,b.given,'given')),el('details',{},el('summary',{},'All support transfers by effect'),views.Support)];
    views.Support.unshift(el('p',{class:'subtext'},'Estimated support: received is deducted from the damage dealer and the same amount is given to the provider. Buff names below identify the credited effect. Missing aura evidence and unsupported mechanics remain unattributed.'));
    const pets=r.pets.filter(p=>p.ownerId===a.id || b.abilities.some(x=>x.sourcePetId===p.id));
    if(pets.length) views['Pets & totems']=[el('p',{class:'subtext'},'Damage below is already included in this character’s damage and DPS. It is not added a second time.'),table(['Pet / totem','Raw damage','DPS','Hits'],pets.map(p=>{const rows=b.abilities.filter(x=>x.sourcePetId===p.id),raw=rows.reduce((n,x)=>n+x.rawMilli,0);return [p.displayName,amount(raw),dps(raw),number(rows.reduce((n,x)=>n+x.hits,0))];}),[1,2,3])];
    views.Abilities=views.Abilities.filter(n=>n!==nodes[abilityStart+1]);
    const contributionChart=waterfall(b);
    const body=el('div',{class:'breakdown-view'}),tabs=el('div',{class:'breakdown-tabs','aria-label':'Character breakdown views'});
    const show=name=>{if(!views[name])name='Abilities';selectedView=name;const careSelected=['Healing','Survival','Character','Mana','Buffs & Debuffs'].includes(name);contributionChart.hidden=careSelected;nodes[1].hidden=careSelected;nodes[2].hidden=careSelected;state.detailSelections[a.id]={targetId,sortKey,selectedView};body.replaceChildren(...views[name]);for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.textContent===name));};
    for(const name of Object.keys(views)) tabs.append(button(name,()=>show(name)));
    detail.replaceChildren(tabs,contributionChart,nodes[1],nodes[2],body);show(selectedView);

  }
  render();
  const content = [detail];
  if (!isPublic && !r.aggregate) { const recipient = el('input', { type: 'text', placeholder: 'Name or Name-Realm', value: a.displayName, 'aria-label': 'Whisper recipient' }); const output = el('div'); content.push(el('hr', { class: 'divider' }), el('h3', {}, 'A draft, never an automatic message'), el('p', { class: 'subtext' }, 'Choose the in-game recipient, review each part, then copy and send it yourself.'), el('div', { class: 'actions' }, recipient, button('Prepare whisper', async () => {
    const result = await api(`reports/${r.encounterId}/${r.revision}/whisper`, { actorId: a.id, recipient: recipient.value });
    output.replaceChildren(...result.parts.map(p => { const text = el('textarea', { class: 'draft', readonly: true, 'aria-label': 'Whisper draft' }, p.command); return el('div', {}, text, el('div', { class: 'actions' }, button('Copy message', () => copy(p.message, text)), button('Copy /w command', () => copy(p.command, text))), el('p', { class: 'note' }, `${p.bytes} UTF-8 bytes · sending remains manual`)); }));
  }, 'primary')), output); }
  if (content.length > 1) { const draft=el('details',{class:'scope-notes'},el('summary',{},'Prepare a whisper summary'),content.splice(1)); content.push(draft); }
  if (mount) { mount.replaceChildren(...content); return; }
  modal(a.displayName, ...content); $('#modal').classList.add('character-modal');
}
async function copy(text, fallback) { try { await navigator.clipboard.writeText(text); toast('Copied to clipboard. Nothing was sent.'); } catch { fallback.focus(); fallback.select(); toast('Select and copy the draft manually.'); } }
function download(value, filename) { const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' })); const a = el('a', { href: url, download: filename }); a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
async function publicationPreview(r) {
  const preview = await api(`reports/${r.encounterId}/${r.revision}/preview`, {});
  const consent = el('input', { type: 'checkbox' }); const actions = [button('Download sanitized JSON', () => download(preview.report, `${preview.report.revision}.json`))];
  if (state.session.publishing.enabled) actions.push(button('Approve this public upload', async () => { if (!consent.checked) throw new Error('Review the public-data notice and check the acknowledgement.'); const job = await api(`reports/${r.encounterId}/${r.revision}/publish`, { policyFingerprint: preview.policyFingerprint, payloadSha256: preview.payloadSha256, confirmPublic: true }); $('#modal').close(); toast('Approved. Upload state: ' + job.state); }, 'primary'));
  modal('Review the public report', el('div', { class: 'notice' }, preview.privacyNotice), el('p', { class: 'subtext' }, `${number(preview.bytes)} bytes · destination: ${preview.destination ? preview.destination.owner + '/' + preview.destination.repo + ' @ ' + preview.destination.branch : 'not configured'}`), el('pre', { class: 'code' }, JSON.stringify(preview.report, null, 2)), el('label', { class: 'check' }, consent, 'I have reviewed this payload and approve sharing it publicly.'), el('div', { class: 'actions' }, actions));
}
async function publishing() {
  if (isPublic) return guide();
  const status = await api('publishing/status'); state.session.publishing = status;
  const owner = el('input', { value: status.destination?.owner || '', placeholder: 'your-account', required: true }), repo = el('input', { value: status.destination?.repo || '', placeholder: 'encounter-history', required: true }), branch = el('input', { value: status.destination?.branch || 'main', required: true });
  const enabled = el('input', { type: 'checkbox' }); enabled.checked = status.enabled;
  const settings = el('section', { class: 'panel' }, el('h2', {}, 'Your publishing destination'), el('p', {}, 'Use a public repository you control. Install the provided Pages workflow separately. Each encounter still requires its own reviewed approval.'), el('div', { class: 'form-grid' }, el('label', {}, 'GitHub owner', owner), el('label', {}, 'Repository', repo), el('label', { class: 'full' }, 'Branch', branch)), el('label', { class: 'check' }, enabled, 'Enable individually approved uploads'), button('Save publishing settings', async () => { await api('settings', { enabled: enabled.checked, destination: owner.value && repo.value ? { owner: owner.value.trim(), repo: repo.value.trim(), branch: branch.value.trim() } : null }); toast('Settings saved. Old pending jobs were cancelled.'); await publishing(); }, 'primary'));
  const statusPanel = el('section', { class: 'panel' }, el('h2', {}, 'Separate states. Clear boundaries.'), ...[['Local archive', 'Always retained'], ['Publication policy', status.enabled ? 'Approve each encounter' : 'Disabled'], ['Session credential', status.tokenStatus], ['Deployment visibility', 'Not automatically verified']].map(([k, v]) => el('div', { class: 'status-line' }, el('span', {}, k), el('strong', {}, v))), el('hr', { class: 'divider' }), el('p', {}, 'Supply a fine-grained token using the FCR_GITHUB_TOKEN environment variable before launch. The browser never receives the token.'), el('p', {}, 'An uploaded report is not necessarily deployed. Check the Pages site after Actions completes.'));
  $('#main').replaceChildren(heading('SHARE DELIBERATELY', 'Publishing', 'Local first. Public only when you choose.'), el('div', { class: 'notice' }, 'Public Git history and downloaded copies can outlive deletion. Disabling uploads does not retract reports already published.'), el('div', { class: 'panels' }, settings, statusPanel), el('hr', { class: 'divider' }), el('div', { class: 'section-head' }, el('h2', {}, 'Durable outbox')), status.jobs.length ? table(['Report', 'State', 'Attempts', 'Next attempt', ''], status.jobs.map(j => [j.publicEncounterId.slice(0, 12), el('span', { class: j.state === 'blocked' ? 'danger' : '' }, j.state, j.lastErrorCode ? ' · ' + j.lastErrorCode : ''), String(j.attempts), j.nextAttemptAt ? date(j.nextAttemptAt) : '—', el('div', { class: 'actions' }, ...(!['uploaded', 'visible', 'uploading'].includes(j.state) ? [button('Retry', async () => { await api(`outbox/${j.jobId}/retry`, {}); await publishing(); }), button('Cancel', async () => { await api(`outbox/${j.jobId}/cancel`, {}); await publishing(); })] : []))])) : el('div', { class: 'table-wrap empty' }, el('h2', {}, 'Nothing queued.'), el('p', {}, 'Open a complete report and preview its sanitized JSON to approve an upload.')));
}
function guide() {
  const cards = [
    ['01 / Keep the evidence', 'Import a log to archive its exact bytes. Original files are never deleted. The CLI can verify archives and restore a byte-identical copy. Back up the full local data directory, including its private identity key.'],
    ['02 / Read the ledger', 'Raw damage is logged damage plus absorption. Own damage subtracts modeled support received. Estimated contribution then adds support given. Every transfer is bounded, paired and conserved.'],
    ['03 / Understand the limits', 'This original build is an implementation preview. Real support estimates use the pinned external Forever Combat Reader engine when configured. Buffs, armor, attack power and crit credits depend on observed auras and cached spell data. Unsupported events, ambiguous sources and excessive per-hit estimates are omitted and flagged. These are estimates, not measured counterfactual damage.'],
    ['04 / Share a reviewed report', 'Pseudonymous projection replaces player identities, removes local provenance and shifts timestamps. It reduces direct exposure but does not guarantee anonymity. Review the entire payload before approving each upload.'],
    ['05 / Send a personal summary', 'Choose a player in an encounter, enter a valid game recipient and generate a whisper. Copy one reviewed part at a time. This app cannot send chat, focus the game or automate game input.'],
    ['06 / Run it independently', 'The local service keeps working without this browser open. For ongoing file watching, launch: node server.js --watch "C:\\path\\WoWCombatLog.txt". Close the service before running CLI maintenance commands.']
  ];
  $('#main').replaceChildren(heading('KNOW WHAT THE NUMBERS MEAN', 'Field guide', 'A transparent model is more useful than a mysterious score.'), el('div', { class: 'guide-grid' }, cards.map(([title, text]) => el('section', { class: 'panel' }, el('h2', {}, title), el('p', {}, text)))), ...(!isPublic ? [el('hr', { class: 'divider' }), button('Load synthetic demo', addDemo, 'primary')] : []));
}
async function route() {
  const previousList=$('.scope-list[data-view-key]');
  if(previousList){const view=state.explorerViews.get(previousList.dataset.viewKey);if(view)view.scrollTop=previousList.scrollTop;}
  const hash = location.hash || '#/overall'; const page = hash.startsWith('#/publishing') ? 'publishing' : hash.startsWith('#/guide') ? 'guide' : 'history';
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('active', a.dataset.nav === page)); $('#crumb').textContent = page === 'publishing' ? 'Publishing' : page === 'guide' ? 'Field guide' : hash.startsWith('#/encounter') ? 'Encounter report' : 'Encounter history';
  const sessionMatch = /^#\/session\/([a-f0-9]{64})$/.exec(hash);
  const match = /^#\/encounter\/([a-f0-9]{64})(?:\?revision=([a-f0-9]{64}))?$/.exec(hash);
  try { if (match) await encounter(match[1], match[2]); else if (page === 'publishing') await publishing(); else if (page === 'guide') guide(); else if ((!isPublic || isShared) && hash !== '#/encounters') scopePage(sessionMatch?.[1]); else history(); if ((!isPublic || isShared) && (match || (page === 'history' && hash !== '#/encounters'))) scopeExplorer(sessionMatch?.[1],match?.[1]); } catch (e) { toast(e.message); if (!$('#main').children.length) $('#main').append(el('div', { class: 'empty' }, el('h2', {}, 'Report unavailable'), el('p', {}, e.message))); }
}
function schedule() { clearTimeout(state.timer); if (document.hidden) return; const delay = state.failures ? Math.min(900000, 120000 * 2 ** (state.failures - 1)) : 60000 * (.9 + Math.random() * .2); state.timer = setTimeout(async () => { try { await refresh(); } catch { state.failures++; $('#connection').textContent = 'Offline · previous view retained'; } schedule(); }, delay); }
$('#refresh').onclick = async () => { try { await refresh(true); toast('History refreshed.'); } catch (e) { toast(e.message); } schedule(); };
window.addEventListener('hashchange', route);
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - state.lastCheck > 30000) refresh().catch(() => { $('#connection').textContent = 'Offline · previous view retained'; }); schedule(); });
window.addEventListener('focus', () => { if (!document.hidden && Date.now() - state.lastCheck > 30000) refresh().catch(() => {}); });
(async () => { document.body.classList.toggle('public', isPublic); if (isPublic) $('#mode-badge').textContent = isShared?'SHARED DASHBOARD':'PUBLIC DASHBOARD'; try { if (!isPublic) state.session = await api('session'); await refresh(true); } catch (e) { $('#main').replaceChildren(el('div', { class: 'empty' }, el('h2', {}, 'Unable to connect'), el('p', {}, e.message), el('p', {}, isPublic ? 'The first deployment may still be in progress.' : 'Start the local server and open its loopback address.'))); } schedule(); })();
