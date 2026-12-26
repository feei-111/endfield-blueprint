import {budget} from './cost.mjs';
import {continuousEngine} from './regional-engine.mjs';
import {search} from './search.mjs';
import {render} from './layout.mjs';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import * as E from './engine.mjs';
import {registry as r,bases,prepare,label,definition,itemName,itemId,revision,requireThat as assert,checkCounts,exactCounts} from './planning.mjs';
import {page} from './feedback.mjs';
import {read,source} from './design-state.mjs';
import {values,scan,space,logistics,shape,region,overlap} from './design-graph.mjs';
import {decode,preload,restoreIds} from './verify.mjs';
import {insert,readPart} from './parts.mjs';

const builtin=fileURLToPath(new URL('../references/rebuild.json',import.meta.url));
const json=v=>JSON.stringify(v,null,2)+'\n';
const add=(o,k,n)=>{o[k]=(o[k]??0)+n;};
const natural=id=>r.queries.findItemDefinition(id)?.tags.includes('自然资源');
const names=o=>Object.fromEntries(Object.entries(o).map(([k,n])=>[itemName(k),n]));
const itemMap=o=>{
  const entries=Object.entries(o??{}).map(([k,n])=>[itemId(k),n]);
  const map=Object.fromEntries(entries);
  assert(entries.length===Object.keys(map).length,'同一物品使用了多个名称');
  return map;
};
const save=(file,v)=>writeFileSync(file,json(v));
async function assembleBase(entry,dir){
  assert([entry.source,entry.spec,entry.modules].filter(Boolean).length===1,'每座基地选择 source、spec 或 modules 之一');
  if(entry.spec){
    assert(entry.spec.base==null||entry.spec.base===entry.base,'基地规划与区域规格不符');
    const p=prepare({...entry.spec,base:entry.base});
    const result=await search(p);
    const {b,context}=result;
    // A standalone plan may simulate an external bus and unlimited intermediate
    // feeds. Materialize the bus, then force all feeds through shared stock.
    assert(!context.connections.length&&!context.run.scene.scheduledSlots?.length,'区域规划不支持图外带、管或定时补料');
    for(const e of context.run.scene.externalEntities){
      assert(e.definitionId.startsWith('log_hongs_bus')&&!b.entities[e.id],'无法内置外部设备 '+e.id);
      b.entities[e.id]=e;b.entityOrder.push(e.id);
    }
    for(const e of values(b))if(source(e)){
      for(const k of Object.keys(e.config))if(k.endsWith('.ignoreStock'))delete e.config[k];
    }
    b.description='区域联合生产 · 仓库仅取用两地共享库存。';
    return decode(E.serializeBlueprintDocumentForTransfer(b));
  }
  if(entry.source)return decode(json(read(resolve(dir,entry.source))));
  const now=new Date().toISOString();
  const b={schemaVersion:7,blueprintId:randomUUID(),version:'',baseId:entry.base,name:entry.name??entry.base,
    description:entry.description??'',initialGridPoint:{x:0,y:0},entities:{},entityOrder:[],slotLinks:[],regions:[],createdAt:now,updatedAt:now};
  for(const q of entry.modules??[])insert(b,readPart(q.name,q.library&&resolve(dir,q.library)),q);
  return decode(E.serializeBlueprintDocumentForTransfer(b));
}
function inspect(b,i,all,spec,raw,targets,direct,probe){
  const cfg=spec.bases[i],items=values(b),info=space({b},{},true);
  assert(items.length&&b.baseId===cfg.base,'基地不匹配或为空 '+cfg.base);
  const size=cfg.maxSize;
  if(size)assert(Array.isArray(size)&&size.length===2&&size.every(n=>Number.isInteger(n)&&n>0),'基地尺寸无效');
  const fits=info.x>=0&&info.y>=0&&(!size||info.x+info.width<=size[0]&&info.y+info.height<=size[1]);
  if(!fits&&probe?.diagnostic)probe.invalid.push('场地越界 '+cfg.base);
  else assert(fits,'基地超出尺寸 '+cfg.base);
  const power=E.collectPoweredEntityIds(items,r.entityDefinitions);
  let powerKW=0;
  checkCounts(exactCounts(cfg.exactCounts),items);
  for(const e of items){
    const d=definition(e);
    assert(d&&!e.definitionId.startsWith('cheat_'),'不可用设备 '+e.id);
    assert(!d.requiresPower||power.has(e.id),'缺少供电 '+e.id);
    powerKW+=d.powerDemand;
    const refs=b.slotLinks.filter(l=>l.source.entityId===e.id&&l.target.entityId==='warehouse');
    const id=refs[0]?.target.slotId;
    if(source(e)){
      assert(refs.length===1&&r.queries.findItemDefinition(id),'缺少仓库或暗管链接 '+e.id);
      assert(!natural(id)||Object.hasOwn(raw,id),'未允许的自然资源 '+e.id+' '+itemName(id));
      assert(!Object.hasOwn(direct,id),'直供物料被取货 '+e.id+' '+itemName(id));
    }
    for(const [k,v] of Object.entries(e.config)){
      if(k.endsWith('.ignoreStock')&&v)assert(source(e)&&Object.hasOwn(raw,id),'禁止无限中间品 '+e.id);
      if(k.endsWith('.initialCount')&&v){
        const prefix=k.slice(0,-'initialCount'.length);
        assert(Number.isInteger(v)&&v>0&&/^(seedcol|planter)_/.test(e.definitionId)&&e.config[prefix+'initialItemType']&&!e.config[prefix+'ignoreStock'],'禁止预置中间品 '+e.id);
      }
    }
  }
  for(const l of b.slotLinks)if(l.target.entityId==='warehouse')assert(b.entities[l.source.entityId]&&(source(b.entities[l.source.entityId])||b.entities[l.source.entityId].definitionId==='sp_hub_1'),'未知取货链接 '+l.id);
  for(const t of preload(b)){
    const e=b.entities[t.entityId],slot=definition(e).storageSlotGroups.find(g=>g.id===t.storageGroupId)?.slots.find(k=>k.id===t.slotId);
    assert(!targets[t.itemType]&&!direct[t.itemType]&&t.count<=slot?.capacity&&
      r.recipeDefinitions.some(rc=>rc.machineId===e.definitionId&&rc.inputs.some(f=>f.itemId===t.itemType)),'非法启动料 '+e.id);
  }
  const doc={...E.createWorldDocument({baseId:b.baseId}),entities:b.entities,entityOrder:b.entityOrder,slotLinks:b.slotLinks};
  const scene=E.createPlannerPlacementScene(r,{blueprint:b,scene:{externalEntities:[],externalSlotLinks:[],initialSlots:[],scheduledSlots:[],powerMode:'infinite'}});
  const checks=E.resolvePlacementValidations({document:probe?doc:scene,workspace:{registry:r,state:E.createWorkspaceState()},state:E.createEditorStateReadWrite()});
  const bad=Object.entries(checks).find(([,v])=>!v.canPlace);
  if(bad&&probe?.diagnostic)probe.invalid.push('放置失败 '+bad[0]);
  else assert(!bad,'放置失败 '+bad?.[0]+' '+bad?.[1].reasons.map(x=>x.message).join(' '));
  const {orphans}=scan(b);
  assert(!orphans.length,'孤线 '+orphans.slice(0,4).join());
  const limits=E.collectBaseFacilityUsage({registry:r,document:doc,relatedDocuments:all.filter(d=>d!==b)});
  for(const a of limits.maps)for(const k of ['deviceCount','pressure'])
    assert(a[k+'Limit']==null||a[k]<=a[k+'Limit'],a.name+' 超限 '+k);
  for(const a of [...limits.regionFacilities,...limits.areas.flatMap(a=>a.facilities)])assert(a.count<=a.limit,'设施超限 '+a.definitionId);
  assert(powerKW<=(cfg.maxPower??Infinity),'基地功率超限 '+cfg.base);
  const cost=budget(b,cfg,true,limits);
  return {doc,info:{base:b.baseId,space:info,powerKW,limits,cost,initial:preload(b)}};
}

