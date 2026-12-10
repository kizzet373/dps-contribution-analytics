'use strict';
(function (root) {
  // Conservative reviewed policy: only this targeted temporary ally buff is
  // verified from the pinned Forever spell metadata. Unknown effects stay out.
  const activeEffects=new Set(['upstream:Power Infusion']);
  function damageMode(report,mode='active') {
    if(mode==='total')return {...report,damageMode:mode};
    if(!['active','basic'].includes(mode))throw new Error('invalid-damage-mode');
    const edges=mode==='active'?report.supportEdges.filter(e=>activeEffects.has(e.effectId)):[];
    const key=x=>JSON.stringify([x.actorId||x.recipientId,x.targetId,x.spellId??x.recipientSpellId]);
    const credits=new Map();for(const e of edges)credits.set(key(e),(credits.get(key(e))||0)+e.damageMilli);
    const abilities=report.abilities.map(a=>({...a,rawMilli:mode==='basic'?a.loggedAmount*1000:a.rawMilli,receivedMilli:0}));
    if(mode==='active'){
      const groups=new Map();report.abilities.forEach((a,i)=>{const k=key(a);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(i);});
      for(const [k,indices] of groups){const credit=credits.get(k)||0,total=indices.reduce((n,i)=>n+report.abilities[i].receivedMilli,0);if(!credit)continue;if(!total||credit>total)throw new Error('invalid-active-credit');
        const parts=indices.map(i=>{const product=BigInt(credit)*BigInt(report.abilities[i].receivedMilli);return {i,value:Number(product/BigInt(total)),remainder:product%BigInt(total)};});
        let left=credit-parts.reduce((n,p)=>n+p.value,0);parts.sort((a,b)=>a.remainder===b.remainder?a.i-b.i:a.remainder>b.remainder?-1:1);for(const p of parts){abilities[p.i].receivedMilli=p.value+(left>0?1:0);if(left>0)left--;}
      }
    }
    const zero=()=>({rawMilli:0,receivedMilli:0,givenMilli:0,ownMilli:0,contributionMilli:0});
    const metrics=new Map(report.actors.map(a=>[a.id,zero()]));for(const a of abilities){const m=metrics.get(a.actorId);m.rawMilli+=a.rawMilli;m.receivedMilli+=a.receivedMilli;}for(const e of edges)metrics.get(e.providerId).givenMilli+=e.damageMilli;
    const totals=zero();for(const m of metrics.values()){m.ownMilli=m.rawMilli-m.receivedMilli;m.contributionMilli=m.ownMilli+m.givenMilli;for(const k of Object.keys(totals))totals[k]+=m[k];}
    return {...report,damageMode:mode,abilities,supportEdges:edges,actors:report.actors.map(a=>({...a,metrics:metrics.get(a.id)})),totals};
  }
  function breakdown(report, actorId, targetId = 'all', combineRanks = false) {
    const rows = report.abilities.filter(a => a.actorId === actorId && (targetId === 'all' || a.targetId === targetId));
    const abilities = new Map(), targets = new Map();
    const fields = ['rawMilli', 'receivedMilli', 'hits', 'crits', 'loggedAmount', 'absorbedAmount', 'overkillAmount', 'resistedAmount', 'blockedAmount'];
    for (const row of rows) {
      const key = JSON.stringify([combineRanks?row.spellName:row.spellId,row.schoolMask,row.sourcePetId||'self']);
      if (!abilities.has(key)) abilities.set(key, { spellId: row.spellId, spellName: row.spellName, sourcePetId: row.sourcePetId, schoolMask: row.schoolMask, rankIds:[], targets: [], ...Object.fromEntries(fields.map(k => [k, 0])) });
      const a = abilities.get(key);if(!a.rankIds.includes(row.spellId))a.rankIds.push(row.spellId);
      for (const field of fields) a[field] += row[field];
      a.targets.push({ ...row, ownMilli: row.rawMilli - row.receivedMilli });
      if (!targets.has(row.targetId)) targets.set(row.targetId, { targetId: row.targetId, rawMilli: 0, receivedMilli: 0, hits: 0, crits: 0 });
      const t = targets.get(row.targetId); for (const k of ['rawMilli', 'receivedMilli', 'hits', 'crits']) t[k] += row[k];
    }
    for (const a of abilities.values()) { a.ownMilli = a.rawMilli - a.receivedMilli; a.critRate = a.hits ? a.crits / a.hits : null; a.averageHit = a.hits ? a.rawMilli / 1000 / a.hits : null; }
    const edges = report.supportEdges.filter(e => targetId === 'all' || e.targetId === targetId);
    const received = edges.filter(e => e.recipientId === actorId), given = edges.filter(e => e.providerId === actorId);
    const rawMilli = rows.reduce((n, a) => n + a.rawMilli, 0), receivedMilli = received.reduce((n, e) => n + e.damageMilli, 0), givenMilli = given.reduce((n, e) => n + e.damageMilli, 0);
    return { abilities: [...abilities.values()], targets: [...targets.values()], received, given, rawMilli, receivedMilli, givenMilli, ownMilli: rawMilli - receivedMilli, contributionMilli: rawMilli - receivedMilli + givenMilli };
  }
  function careBreakdown(report, actorId) {
    const all=report.care?.rows || [],rows=all.filter(x=>x.actorId===actorId);
    const sum=(rs,k)=>rs.reduce((n,x)=>n+(x[k]||0),0), healing=rows.filter(x=>x.kind==='healing'),incoming=rows.filter(x=>x.kind==='incoming'),absorbs=rows.filter(x=>x.kind==='absorb');
    const effective=sum(healing,'amount')-sum(healing,'overheal');
    return {available:!!report.care,rows,healing,incoming,absorbs,effective,overheal:sum(healing,'overheal'),healAbsorbed:sum(healing,'healAbsorbed'),shields:sum(absorbs,'amount'),shieldsReceived:sum(all.filter(x=>x.kind==='absorb'&&x.recipientId===actorId),'amount'),taken:sum(incoming,'amount'),blocked:sum(incoming,'blocked'),resisted:sum(incoming,'resisted'),absorbed:sum(incoming,'absorbed'),dodges:sum(rows,'dodges'),parries:sum(rows,'parries'),misses:sum(rows,'misses'),otherAvoidance:sum(rows,'otherAvoidance'),deaths:sum(rows,'deaths'),healingReceived:sum(all.filter(x=>x.kind==='healing'&&x.recipientId===actorId),'amount')-sum(all.filter(x=>x.kind==='healing'&&x.recipientId===actorId),'overheal')};
  }
  function manaBreakdown(report,actorId){
    const all=report.mana?.rows||[],received=all.filter(r=>r.recipientId===actorId),given=all.filter(r=>r.providerId===actorId&&r.recipientId!==actorId);
    const sum=(rs,k='amountMilli')=>rs.reduce((n,r)=>n+r[k],0)/1000;
    return {available:!!report.mana,received,given,gained:sum(received),self:sum(received.filter(r=>r.providerId===actorId)),external:sum(received.filter(r=>r.providerId!==null&&r.providerId!==actorId)),unattributed:sum(received.filter(r=>r.providerId===null)),supplied:sum(given),wasted:sum(received,'wastedMilli')};
  }
  function aliveMetric(report,actor){
    if(report.aggregate){const ms=report.actorDurations?.[actor.id],aliveMs=report.actorAliveDurations?.[actor.id];return ms&&aliveMs!=null?{aliveMs,deadMs:ms-aliveMs,percent:100*aliveMs/ms,dps:aliveMs>0?actor.metrics.contributionMilli/aliveMs:null}:null;}
    const row=report.life?.rows.find(r=>r.actorId===actor.id),ms=report.encounter.durationMs;
    if(!row||!ms)return null;
    return {...row,percent:100*row.aliveMs/ms,dps:row.aliveMs>0?actor.metrics.contributionMilli/row.aliveMs:null};
  }
  function metricValue(report,actorId,value,units='rate'){
    if(units==='damage')return value;
    const ms=units==='alive'?(report.aggregate?report.actorAliveDurations?.[actorId]:report.life?.rows.find(r=>r.actorId===actorId)?.aliveMs):(report.actorDurations?.[actorId]??report.encounter.durationMs);
    return ms>0?value*1000/ms:null;
  }
  if (typeof module !== 'undefined') module.exports = { breakdown, careBreakdown, manaBreakdown, damageMode, aliveMetric, metricValue };
  else root.CharacterDetails = { breakdown, careBreakdown, manaBreakdown, damageMode, aliveMetric, metricValue };
})(typeof window !== 'undefined' ? window : globalThis);
