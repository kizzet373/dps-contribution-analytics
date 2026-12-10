'use strict';
(function(root){
  function fightKind(e){return e.details?.kind==='boss'||(e.details?.kind!=='combat'&&e.bossId!==null&&e.bossId!==undefined)?'boss':'combat';}
  function fightLabels(entries){
    const counts=new Map(),labels=new Map(),seen=new Set();
    const sorted=[...entries].sort((a,b)=>(a.startAt||a.finalizedAt||'').localeCompare(b.startAt||b.finalizedAt||'')||a.encounterId.localeCompare(b.encounterId));
    for(const e of sorted){if(seen.has(e.encounterId))continue;seen.add(e.encounterId);const name=(e.bossName||'Unnamed fight').trim(),key=name.toLowerCase().replace(/\s+/g,' '),n=(counts.get(key)||0)+1;counts.set(key,n);labels.set(e.encounterId,{name,index:n,title:name+' - '+n,kind:fightKind(e)});}
    return labels;
  }
  function durationOf(reports) {
    const intervals=[];let unknown=0;
    for(const r of reports){const start=Date.parse(r.encounter.startAt);if(Number.isFinite(start))intervals.push([start,start+r.encounter.durationMs]);else unknown+=r.encounter.durationMs;}
    intervals.sort((a,b)=>a[0]-b[0]);let total=unknown,from=null,to=null;
    for(const [a,b] of intervals){if(from===null){from=a;to=b;}else if(a<=to)to=Math.max(to,b);else{total+=to-from;from=a;to=b;}}return total+(from===null?0:to-from);
  }
  function aggregate(reports,name){
    const actors=new Map(),targets=new Map(),pets=new Map(),abilities=new Map(),edges=new Map(),actorReports=new Map();
    const metrics=['rawMilli','receivedMilli','givenMilli','ownMilli','contributionMilli'];
    const numeric=['rawMilli','receivedMilli','casts','hits','crits','misses','loggedAmount','absorbedAmount','overkillAmount','resistedAmount','blockedAmount'];
    const auraUnits=new Map(),auraRows=new Map();let auraReportCount=0;
    const enemyRows=[];let enemyReportCount=0;
    const manaRows=[];let manaReportCount=0;
    const careRows=[]; let careReportCount=0;
    const totals=Object.fromEntries(metrics.map(k=>[k,0]));
    for(const r of reports){
      if(r.auras){auraReportCount++;for(const u of r.auras.units){if(!auraUnits.has(u.unitId))auraUnits.set(u.unitId,{...u,durationMs:0});auraUnits.get(u.unitId).durationMs+=u.durationMs;}for(const row of r.auras.rows){const key=JSON.stringify([row.unitId,row.spellId,row.auraType]);if(!auraRows.has(key))auraRows.set(key,{...row,uptimeMs:0,applications:0,refreshes:0,uncertain:false});const a=auraRows.get(key);for(const k of ['uptimeMs','applications','refreshes'])a[k]+=row[k];a.uncertain ||= row.uncertain;}}
      if(r.enemyDamage){enemyReportCount++;enemyRows.push(...r.enemyDamage.rows);}
      if(r.mana){manaReportCount++;manaRows.push(...r.mana.rows);}
      if(r.care){careReportCount++;careRows.push(...r.care.rows);}
      const targetMap = new Map(r.targets.map(t=>[t.id, 'scope-target:' + (t.npcId ?? t.name)]));
      // Presentation grouping only: ownership was resolved by GUID in parsing.
      // Repeated summons of the same named pet/totem stay within one owner.
      const petMap = new Map(r.pets.map(p=>[p.id,p.ownerId ? 'scope-pet:'+JSON.stringify([p.ownerId,p.displayName]) : p.id]));
      for(const a of r.actors){if(!actors.has(a.id)){actors.set(a.id,{...a,metrics:Object.fromEntries(metrics.map(k=>[k,0]))});actorReports.set(a.id,[]);}for(const k of metrics)actors.get(a.id).metrics[k]+=a.metrics[k];actorReports.get(a.id).push(r);}
      for(const t of r.targets){const id=targetMap.get(t.id);targets.set(id,{...t,id});}for(const p of r.pets){const id=petMap.get(p.id);pets.set(id,{...p,id});}
      for(const a of r.abilities){const targetId=targetMap.get(a.targetId),sourcePetId=petMap.get(a.sourcePetId)||null,key=JSON.stringify([a.actorId,sourcePetId,a.spellId,targetId]);if(!abilities.has(key))abilities.set(key,{...a,targetId,sourcePetId,...Object.fromEntries(numeric.map(k=>[k,0]))});for(const k of numeric)abilities.get(key)[k]+=a[k];}
      for(const e of r.supportEdges){const targetId=targetMap.get(e.targetId),key=JSON.stringify([e.providerId,e.recipientId,e.effectId,targetId,e.recipientSpellId,e.quality]);if(!edges.has(key))edges.set(key,{...e,targetId,damageMilli:0,evidenceCount:0});edges.get(key).damageMilli+=e.damageMilli;edges.get(key).evidenceCount+=e.evidenceCount;}
      for(const k of metrics)totals[k]+=r.totals[k];
    }
    for(const [id,a] of actors){
      const observations=actorReports.get(id).map(r=>r.actors.find(x=>x.id===id));
      const ids=observations.map(a=>a.identity).filter(Boolean);
      const unique=values=>[...new Set(values)];
      const classIds=unique(observations.map(a=>a.classId).filter(Boolean));a.classId=classIds.length===1?classIds[0]:null;
      if(ids.length){
        const roles=unique(observations.map(a=>a.identity?.inferredRole||'UNKNOWN'));
        const assigned=unique(observations.map(a=>a.identity?.assignedRole||'UNKNOWN'));
        const races=unique(ids.map(x=>x.race).filter(Boolean));
        a.identity={...ids[0],classSource:ids.some(x=>x.classSource==='combat-log')?'combat-log':ids.some(x=>x.classSource==='companion')?'companion':'unknown',inferredRole:roles.length===1?roles[0]:'MIXED',assignedRole:assigned.length===1?assigned[0]:'MIXED',assignedSource:ids.some(x=>x.assignedSource==='companion')?'companion':'unknown',race:races.length===1?races[0]:races.length?'Mixed':null,raceSource:races.length?'companion':'unknown',observedAt:ids.map(x=>x.observedAt).filter(Boolean).sort().at(-1)||null,inferenceReason:'Per-encounter activity estimates: '+roles.join(', ')+'. Mixed includes role changes or encounters with insufficient evidence.',coverage:`Companion role observations in ${ids.filter(x=>x.assignedSource==='companion').length} of ${observations.length} encounters; race observations in ${ids.filter(x=>x.race).length}. Missing encounters remain unknown.`};
      }
    }
    const starts=reports.map(r=>r.encounter.startAt).filter(Boolean).sort(),ends=reports.map(r=>r.encounter.endAt).filter(Boolean).sort();
    const actorDurations=Object.fromEntries([...actorReports].map(([id,rs])=>[id,durationOf(rs)]));
    // Alive rates require complete coverage and non-overlapping encounter time;
    // otherwise there is no reliable denominator for the combined numerator.
    const actorAliveDurations=Object.fromEntries([...actorReports].map(([id,rs])=>{
      const rows=rs.map(r=>r.life?.rows.find(x=>x.actorId===id));
      const covered=rows.every(Boolean)&&rs.reduce((n,r)=>n+r.encounter.durationMs,0)===actorDurations[id];
      return [id,covered?rows.reduce((n,r)=>n+r.aliveMs,0):null];
    }));
    return { auras:auraReportCount?{version:'observed-auras-v1',units:[...auraUnits.values()],rows:[...auraRows.values()],reportCount:auraReportCount}:null, enemyDamage:enemyReportCount?{version:'enemy-damage-v1',rows:enemyRows,reportCount:enemyReportCount}:null, mana:manaReportCount?{version:'recorded-mana-v1',rows:manaRows,reportCount:manaReportCount}:null, care:careReportCount?{version:'observed-care-v1',rows:careRows,reportCount:careReportCount}:null,aggregate:true,reportCount:reports.length,actorDurations,actorAliveDurations,actorEncounterCounts:Object.fromEntries([...actorReports].map(([id,rs])=>[id,rs.length])),encounter:{bossName:name,startAt:starts[0]||null,endAt:ends.at(-1)||null,durationMs:durationOf(reports)},actors:[...actors.values()],targets:[...targets.values()],pets:[...pets.values()],abilities:[...abilities.values()],supportEdges:[...edges.values()],totals };
  }
  if(typeof module!=='undefined')module.exports={aggregate,durationOf,fightKind,fightLabels};else root.EncounterHierarchy={aggregate,durationOf,fightKind,fightLabels};
})(typeof window!=='undefined'?window:globalThis);
