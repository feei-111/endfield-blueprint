import * as E from './engine.mjs';
import {registry as r,definition,rect,flow,itemName,round,requireThat as assert} from './planning.mjs';
import {values,logistics,ports,space,ranges,inside,overlap,same} from './design-graph.mjs';
import {planOf,validate,source} from './design-state.mjs';
import {preload} from './verify.mjs';
const sum=a=>a.reduce((z,v)=>z+v,0);
const mean=a=>round(sum(a)/(a.length||1));
const inBox=(box,e)=>box.coverage==='contains'?inside(rect(e),box):overlap(rect(e),box);

export function conditions(states,q={}){
  const max=k=>Math.max(...states.map(s=>s.ctx.run[k]));
  const warmup=q.warmup??max('warmupSeconds'),observe=q.observe??max('observationSeconds'),ticks=q.ticks??2;
  assert(Number.isSafeInteger(warmup)&&warmup>=0&&Number.isSafeInteger(observe)&&observe>=1&&[2,4].includes(ticks),'仿真参数错误');
  return {warmup,observe,ticks,powerMode:'infinite',cycleSkip:false};
}

// Inject the existing Dense engine, sampling real status after each observation tick.
// Warmup samples never contribute to either flow or utilization.
export async function measure(s,settings=conditions([s])){
  const {b,ctx}=s,p=planOf(s),{warmup,observe,ticks}=settings;
  let invalid;
  try{validate(s,p);}catch(e){invalid=e.message;}
  const request={...ctx.run,engine:{kind:'factorio-dense',ticksPerSecond:ticks},warmupSeconds:warmup,
    observationSeconds:observe,inventorySampleCount:9,cycleSkip:false,collectAnalysis:true,blueprint:b,
    scene:{...ctx.run.scene,powerMode:settings.powerMode}};
  const stats=new Map(),initial=new Map(),final=new Map();
  const run=await E.executeFactorioDenseBlueprint(r,request,undefined,ticks,opts=>{
    const engine=E.createFactorioDenseBlueprintEngine(r,opts),advance=engine.advance;
    const sample=map=>{
      for(const slot of engine.readSlots()){
        const node=opts.topology.nodes[opts.topology.slots[slot.slotId]?.nodeId],id=opts.topology.devices[node?.deviceId]?.sourceEntityId;
        if(!id||!slot.itemType||slot.ignoreStock)continue;
        const k=JSON.stringify([id,slot.itemType]);map.set(k,(map.get(k)??0)+slot.count);
      }
    };
    engine.advance=()=>{
      if(engine.tickNumber===warmup*ticks)sample(initial);
      advance();
      if(engine.tickNumber<=warmup*ticks)return;
      if(engine.tickNumber===(warmup+observe)*ticks)sample(final);
      for(const snapshot of engine.readDevices()){
        const device=opts.topology.devices[snapshot.deviceId],id=device.sourceEntityId;
        if(!Object.hasOwn(b.entities,id))continue;
        const status=E.resolveDeviceOperatingStatus({device,snapshot,isPowerOutage:engine.isPowerOutage,isIdleAsRunning:false});
        if(!stats.has(id))stats.set(id,{normal:0,idle:0,blocked:0,ticks:0});
        const row=stats.get(id);row[status]=(row[status]??0)+1;row.ticks++;
      }
    };return engine;
  });
  const issues=[],flag=(code,data)=>issues.push({code,...data});
  if(invalid)flag('invalid-layout',{reason:invalid});
  const duration=run.observationSeconds;
  const analysis=run.analysis??{ports:[],transfers:[],channels:[],slots:[]};
  const byPort=new Map(analysis.ports.map(a=>[a.id,a]));
  const devices={},all=values(b),byId=new Map(ctx.nodes.map(n=>[n.entity.id,n]));
  const status=new Map(run.deviceStatuses.map(x=>[x.entityId,x.status]));
  for(const e of all){
    const row=stats.get(e.id),ratio=k=>row?round(row[k]/row.ticks):null;
    devices[e.id]={status:status.get(e.id)??'unknown',work:ratio('normal'),idle:ratio('idle'),blocked:ratio('blocked'),
      ticks:row,ports:{},recipes:[],inventory:[]};
  }
  for(const k of new Set([...initial.keys(),...final.keys()])){
    const [id,itemId]=JSON.parse(k),before=initial.get(k)??0,after=final.get(k)??0;
    devices[id]?.inventory.push({itemId,before,after,delta:after-before});
  }
  for(const c of analysis.channels){
    const d=devices[c.entityId];
    if(d&&!logistics(b.entities[c.entityId]))d.recipes.push({channel:c.channelId,configured:c.configuredRecipeId,
      observed:c.observedRecipeIds,cycles:c.completedCyclesByRecipe});
  }
  const flows=new Map(),portIndex=new Map();
  for(const a of analysis.ports){
    const e=b.entities[a.entityId];if(!e)continue;
    const d=definition(e),g=d.portGroups.findIndex(t=>t.id===a.groupId);
    if(g<0)continue;
    const k=g+'.'+d.portGroups[g].ports.findIndex(t=>t.id===a.portId);
    portIndex.set(a.id,{id:e.id,k,direction:a.direction});
  }
  for(const t of analysis.transfers){
    for(const id of [t.sourcePortId,t.targetPortId]){
      const endpoint=portIndex.get(id);if(!endpoint)continue;
      const {id:e,k,direction}=endpoint;
      const key=e+'/'+direction+'/'+k;
      const list=flows.get(key)??[];
      list.push({itemId:t.itemId,name:itemName(t.itemId),perMinute:duration?round(sum(t.windowAmounts)*60/duration):0,windows:t.windowAmounts});
      flows.set(key,list);
      devices[e].ports[direction+':'+k]=list;
    }
  }
  const rate=(id,dir,k)=>flows.get(id+'/'+dir+'/'+k)??[];
  const lines={};
  for(const l of s.lines){
    const start=rate(l.from,'output',l.out),end=rate(l.to,'input',l.in);
    const capacity=E.transportCapacity(l.kind),perMinute=round(sum(end.map(t=>t.perMinute)));
    lines[l.id]={from:l.from,out:l.out,to:l.to,in:l.in,kind:l.kind,length:l.cells.length,start,end,capacity,perMinute,
      utilization:round(perMinute/capacity)};
    if(perMinute>=capacity-1e-5)flag('at-capacity',{line:l.id,device:l.from,port:l.out,perMinute,capacity,severity:'info'});
    const a=ports(b.entities[l.from],'output').find(t=>t.key===l.out),z=ports(b.entities[l.to],'input').find(t=>t.key===l.in);
    const left=a.rule?.base,right=z.rule?.base;
    if(!perMinute&&(left?.kind==='none'||right?.kind==='none'||left?.kind==='item'&&right?.kind==='item'&&left.itemId!==right.itemId||
      right?.kind==='item'&&start.some(t=>t.itemId!==right.itemId)))flag('port-conflict',{line:l.id,device:l.to,port:l.in,from:l.from,out:l.out,left,right});
  }
  for(const l of s.pending)flag('pending',{line:l.id,device:l.to,port:l.in,from:l.from,out:l.out});
  const channelRate=(id,dir,item)=>round(sum(Object.entries(devices[id].ports).filter(([k])=>k.startsWith(dir+':'))
    .flatMap(([,a])=>a).filter(t=>t.itemId===item).map(t=>t.perMinute)));
  const paid=new Set(),power=E.collectPoweredEntityIds(all,r.entityDefinitions);
  const emitters=all.flatMap(e=>ranges(e).filter(a=>a.kind==='gas').map(range=>({id:e.id,range,
    items:devices[e.id].recipes.flatMap(c=>c.observed.map(id=>r.queries.findRecipeDefinition(id)?.environmentOutput?.itemId).filter(Boolean))})));
  for(const e of all){
    const id=e.id,d=devices[id],node=byId.get(id),def=definition(e);
    const incoming=s.lines.filter(l=>l.to===id),outgoing=s.lines.filter(l=>l.from===id);
    if(def.requiresPower&&!power.has(id))flag('no-power',{device:id,rect:rect(e)});
    if(d.blocked>0&&!logistics(e))flag('blocked',{device:id,ratio:d.blocked,lines:outgoing.map(l=>l.id),ports:outgoing.map(l=>l.out)});
    if(/(splitter|converger)/.test(e.definitionId)){
      const branches=e.definitionId.includes('splitter')?outgoing:incoming;
      const rates=branches.map(l=>lines[l.id].perMinute),total=sum(rates);
      if(rates.length>1){
        const split=e.definitionId.includes('splitter');
        const branchesInfo=branches.map((l,i)=>{
          const neighbor=split?l.to:l.from,other=byId.get(neighbor);
          const wanted=split?other?.inputs:other?.outputs;
          const id=lines[l.id].end[0]?.itemId??lines[l.id].start[0]?.itemId;
          const need=(wanted?.length===1?wanted[0]:wanted?.find(x=>x.itemId===id))?.perMinute;
          return {line:l.id,neighbor,port:split?l.out:l.in,perMinute:rates[i],fraction:total?round(rates[i]/total):null,
            neighborRate:need,waiting:split?devices[neighbor].idle:devices[neighbor].blocked};
        });
        const starved=branchesInfo.some(t=>t.waiting>0&&t.neighborRate>t.perMinute+1e-5);
        flag('branch-ratio',{device:id,branches:branchesInfo,severity:starved||total&&rates.includes(0)?'warning':'info'});
      }
    }
    if(!node)continue;
    const rc=r.queries.findRecipeDefinition(node.recipeId);
    if(rc?.requiredEnvironmentAnyOf?.length&&!emitters.some(a=>inBox(a.range,e)&&a.items.some(x=>rc.requiredEnvironmentAnyOf.includes(x))))
      flag('environment',{device:id,needs:rc.requiredEnvironmentAnyOf,emitters:emitters.map(a=>a.id)});
    if(node.purpose==='production'||node.purpose==='environment'){
      paid.add(id);
      if(d.idle>0)flag('idle',{device:id,ratio:d.idle});
      for(const f of node.inputs){
        const actual=channelRate(id,'input',f.itemId),need=f.perMinute;
        const suppliers=incoming.filter(l=>source(b.entities[l.from])||byId.get(l.from)?.outputs.some(t=>t.itemId===f.itemId));
        const supply=sum([...new Set(suppliers.map(l=>l.from))].map(x=>byId.get(x)?.outputs.find(t=>t.itemId===f.itemId)?.perMinute??0));
        if(actual+1e-4<need&&d.idle>0){
          const links=(suppliers.length?suppliers:incoming).map(l=>({line:l.id,port:l.in,from:l.from,out:l.out}));
          const conflict=links.find(l=>issues.some(t=>t.code==='port-conflict'&&t.line===l.line));
          if(!conflict)flag(suppliers.some(l=>source(b.entities[l.from]))?'raw-shortage':'input-wait',{device:id,itemId:f.itemId,actual,need,links});
          if(suppliers.length&&supply<need-1e-4)flag('capacity-mismatch',{device:id,itemId:f.itemId,supply,need,links});
        }
      }
      if(/^(seedcol|planter)/.test(e.definitionId)&&d.idle>.9&&!preload(b).some(x=>x.entityId===id))
        flag('check-startup',{device:id,expected:node.inputs,lines:incoming.map(l=>l.id)});
    }
    for(const v of d.inventory)if((v.delta>0||d.blocked)&&p.request.plan.byproductItemIds.includes(v.itemId)&&v.after>0)
      flag('byproduct-backlog',{device:id,...v,lines:outgoing.map(l=>l.id)});
  }
  const probes=new Map(run.probes.map(x=>[x.id,x]));
  const targets=p.request.plan.targets.map(t=>{
    const {perMinute:actual=0,amount=0}=probes.get(t.itemId)??{};
    const theoretical=sum(all.map(e=>{
      const recipes=devices[e.id].recipes.flatMap(c=>[...c.observed,c.configured]).filter(Boolean);
      if(!recipes.length&&byId.get(e.id)?.recipeId)recipes.push(byId.get(e.id).recipeId);
      return sum([...new Set(recipes)].map(id=>{
        const rc=r.queries.findRecipeDefinition(id);
        return rc?sum(rc.outputs.filter(x=>x.itemId===t.itemId).map(x=>x.amount*60/rc.durationSeconds)):0;
      }));
    }));
    const receivers=ctx.run.probes.find(q=>q.id===t.itemId).entityIds;
    const windows=[0,1,2,3].map(i=>sum(analysis.transfers.filter(x=>x.itemId===t.itemId&&
      receivers.includes(byPort.get(x.targetPortId)?.entityId)&&!receivers.includes(byPort.get(x.sourcePortId)?.entityId)).map(x=>x.windowAmounts[i])));
    const row={...flow(t),theoretical:round(theoretical),actual:round(actual),amount,attainment:round(actual/t.perMinute),windows};
    if(actual<t.perMinute-1e-6||actual<theoretical-1e-6)flag('output-shortfall',{...row,receivers,lines:s.lines.filter(l=>receivers.includes(l.to)).map(l=>l.id)});
    return row;
  });
  const inputs={},budget={};
  for(const f of ctx.boundaries.filter(k=>k.role==='supply'))
    inputs[f.itemId]=round((inputs[f.itemId]??0)+(probes.get(f.id)?.perMinute??0));
  for(const f of ctx.boundaries.filter(k=>k.role==='supply'))
    budget[f.itemId]=round((budget[f.itemId]??0)+f.perMinute);
  // AKE can omit the entire dark-pipe source link. For an unproductive
  // import permit only the original specification's net and environment rates.
  for(const f of [...p.net,...p.environment.flatMap(v=>v.perDevice)]){
    if(!Object.hasOwn(budget,f.itemId))budget[f.itemId]=f.perMinute;
  }
  const first=run.inventorySamples[0]?.itemAmounts??{},last=run.inventorySamples.at(-1)?.itemAmounts??{};
  const delta=Object.fromEntries([...new Set([...Object.keys(first),...Object.keys(last)])].map(k=>[k,(last[k]??0)-(first[k]??0)]));
  for(const k of s.orphans)flag('orphan',{device:k,position:b.entities[k].position});
  for(const [line,l] of Object.entries(lines))if(!l.perMinute&&!l.start.some(x=>x.perMinute))
    flag('no-flow',{line,device:l.from,port:l.out,to:l.to,in:l.in,severity:'info'});
  const rows=[...paid].map(id=>devices[id]),routes=Object.values(lines);
  const efficiency=Object.fromEntries(['work','idle','blocked'].map(k=>[k,rows.length?mean(rows.map(d=>d[k])):null]));
  for(const [name,required] of Object.entries(p.spec.recipes??{})){
    const relevant=analysis.channels.flatMap(c=>Object.entries(c.completedCyclesByRecipe??{}))
      .filter(([,counts])=>sum(counts)>0).map(([id])=>id);
    if(!relevant.includes(required)){
      invalid='指定配方未运行 '+name+' '+required;
      flag('required-recipe',{name,required});
    }
  }
  const pass=!invalid&&run.status==='completed'&&duration===observe&&!run.diagnostics.some(t=>t.severity==='error')&&E.meetsProductionTargets(p.request,run)&&E.meetsOperatingLimits(ctx.supplyAudit,run)
    &&E.meetsReactorProduction(r,{seed:{network:{nodes:ctx.nodes}}},run)&&
    ctx.run.probes.filter(x=>x.id.startsWith('oven:')).every(x=>{
      const target=targets.find(y=>y.itemId===x.itemId);
      return !target||probes.get(x.id)?.perMinute>=target.perMinute/ctx.run.probes.filter(z=>z.id.startsWith('oven:')&&z.itemId===x.itemId).length-1e-6;
    });
  return {status:run.status,pass,settings,observed:duration,diagnostics:run.diagnostics,targets,inputs,budget,efficiency,
    space:space(s,{},true),cost:{devices:all.filter(e=>!logistics(e)).length,lines:routes.length,logistics:all.filter(logistics).length},
    logistics:{length:sum(routes.map(x=>x.length)),utilization:mean(routes.map(x=>x.utilization)),perMinute:sum(routes.map(x=>x.perMinute))},
    powerKW:sum(all.map(e=>definition(e).powerDemand)),stability:{delta,samples:run.inventorySamples,
      blocked:all.filter(e=>devices[e.id].blocked>0&&!logistics(e)).map(e=>e.id)},devices,lines,issues};
}
export function brief(report){
  const {devices,lines,issues,...rest}=report;
  return {...rest,issues:issues.filter(x=>x.severity!=='info')};
}
export function differences(a,b){
  const diff=(v,w)=>round(w-v);
  return {area:diff(a.space.area,b.space.area),occupied:diff(a.space.occupied,b.space.occupied),
    powerKW:diff(a.powerKW,b.powerKW),length:diff(a.logistics.length,b.logistics.length),
    targets:a.targets.map(t=>({itemId:t.itemId,delta:diff(t.actual,b.targets.find(x=>x.itemId===t.itemId)?.actual??0)}))};
}
export function noRegression(base,test){
  if(!test.pass)return '未通过约束或仿真';
  if(base.pass&&Object.keys(test.inputs).some(id=>!Object.hasOwn(base.inputs,id)))return '增加外供种类';
  for(const t of base.targets)if(!test.targets.some(z=>z.itemId===t.itemId&&z.actual>=t.actual-1e-6))return '降低产量 '+t.itemId;
  for(const [item,x] of Object.entries(test.inputs))if(x>Math.max(base.inputs[item]??0,base.pass?0:base.budget?.[item]??0)+1e-4)return '增加实测外供 '+item;
}
export function comparable(a,b){
  const supply=s=>s.ctx.boundaries.filter(t=>t.role==='supply').map(x=>[x.itemId,x.perMinute]).sort();
  const start=s=>preload(s.b).map(t=>[t.itemType,t.count]).sort();
  const goals=s=>planOf(s).request.plan.targets.map(x=>[x.itemId,x.perMinute]).sort();
  return {sameGoals:same(goals(a),goals(b)),sameSupply:same(supply(a),supply(b)),sameStartup:same(start(a),start(b)),
    sameBase:a.b.baseId===b.b.baseId,
    sameSceneInputs:same(a.ctx.run.scene.scheduledSlots,b.ctx.run.scene.scheduledSlots)&&
      same(a.ctx.run.scene.initialSlots.filter(x=>!x.ignoreStock),b.ctx.run.scene.initialSlots.filter(x=>!x.ignoreStock))};
}