export function simulateRegion(spec,all,probe){
  const {warmup=300,observe=3600,ticks=2,sink='warehouse'}=spec;
  const raw=itemMap(spec.resources),targets=itemMap(spec.targets),direct=itemMap(spec.direct);
  assert(!Object.keys(direct).some(id=>Object.hasOwn(raw,id)||Object.hasOwn(targets,id)),'直供中间物不可同时作为原料或目标');
  const keys=Object.keys(targets);
  assert(keys.length&&keys.every(k=>!Object.hasOwn(raw,k))&&[...Object.values(targets),...Object.values(direct)].every(n=>Number.isFinite(n)&&n>0),'区域目标或直供量错误');
  assert([2,4].includes(ticks)&&Number.isSafeInteger(observe)&&observe>0&&Number.isSafeInteger(warmup)&&warmup>=0,'区域仿真时间或步频不合法');
  assert(['warehouse','rebuilding'].includes(sink),'sink 必须是 warehouse 或 rebuilding');
  assert(all.length>=1&&all.length===spec.bases.length&&new Set(all.map(b=>b.baseId)).size===all.length,'基地数量不匹配或有重复');
  const tags=all.map(b=>bases.find(x=>x.id===b.baseId)?.tag);
  assert(tags[0]&&tags.every(t=>t===tags[0]),'必须使用同地区基地');
  const limits=Object.entries(raw).map(([id,n])=>{
    const unlimited=r.queries.findItemDefinition(id)?.tags.includes('无限供应');
    assert(natural(id)&&(unlimited?n==='infinite':Number.isSafeInteger(n)&&n>0),'自然资源或供给上限错误 '+itemName(id));
    return {itemId:id,mode:unlimited?'infinite':'rate',perMinute:unlimited?0:n};
  });
  const basesInfo=all.map((b,i)=>inspect(b,i,all,spec,raw,targets,direct,probe));
  const powerKW=basesInfo.reduce((v,t)=>v+t.info.powerKW,0);
  assert(powerKW<=(spec.maxPower??Infinity),'区域功率超限');
  checkCounts(exactCounts(spec.exactCounts),all.flatMap(values));
  function compile(docs){
    const document=E.createFactorioDenseRegionalDocument({documents:docs,registry:r});
    return {document,topology:E.compileSimulationTopology({document,registry:r,
      poweredEntityIds:E.collectPoweredEntityIds(values(document),r.entityDefinitions),simulationMode:'regional-multi-base',
      activeActivityIds:[],standardTickRate:ticks,regionalResources:limits})};
  }
  const docs=basesInfo.map(t=>t.doc);
  const {document,topology:top}=compile(docs);
  const make=(topology,initialSlots=[],offset=0)=>E.createFactorioDenseBlueprintEngine(r,{topology,powerMode:'infinite',initialSlots,
    onRecipeCompleted:probe?((t,d,c,k)=>probe.complete(t+offset,d,k)):undefined});
  const opening=[],ahead={};
  let live;
  if(spec.startup){
    const {seconds,items,continuous=false}=spec.startup;
    assert(typeof continuous==='boolean','startup.continuous 须为布尔值');
    assert(Number.isSafeInteger(seconds)&&seconds>0&&Array.isArray(items)&&new Set(items.map(itemId)).size===items.length,'先启时间或收获列表错误');
    const boot={...docs[0]};
    if(spec.startup.pause?.length){
      const muted=new Set(spec.startup.pause);
      for(const id of muted)assert(boot.slotLinks.some(l=>l.source.entityId===id)&&source(boot.entities[id]),'先启暂停项须为取货口 '+id);
      boot.slotLinks=boot.slotLinks.filter(l=>!muted.has(l.source.entityId));
    }
    const {topology}=compile([boot]);
    if(continuous){
      assert(all.length===1,'连续开机限同一基地');
      live=continuousEngine(r,topology,probe?((t,d,c,k)=>probe.complete(t,d,k)):undefined);
    }
    const first=live??make(topology);
    try{
      for(let t=0;t<seconds*ticks;t++)first.advance();
      for(const id of items.map(itemId)){
        assert(!natural(id)&&!direct[id]&&!targets[id],'先启仅允许自产的非直供中间品');
        const slot=first.readSlots().find(k=>k.slotId.includes('warehouse:')&&topology.slots[k.slotId].lock===id);
        if(slot?.count>0&&!slot.ignoreStock){
          ahead[itemName(id)]=slot.count;
          if(!live)opening.push({entityId:'device:warehouse:'+document.baseId,storageGroupId:'warehouse',slotId:id,itemType:id,count:slot.count,ignoreStock:false});
        }
      }
    if(live)live.connect(top);
    }finally{if(!live)first.dispose();}
  }
  const depot=sink==='rebuilding'?top.regionalRebuildingDepot:null;
  if(sink==='rebuilding'){
    assert(depot&&!(warmup%depot.periodSeconds)&&!(observe%depot.periodSeconds),'重建观测和预热时间须为扣料周期的整数倍');
    assert(depot.inputs.length===keys.length&&depot.inputs.every(v=>targets[v.itemId]===60*v.count/depot.periodSeconds),'重建目标须与引擎扣料一致');
  }
  const deviceFlows=all.map(()=>({}));
  const meter=new Map(),pulls={},deposits={},received={},byBase=all.map(()=>({})),issues=[];
  const inline=Object.fromEntries(Object.keys(direct).map(id=>[id,{pull:0,deposit:0,consumed:0,byMachine:{}}]));
  for(const [key,v] of Object.entries(top.transferEdges)){
    const a=top.devices[top.ports[v.sourcePortId].deviceId],b=top.devices[top.ports[v.targetPortId].deviceId];
    const input=source(a)||a.definitionId==='sp_hub_1',box=['storager_1','loader_1','udpipe_loader_1','udpipe_loader_2'].includes(b.definitionId);
    const output=b.definitionId==='wonder_supply_port_1',process=b.sourceEntityId&&!logistics(b)&&!box&&!output;
    if(!input&&!box&&!output&&!process&&(!a.sourceEntityId||logistics(a)))continue;
    const base=input?all.findIndex(d=>a.sourceEntityId?.startsWith('dense-base:'+d.baseId+':')):-1;
    if(input)assert(base>=0,'无法定位输入基地 '+a.sourceEntityId);
    const endpoint=device=>{
      if(!device.sourceEntityId||logistics(device))return;
      const i=all.findIndex(d=>device.sourceEntityId.startsWith('dense-base:'+d.baseId+':'));
      if(i<0)return;
      const id=device.sourceEntityId.slice(('dense-base:'+all[i].baseId+':').length);
      return deviceFlows[i][id]??={inputs:{},outputs:{}};
    };
    meter.set(key,{input,box,output,process,base,to:b.sourceEntityId,a:endpoint(a),b:endpoint(b)});
  }
  const engine=live??make(top,opening,(spec.startup?.seconds??0)*ticks),timeline=[],windows=Array.from({length:4},()=>({}));
  const stock=()=>{const slots=new Map(engine.readSlots().map(x=>[x.slotId,x.count]));return depot?.inputs.map(k=>slots.get(k.slotId))??[];};
  let previous,passed=0,period={},step,firstMiss,initial;
  const collect=x=>{
    const row=meter.get(x.edgeId);if(!row)return;
    const id=x.itemType,n=x.amount,part=inline[id];
    if(part){
      if(row.input)part.pull+=n;
      if(row.box)part.deposit+=n;
      if(step>0&&row.process){part.consumed+=n;add(part.byMachine,row.to,n);}
    }
    if(step<=0)return;
    if(row.a)add(row.a.outputs,id,n);
    if(row.b)add(row.b.inputs,id,n);
    if(row.input){add(pulls,id,n);add(byBase[row.base],id,n);}
    if(row.box)add(deposits,id,n);
    if(row.output)add(period,id,n);
    const amount=depot?(row.output?n:0):((row.box?n:0)-(row.input?n:0));
    if(amount&&targets[id]){
      add(received,id,amount);
      add(windows[Math.floor(4*(step-1)/(observe*ticks))],id,amount);
    }
  };
  try{
    for(step=1-warmup*ticks;step<=observe*ticks;step++){
      if(step===1){initial=previous=stock();probe?.sample('start',engine.readSlots());}
      engine.advance();engine.visitTransfers(collect);
      if(probe&&step>0&&step%(ticks*3600)===0)probe.sample('hour'+step/(ticks*3600),engine.readSlots());
      if(depot&&step>0&&step%(ticks*depot.periodSeconds)===0){
        const now=stock(),inflow=depot.inputs.map(v=>period[v.itemId]??0);
        const ok=depot.inputs.every((v,i)=>previous[i]+inflow[i]-now[i]===v.count);
        if(ok)passed++;else firstMiss??=step/ticks;
        timeline.push({sec:step/ticks,in:inflow,depot:now,ok});previous=now;period={};
      }
    }
    if(probe){
      probe.sample('end',engine.readSlots());
      // Confirm the last in-progress burn. Never count the lookahead as production.
      for(let t=0;t<probe.lookahead;t++)engine.advance();
    }
  }finally{engine.dispose();}
  const rate=n=>+((n??0)*60/observe).toFixed(5);
  const rates=o=>names(Object.fromEntries(Object.entries(o).map(([k,v])=>[k,rate(v)])));
  const check=(code,data)=>issues.push({code,...data});
  for(const id of keys)if((received[id]??0)*60+1e-6<targets[id]*observe)
    check('output-shortfall',{name:itemName(id),need:targets[id],actual:rate(received[id])});
  for(const [id,v] of Object.entries(inline)){
    if(v.pull||v.deposit)check('warehouse-transit',{name:itemName(id),pull:v.pull,deposit:v.deposit});
    if(v.consumed*60+1e-6<direct[id]*observe)check('direct-shortfall',{name:itemName(id),need:direct[id],actual:rate(v.consumed)});
  }
  for(const [i,t] of basesInfo.entries()){
    t.info.pulls=rates(byBase[i]);
    t.info.nodes=Object.entries(deviceFlows[i]).map(([id,f])=>{
      const e=all[i].entities[id];
      const flows=x=>Object.entries(x).map(([itemId,n])=>({itemId,perMinute:rate(n)}));
      return {entity:{id},purpose:source(e)?'supply':e.definitionId==='wonder_supply_port_1'?'product':'production',
        inputs:flows(f.inputs),outputs:flows(f.outputs)};
    });
    for(const [id,n] of Object.entries(itemMap(spec.bases[i].caps))){
      assert(natural(id)&&Number.isFinite(n)&&n>=0,'无效基地供给上限');
      if((byBase[i][id]??0)*60>n*observe+1e-6)check('base-limit',{base:t.info.base,name:itemName(id),limit:n,actual:rate(byBase[i][id])});
    }
  }
  for(const reason of probe?.invalid??[])check('invalid-layout',{reason});
  if(firstMiss)check('missed-delivery',{firstMiss});
  issues.push(...top.diagnostics.filter(d=>d.severity==='error'));
  return {pass:!issues.length,revision,sink,targets:names(targets),warmup,observe,ticks,ahead,area:basesInfo.reduce((v,t)=>v+t.info.space.area,0),
    powerKW,bases:basesInfo.map(t=>t.info),rates:rates(received),received:names(received),pulls:rates(pulls),deposits:rates(deposits),
    windows:windows.map(names),direct:names(inline),issues,diagnostics:top.diagnostics,
    deliveries:depot?{passed,scheduled:timeline.length,initial,final:previous,order:depot.inputs.map(t=>itemName(t.itemId))}:undefined,timeline};
}

