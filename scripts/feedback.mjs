import {requireThat as assert,rect} from './planning.mjs';
import {same,overlap,region,logistics} from './design-graph.mjs';
import {differences} from './design-analysis.mjs';

const actions={
  'no-power':'move-power','pending':'reroute','port-conflict':'repair-port','orphan':'inspect-gap',
  'environment':'check-emitter','check-startup':'check-seed','required-recipe':'check-recipe',
  'capacity-mismatch':'check-capacity','raw-shortage':'check-source','branch-ratio':'check-split',
  'input-wait':'trace-upstream','byproduct-backlog':'check-output','blocked':'trace-downstream',
  'invalid-layout':'validate','output-shortfall':'trace-upstream','idle':'trace-upstream'
};
export function diagnose(s,m,q={}){
  const area=q.region&&region(q.region,s.b.baseId);
  const related=new Set(q.id?[q.id]:q.ids??[]);
  const includeRow=t=>{
    const refs=[t.device,t.from,t.to,t.line,...(t.lines??[]),...(t.receivers??[]),...(t.links??[]).flatMap(l=>[l.line,l.from])].filter(Boolean);
    const ids=new Set(refs);
    for(const l of [...s.lines,...s.pending])if(ids.has(l.id)){
      ids.add(l.from);ids.add(l.to);for(const id of l.cells??[])ids.add(id);
    }
    return (!q.code||q.code===t.code)&&(!q.severity||q.severity===(t.severity??'warning'))&&
      (!related.size||[...related].some(id=>ids.has(id)))&&
      (!area||[...ids].some(id=>s.b.entities[id]&&overlap(rect(s.b.entities[id]),area)));
  };
  const ranks=Object.keys(actions);
  const issues=m.issues.filter(includeRow).map(t=>({...t,action:actions[t.code],
    position:s.b.entities[t.device]?.position??t.position})).sort((a,b)=>{
    const rank=x=>x.severity==='info'?100:ranks.includes(x.code)?ranks.indexOf(x.code):90;
    return rank(a)-rank(b);
  });
  const counts={};
  for(const t of issues)counts[t.code]=(counts[t.code]??0)+1;
  return {pass:m.pass,settings:m.settings,targets:m.targets,diagnostics:m.diagnostics,counts,issues};
}

