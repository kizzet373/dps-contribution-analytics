'use strict';
(function (root) {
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
  if (typeof module !== 'undefined') module.exports = { breakdown, careBreakdown, manaBreakdown };
  else root.CharacterDetails = { breakdown, careBreakdown, manaBreakdown };
})(typeof window !== 'undefined' ? window : globalThis);