export function regionPage(b,info,report,exchange){
  const cfg=bases.find(t=>t.id===b.baseId),counts={};
  for(const e of values(b))add(counts,label(definition(e)),1);
  const ports=info.nodes.filter(n=>n.purpose==='supply').flatMap(n=>n.outputs.map(f=>({
    role:'supply',entityId:n.entity.id,...b.entities[n.entity.id].position,name:itemName(f.itemId),actual:f.perMinute})));
  const startup=info.initial.map(t=>({...t,...b.entities[t.entityId].position,name:itemName(t.itemType)}));
  const size=[info.space.x+info.space.width,info.space.y+info.space.height];
  return render(b,{base:cfg.tag+cfg.name,revision,regional:true,counts,ports,startup,size,powerKW:info.powerKW,
    engine:'factorio-dense',ticksPerSecond:report.ticks,warmup:report.warmup,observed:report.observe,exchange,
    targets:Object.entries(report.rates).map(([name,actual])=>({name,actual,perMinute:report.targets[name]})),
    inputs:[],bus:b.description,streams:[],connections:[]},info);
}

function regionQuery(root,request){
  const q=!request?{}:request.trimStart().startsWith('{')?JSON.parse(request):read(request);
  const report=read(join(root,'report.json'));
  const section=q.section??'bases';
  if(section==='bases')return page(report.bases.map(({base,space,powerKW,pulls})=>({base,space,powerKW,pulls})),q);
  if(section==='direct')return page(Object.entries(report.direct).filter(([name])=>!q.item||q.item===name).map(([name,x])=>({name,...x,perMinute:x.consumed*60/report.observe})),q);
  if(section==='issues')return page(report.issues.filter(t=>!q.code||t.code===q.code),q);
  if(section==='timeline')return page(report.timeline.filter(t=>q.ok===undefined||t.ok===q.ok),q);
  assert(section==='devices','未知区域查询 '+section);
  const box=q.region&&region(q.region,q.base??report.bases.find(v=>v.base==='wuling_protocol_core')?.base),rows=[];
  for(const [i,info] of report.bases.entries()){
    if(q.base&&q.base!==info.base)continue;
    const b=read(join(root,'base-'+(i+1),'blueprint.json'));
    const map=new Map(info.nodes.map(t=>[t.entity.id,t]));
    for(const e of values(b)){
      if(q.id&&e.id!==q.id||logistics(e))continue;
      const row=shape(e),n=map.get(e.id);
      if(box&&!overlap(row,box)||q.type&&![row.name,row.type].includes(q.type))continue;
      const rates=flows=>(flows??[]).map(v=>({name:itemName(v.itemId),perMinute:v.perMinute}));
      rows.push({base:b.baseId,...row,inputs:rates(n?.inputs),outputs:rates(n?.outputs)});
    }
  }
  return page(rows,q);
}