// A batch advances one revision. Keep IDs and measurement deltas, never a copy of the blueprint or inventory samples.
export function recordChanges(s,before,results){
  const log=s.history??=[];
  const ids=new Set(),wires=new Set(),locks=new Set();
  for(const {value} of results){
    if(!value?.affected||!Array.isArray(value.affected))continue;
    for(const id of value.affected)if(!logistics(s.b.entities[id]??before?.b.entities[id]??{definitionId:''}))ids.add(id);
    for(const l of value.lines??[])wires.add(l);
    for(const k of value.lockChanges??[])locks.add(k);
  }
  const compact=m=>({inputs:m.inputs,space:{area:m.space.area,occupied:m.space.occupied},powerKW:m.powerKW,logistics:{length:m.logistics.length},
    targets:m.targets.map(({itemId,actual})=>({itemId,actual}))});
  const old=before?.last??s.lastMetrics;
  const delta=s.last&&old?differences(old,s.last):undefined;
  if(delta&&s.lastMetrics?.inputs){
    const diff={};
    for(const id of new Set([...Object.keys(s.lastMetrics.inputs),...Object.keys(s.last.inputs)])){
      const n=(s.last.inputs[id]??0)-(s.lastMetrics.inputs[id]??0);
      if(n)diff[id]=+n.toFixed(5);
    }
    delta.inputs=diff;
  }
  if(s.last)s.lastMetrics=compact(s.last);
  const changed=Object.create(null);
  for(const id of ids){
    const a=before?.b.entities[id],b=s.b.entities[id];
    if(same(a,b)&&!locks.has(id))continue;
    const row=changed[id]={};
    if(!a)row.added=b.definitionId;
    if(!b)row.removed=true;
    if(b&&(!same(a?.position,b.position)||a?.rotation!==b.rotation))row.pose=[b.position.x,b.position.y,b.rotation];
    if(b&&!same(a?.config,b.config))row.config=Object.fromEntries([...new Set([...Object.keys(a?.config??{}),...Object.keys(b.config)])]
      .filter(k=>!same(a?.config[k],b.config[k])).map(k=>[k,b.config[k]??null]));
    if(locks.has(id))row.locked=!!s.ctx.locks[id];
  }
  const lineChanges={};
  const connections=a=>new Map([...(a?.lines??[]),...(a?.pending??[])].map(t=>[t.id,t]));
  const oldLines=connections(before),newLines=connections(s);
  for(const id of wires){
    const a=oldLines.get(id),b=newLines.get(id);
    if(same(a,b))continue;
    lineChanges[id]=b?{from:b.from,to:b.to,out:b.out,in:b.in,length:b.cells?.length,pending:!b.cells}:{removed:true};
  }
  log.push({revision:s.revision,changed,lines:Object.keys(lineChanges),lineChanges,pending:s.pending.map(x=>x.id),delta,
    simulation:s.last?s.last.pass?'pass':'fail':'stale'});
  if(log.length>24)log.splice(0,log.length-24);
}
export function changes(s,q){
  const since=q.since??Math.max(0,s.revision-1);
  assert(Number.isSafeInteger(since)&&since>=0&&since<=s.revision,'since 版本无效');
  const log=s.history??[];
  assert(since===s.revision||log.length&&since>=log[0].revision-1,'增量已过期，请重新 read');
  return {since,revision:s.revision,records:log.filter(t=>t.revision>since)};
}
export function page(rows,q){
  const {offset=0,limit=20,fields}=q;
  assert(Number.isSafeInteger(offset)&&offset>=0&&Number.isSafeInteger(limit)&&limit>0&&limit<=500,'offset 须非负，limit 为 1–500');
  const list=rows.slice(offset,offset+limit);
  if(fields)assert(Array.isArray(fields)&&fields.length&&fields.every(f=>typeof f==='string'&&f.split('.').every(x=>x&&!(x in Object.prototype))),'fields 须为字段路径数组');
  const items=fields?list.map(row=>Object.fromEntries(fields.map(f=>{
    let v=row;for(const k of f.split('.'))v=v!=null&&Object.hasOwn(v,k)?v[k]:undefined;
    return [f,v??null];
  }))):list;
  return {total:rows.length,offset,next:offset+items.length<rows.length?offset+items.length:undefined,items};
}
export function query(s,q,rows){
  const visited=new Set(q.related?[q.related]:[]);
  if(q.related){
    assert(Object.hasOwn(s.b.entities,q.related),'未知关联设备 '+q.related);
    const depth=q.depth??1;
    assert(Number.isInteger(depth)&&depth>=1&&depth<=32,'depth 为 1–32');
    assert(['both','up','down'].includes(q.direction??'both'),'direction 为 up/down/both');
    for(let i=0;i<depth;i++){
      const prior=new Set(visited);
      for(const l of [...s.lines,...s.pending]){
        if(prior.has(l.from)&&q.direction!=='up')visited.add(l.to);
        if(prior.has(l.to)&&q.direction!=='down')visited.add(l.from);
      }
    }
  }
  const problems=q.code&&new Set(diagnose(s,s.last,{code:q.code}).issues.flatMap(t=>
    [t.device,t.from,t.line,...(t.lines??[]),...(t.links??[]).flatMap(l=>[l.line,l.from])]));
  return page(rows.filter(t=>(!q.status||q.status===t.status)&&(!q.code||problems.has(t.id))&&
    (!q.related||(t.from?visited.has(t.from)&&visited.has(t.to):visited.has(t.id)&&t.id!==q.related))&&
    (q.pending==null||q.pending===t.pending)),q);
}
