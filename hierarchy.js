'use strict';
(function(root){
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
    const enemyRows=[];let enemyReportCount=0;
    const manaRows=[];let manaReportCount=0;
    const careRows=[]; let careReportCount=0;
    const totals=Object.fromEntries(metrics.map(k=>[k,0]));
    for(const r of reports){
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
    return { enemyDamage:enemyReportCount?{version:'enemy-damage-v1',rows:enemyRows,reportCount:enemyReportCount}:null, mana:manaReportCount?{version:'recorded-mana-v1',rows:manaRows,reportCount:manaReportCount}:null, care:careReportCount?{version:'observed-care-v1',rows:careRows,reportCount:careReportCount}:null,aggregate:true,reportCount:reports.length,actorDurations,actorEncounterCounts:Object.fromEntries([...actorReports].map(([id,rs])=>[id,rs.length])),encounter:{bossName:name,startAt:starts[0]||null,endAt:ends.at(-1)||null,durationMs:durationOf(reports)},actors:[...actors.values()],targets:[...targets.values()],pets:[...pets.values()],abilities:[...abilities.values()],supportEdges:[...edges.values()],totals };
  }
  if(typeof module!=='undefined')module.exports={aggregate,durationOf};else root.EncounterHierarchy={aggregate,durationOf};
})(typeof window!=='undefined'?window:globalThis);
