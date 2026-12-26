// Keep the JS API and on-disk reports lossless. Only the CLI renders this view.
import {page} from './feedback.mjs';
const exchange=x=>x&&({geometry:x.geometry,simulated:x.simulated,supplement:x.supplement?.passed});
const targets=ts=>ts?.map(({name,perMinute,actual})=>({name,perMinute,actual}));
const list=(rows,n=5)=>rows?.length>n?{count:rows.length,first:rows.slice(0,n)}:rows;
const causes=issues=>issues?.filter(t=>t.severity!=='info').slice(0,3).map(({code,action,device,line,port,position,reason,need,actual})=>
  ({code,action,device,line,port,position,reason:reason?.slice(0,180),need,actual}));
function metrics(v){
  const {pass,observed,powerKW,space}=v;
  return {pass,observed,powerKW,space:space&&{area:space.area,width:space.width,height:space.height},
    targets:targets(v.targets),issues:causes(v.issues),diagnostics:list(v.diagnostics?.filter(t=>t.severity==='error'),2)};
}
function single(op,v){
  if(v?.items&&v.total!=null)return v;
  if(v?.affected){
    const r=v.result;
    if(r?.attempts)return {passed:r.passed,improved:r.improved,area:r.area,delta:r.delta,
      accepted:r.attempts.filter(x=>x.accepted).flatMap(x=>x.fixes?.length?x.fixes.map(f=>f.method):[x.method]),
      rounds:r.attempts.length,issues:causes(r.issues),reason:r.attempts.at(-1)?.method==='keep-original'?r.attempts.at(-1).reason:undefined,
      screened:r.attempts.filter(t=>t.screen).length};
    return {added:list(v.added),removed:list(v.removed),changed:list(v.changed),affected:list(v.affected),lines:list(v.lines),
      pending:list(v.pending),size:v.size,result:r?.warnings?{warnings:list(r.warnings,2)}:r};
  }
  if(['open','read','new'].includes(op))return {base:v.base,size:v.size,area:v.area?.area,entities:v.entityCount,lines:v.lines,
    orphans:list(v.orphans),pending:list(v.pending),locks:list(v.locks),hasSimulation:v.hasSimulation};
  if(op==='changes')return {...v,records:v.records.map(t=>({...t,
    changed:Object.keys(t.changed).length>8?{count:Object.keys(t.changed).length,first:Object.entries(t.changed).slice(0,4)}:t.changed,
    lines:list(t.lines),lineChanges:t.lines.length<=5?t.lineChanges:undefined,pending:list(t.pending)}))};
  if(op==='space')return {area:v.area,occupied:v.occupied,empty:v.empty,utilization:v.utilization,unusable:v.unusable.length,
    holes:v.groups.filter(g=>g.hole).length,rectangles:list(v.rectangles,3),detours:list(v.detours,2)};
  if(op==='diagnose')return {...metrics(v),counts:v.counts};
  if(op==='simulate')return metrics(v);
  if(op==='compare')return {settings:v.settings,plans:v.plans.map(t=>({name:t.name,pass:t.metrics.pass,delta:t.delta,
    different:Object.keys(t.conditions).filter(k=>!t.conditions[k])}))};
  if(op==='export')return {dir:v.dir,space:{area:v.space.area},targets:targets(v.targets),exchange:exchange(v.exchange)};
  if(op==='share')return {status:v.status,issued:v.issued,clientVerified:v.clientVerified,geometry:v.roundtrip?.geometry,readback:v.readback?.identical,references:v.catalog?.references};
  if(op==='preview')return {before:v.before.area,after:v.after.area,freed:list(v.freed),taken:list(v.taken)};
  if(op==='validate')return {pass:true,powerKW:v.powerKW};
  if(op==='dependencies')return {upstream:list(v.upstream),downstream:list(v.downstream)};
  if(Array.isArray(v)){
    if(op==='lines')v=v.map(({id,from,to,kind,length,pending,flow})=>({id,from,to,kind,length,pending,rate:flow?.perMinute}));
    if(op==='devices')v=v.map(({id,name,x,y,rotation,status,locked,powered,recipe})=>({id,name,x,y,rotation,status,locked:locked||undefined,powered,recipe}));
    return page(v,{limit:8});
  }
  return v;
}
export function compact(command,v){
  if(v.ok===false||v.items&&v.total!=null)return v;
  if(command==='region')return {pass:v.pass,directory:v.directory,area:v.area,powerKW:v.powerKW,observe:v.observe,
    rates:v.rates,deliveries:v.deliveries&&[v.deliveries.passed,v.deliveries.scheduled],
    direct:Object.keys(v.direct).length,transit:Object.values(v.direct).reduce((a,t)=>a+t.pull+t.deposit,0),issues:list(v.issues,3)};
  if(command==='edit'){
    const rows=v.results,fold=rows.length>1;
    const kept=rows.filter(({op,value,explicit},i)=>!fold||explicit||value.result||i===rows.length-1||!value.affected&&!['new','open'].includes(op));
    const results=kept.map(t=>({op:t.op,value:t.explicit?t.value:single(t.op,t.value)}));
    return {ok:v.ok,revision:v.revision,operations:rows.length,results};
  }
  if(['make','check','refine','auto'].includes(command)){
    const size=v.size??(v.space&&[v.space.width,v.space.height]);
    return {pass:v.pass??true,directory:v.directory??v.dir,size,area:v.area??(size&&size[0]*size[1]),powerKW:v.powerKW,devices:v.cost?.devices,targets:targets(v.targets),
      observed:v.observed,exchange:exchange(v.exchange),method:v.search?.method,improved:v.improved,
      delta:v.delta,accepted:v.accepted,issues:causes(v.issues),reason:v.reason,report:v.report};
  }
  if(v.stage===3&&['route','route-check'].includes(command)){
    return {stage:3,pass:v.pass,productionVerified:false,mode:v.mode,edges:v.edges,verified:v.verified,
      missing:v.missing.length,bridges:v.stats?.bridges,reroutes:v.stats?.reroutes,rechecked:v.rechecked,
      reason:v.reason,elapsedMs:v.elapsedMs};
  }
  if(['feasibility','geometry-check'].includes(command)&&v.stage===2){
    const c=v.checks;
    return {stage:2,pass:v.pass,geometryPass:v.geometryPass,referencePlacement:v.solver.referencePlacement,productionVerified:false,board:v.board,nodes:v.network.devices,
      outsideBefore:v.network.outside,widthPass:v.widthPass,worstDeficit:v.solver.capacity?.worstDeficit,direct:c?.direct,pending:c?.pending,disconnected:c?.disconnected,
      rechecked:v.rechecked,solverMs:v.solver.elapsedMs,reason:v.reason};
  }
  if(command==='plan'){
    const recipes={};
    for(const s of v.steps)recipes[s.recipe??s.machine]=(recipes[s.recipe??s.machine]??0)+1;
    return {base:v.base,targets:v.targets,inputs:v.netInputs,recipes,environment:v.environment,exactCounts:v.exactCounts};
  }
  if(command==='share')return single('share',v);
  if(command==='find'&&v.length>12)return page(v,{limit:12});
  if(command==='modules')return v.map(({name,size,description})=>({name,size,description}));
  return v;
}