export async function regionCommand(action,input,out){
  if(action==='query')return regionQuery(resolve(input),out);
  assert(['make','check'].includes(action)&&input,'region make 规格.json 输出目录 或 region check 成果目录');
  const make=action==='make',file=make?(input==='rebuild'?builtin:resolve(input)):resolve(input,'region.json');
  const dir=dirname(file),spec=read(file);
  assert(Array.isArray(spec.bases)&&spec.bases.length>=1,'缺少基地列表');
  const root=make?resolve(out||'.'):dir;
  if(make)assert(out&&!existsSync(join(root,'region.json'))&&!existsSync(join(root,'report.json')),'请指定新输出目录');
  const assembled=[];
  const recipe=structuredClone(spec);
  for(const [i,entry] of spec.bases.entries()){
    const folder=join(root,'base-'+(i+1));
    if(make)assert(!existsSync(folder),'基地输出目录已存在 '+folder);
    const b=await assembleBase(entry,dir);
    if(!make){
      const game=E.exportGameBlueprint(b,r).blueprint;
      if(game)assert(JSON.stringify(game)===JSON.stringify(read(join(folder,'game.akeblueprint.json'))),'交换文件与当前蓝图不符 '+entry.base);
    }
    assembled.push(b);
    const next=recipe.bases[i];
    if(entry.spec){
      next.exactCounts={...entry.spec.exactCounts,...entry.exactCounts};
      if(entry.spec.maxDevices!=null)next.maxDevices=Math.min(entry.maxDevices??Infinity,entry.spec.maxDevices);
      if(entry.spec.reservedDevices!=null)next.reservedDevices=Math.max(entry.reservedDevices??0,entry.spec.reservedDevices);
      next.maxPower=Math.min(entry.maxPower??Infinity,entry.spec.maxPower??Infinity);
      if(!Number.isFinite(next.maxPower))delete next.maxPower;
    }
    delete next.modules;delete next.spec;next.source='base-'+(i+1)+'/blueprint.json';
  }
  const report=simulateRegion(recipe,assembled);
  if(make){
    mkdirSync(root,{recursive:true});
    save(join(root,'report.json'),report);
    if(report.pass){
      for(const [i,b] of assembled.entries()){
        const folder=join(root,'base-'+(i+1)),game=E.exportGameBlueprint(b,r);
        mkdirSync(folder,{recursive:true});
        save(join(folder,'blueprint.json'),b);
        if(game.blueprint){
          restoreIds(b,E.convertGameBlueprint(game.blueprint,r,{baseId:b.baseId}));
          save(join(folder,'game.akeblueprint.json'),game.blueprint);
        }
        const exchange={geometry:!!game.blueprint,simulated:false,issues:game.issues};
        save(join(folder,'report.json'),{...report.bases[i],exchange});
        writeFileSync(join(folder,'layout.html'),regionPage(b,report.bases[i],report,exchange));
      }
      save(join(root,'region.json'),recipe);
    }
  }
  return {...report,directory:root};
}
