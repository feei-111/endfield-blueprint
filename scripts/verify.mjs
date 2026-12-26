import {budget} from './cost.mjs';
import * as E from './engine.mjs';
import {availableParallelism} from 'node:os';
import {Worker} from 'node:worker_threads';
import {isDeepStrictEqual} from 'node:util';
import {registry as r, definition, label, rect, flow, round, itemName, requireThat,checkCounts} from './planning.mjs';

export function decode(text) {
  text=text.replace(/^\uFEFF/,'');
  const b=E.decodeRemoteNativeBlueprint(JSON.parse(text));
  const parsed=E.parseBlueprintTransferText(text,r);
  requireThat(parsed && parsed.entityOrder.length===b.entityOrder.length,'网页导入校验失败');
  const document=E.createImportedBlueprintDocument(parsed);
  // 原生文件必须自己声明取货物料，不能让验收场景中的无限库存掩盖损坏的设置。
  for(const e of Object.values(document.entities)){
    if(e.definitionId!=='unloader_1')continue;
    const item=e.config['storageSlotGroups[0].slots[0].lock'];
    requireThat(item && warehouseItem(document,e.id)===item,e.id+' 取货口物料和仓库链接不一致');
  }
  return document;
}

function warehouseItem(b,id){
  const links=b.slotLinks.filter(l=>l.source.entityId===id && l.target.entityId==='warehouse');
  return links.length===1?links[0].target.slotId:undefined;
}

const bus=e=>['log_hongs_bus','log_hongs_bus_source'].includes(e.definitionId);
const flip={NORTH:'SOUTH',EAST:'WEST',SOUTH:'NORTH',WEST:'EAST'};
export function capture(plan,c) {
  E.assertPlannerCandidateBounds(r,c);
  E.assertPlannerWarehousePorts(r,plan.request,c);
  const {blueprint:b,...run}=structuredClone(c.execution);
  const {width,height}=c.metrics;
  const nodes=c.seed.network.nodes.map(({entity,inputs,outputs,recipeId,purpose,reactorChannels,external})=>
    ({entity:{id:entity.id},inputs,outputs,recipeId,purpose,reactorChannels,external}));
  const connections=structuredClone(c.connections);
  // 谷地已有存取线，直线方案转到地图上边。旋转外接测试口，保持进出方向一致。
  if(plan.base.tag==='四号谷地' && run.scene.externalEntities.some(bus)) {
    run.scene.externalEntities=run.scene.externalEntities.filter(e=>!bus(e));
    for (const e of [...Object.values(b.entities),...run.scene.externalEntities]) {
      const t=rect(e);
      e.position={x:width-t.x-t.width,y:height-t.y-t.height};
      e.rotation=(e.rotation+180)%360;
    }
    for (const k of connections) {
      k.position={x:width-1-k.position.x,y:height-1-k.position.y}; k.edge=flip[k.edge];
    }
    b.description=b.description.replace('请在包围盒外下侧自行放置','上侧贴合基地内置存取线');
  }
  // 统一以实际占用格的左上角为原点，交换格式会自动裁掉空边。
  const boxes=Object.values(b.entities).map(rect);
  const x=Math.min(...boxes.map(t=>t.x)),y=Math.min(...boxes.map(t=>t.y));
  const size=[Math.max(...boxes.map(t=>t.x+t.width))-x,Math.max(...boxes.map(t=>t.y+t.height))-y];
  for(const e of [...Object.values(b.entities),...run.scene.externalEntities,...connections])
    e.position={x:e.position.x-x,y:e.position.y-y};
  b.description=b.description.replace(width+' × '+height,size.join(' × '));
  run.collectAnalysis=true;
  run.observationSeconds=Math.max(run.observationSeconds,plan.spec.observe??(preload(b).length?3600:300));
  const boundaries=[];
  for(const n of nodes) {
    if(!['supply','product','byproduct'].includes(n.purpose)) continue;
    const entityId=n.entity.id, incoming=n.purpose==='supply';
    const flows=incoming?n.outputs:n.inputs;
    for(const f of flows) {
      const id='boundary:'+boundaries.length;
      run.probes.push({id,entityIds:[entityId],itemId:f.itemId,direction:incoming?'output':'input'});
      boundaries.push({id,entityId,role:n.purpose,...flow(f)});
    }
  }
  const saved=E.serializeBlueprintDocumentForTransfer(b);
  return {saved,context:{run,nodes,connections,boundaries,size,supplyAudit:c.supplyAudit}};
}

export function inspect(b,p,ctx) {
  requireThat(b.baseId===p.base.id,'蓝图基地与输入不一致');
  const entities=Object.values(b.entities);
  checkCounts(p.expected,entities);
  for(const [id,pinned] of Object.entries(ctx.locks??{}))
    requireThat(isDeepStrictEqual(pinned,b.entities[id]),'锁定设备已变化 '+id);
  if(p.request.options.warehousePortPlacement==='full-side'){
    requireThat(entities.some(e=>e.definitionId==='unloader_1'||e.definitionId==='loader_1'),
      '要求存取口占满一边，但图中没有仓库存取口');
  }
  requireThat(entities.length>0 && entities.length===new Set(b.entityOrder).size,'蓝图为空或实体清单不一致');
  const powered=E.collectPoweredEntityIds(entities,r.entityDefinitions);
  let power=0;
  const counts={};
  for(const e of entities) {
    const d=definition(e);
    requireThat(d && !d.id.startsWith('cheat_'),'不可交付的设备 '+e.definitionId);
    const t=rect(e);
    requireThat(t.x>=0 && t.y>=0 && t.x+t.width<=ctx.size[0] && t.y+t.height<=ctx.size[1],e.id+' 超出布局边界');
    requireThat(!d.requiresPower || powered.has(e.id),label(d)+' 缺少供电桩覆盖');
    power+=d.powerDemand;
    const name=label(d);
    counts[name]=(counts[name]??0)+1;
  }
  requireThat(ctx.size.every((v,i)=>v<=p.size[i]),'占地超过指定上限');
  requireThat(power<=(p.spec.maxPower??Infinity),'用电 '+power+' kW 超过上限');
  const document=E.createPlannerPlacementScene(r,{blueprint:b,...ctx.run});
  const checks=E.resolvePlacementValidations({document,workspace:{registry:r,state:E.createWorkspaceState()},state:E.createEditorStateReadWrite()});
  const errors=Object.entries(checks).filter(([,v])=>!v.canPlace);
  requireThat(!errors.length,errors.slice(0,3).map(([id,v])=>id+' '+v.reasons.map(x=>x.message).join('、')).join(' / '));
  for (const entry of ctx.boundaries) {
    requireThat(b.entities[entry.entityId], '缺失输入或输出设备 '+entry.entityId);
    if(entry.role!=='supply') continue;
    if(b.entities[entry.entityId].definitionId==='unloader_1'){
      const initial=ctx.run.scene.initialSlots.filter(slot=>slot.entityId===entry.entityId);
      requireThat(warehouseItem(b,entry.entityId)===entry.itemId && initial.every(slot=>slot.itemType===entry.itemId),
        entry.entityId+' 仓库取货物料与回放供料不一致');
    }
    requireThat(!p.request.plan.targets.some(x=>x.itemId===entry.itemId),'不能直接外供成品 '+entry.name);
    requireThat(!p.allowed || p.allowed.includes(entry.itemId),'出现未允许的输入 '+entry.name);
  }
  const cost=budget(b,p.spec);
  return {powerKW:power,counts,cost};
}

export async function simulate(b,p,ctx) {
  return simulateInspected(b,p,ctx,inspect(b,p,ctx));
}

async function simulateInspected(b,p,ctx,physical) {
  const cycleSkip=p.spec.cycleSkip??(ctx.run.observationSeconds>=600);
  const report=await E.executeFactorioDenseBlueprint(r,{...ctx.run,blueprint:b,cycleSkip},undefined,2);
  const rate=id=>report.probes.find(x=>x.id===id)?.perMinute;
  const results=p.request.plan.targets.map(x=>({...flow(x),actual:round(rate(x.itemId))}));
  const pass=report.status==='completed'&&report.observationSeconds===ctx.run.observationSeconds&&!report.diagnostics.some(t=>t.severity==='error')&&E.meetsProductionTargets(p.request,report) && E.meetsOperatingLimits(ctx.supplyAudit,report)
    && E.meetsReactorProduction(r,{seed:{network:{nodes:ctx.nodes}}},report);
  const problems=report.diagnostics.filter(d=>d.severity==='error').map(d=>d.message);
  requireThat(pass,'仿真未通过 '+report.status+' '+results.map(f=>f.name+' '+f.actual+'/'+f.perMinute).join('、')+' '+problems.slice(0,2).join(' '));
  const ovens=ctx.run.probes.filter(probe=>probe.id.startsWith('oven:'));
  for(const target of p.request.plan.targets){
    const group=ovens.filter(probe=>probe.itemId===target.itemId);
    if(group.length)requireThat(group.every(probe=>rate(probe.id)+1e-6>=target.perMinute/group.length),
      '部分洪炉未达额定产量');
  }
  const ports=ctx.boundaries.map(k=>({...k,actual:round(rate(k.id)),...b.entities[k.entityId].position}));
  const totals=new Map();
  for(const f of ports.filter(k=>k.role==='supply')) {
    const v=totals.get(f.itemId)??{...flow(f),perMinute:0,actual:0};
    v.perMinute=round(v.perMinute+f.perMinute);
    v.actual=round(v.actual+f.actual);
    totals.set(f.itemId,v);
  }
  const startup=[...ctx.run.scene.initialSlots.filter(s=>!s.ignoreStock),...ctx.run.scene.scheduledSlots];
  for (const s of preload(b)) if(!startup.some(row=>sameSlot(row,s))) startup.push(s);
  const startItems=startup.map(s=>{
    const e=b.entities[s.entityId];
    return {...s,...(e?{...e.position,device:label(definition(e))}:{}),...(s.itemType?{name:itemName(s.itemType)}:{})};
  });
  const darkPipes=new Set(ctx.boundaries.filter(x=>b.entities[x.entityId].definitionId.startsWith('udpipe_unloader_')).map(x=>x.entityId));
  const streams=[];
  if(darkPipes.size && report.analysis){
    const byPort=new Map(report.analysis.ports.map(v=>[v.id,v]));
    for(const transfer of report.analysis.transfers){
      const out=byPort.get(transfer.sourcePortId);
      if(!out || !darkPipes.has(out.entityId))continue;
      const perMinute=transfer.windowAmounts.reduce((sum,v)=>sum+v,0)*60/report.observationSeconds;
      streams.push({entityId:out.entityId,port:out.portId,name:itemName(transfer.itemId),
        perMinute:round(perMinute),windowAmounts:transfer.windowAmounts});
    }
  }
  return {base:p.base.tag+p.base.name,size:ctx.size,...physical,targets:results,inputs:[...totals.values()],ports,streams,
    startup:startItems,connections:ctx.connections,bus:b.description.split('\n').find(s=>s.startsWith('存取线')),
    engine:report.engineKind,ticksPerSecond:ctx.run.engine?.ticksPerSecond??2,warmup:ctx.run.warmupSeconds,
    observed:report.observationSeconds,cycleSkip:report.cycleSkip,powerMode:ctx.run.scene.powerMode,diagnostics:report.diagnostics,
    deviceStatuses:report.deviceStatuses,probes:report.probes};
}

const sameSlot=(a,b)=>a.entityId===b.entityId && a.storageGroupId===b.storageGroupId && a.slotId===b.slotId;
export function preload(b) {
  const slots=[];
  for (const e of Object.values(b.entities)) {
    definition(e).storageSlotGroups.forEach((g,i)=>g.slots.forEach((s,j)=>{
      const prefix='storageSlotGroups['+i+'].slots['+j+'].';
      const count=e.config[prefix+'initialCount'],itemType=e.config[prefix+'initialItemType'];
      if(count>0 && itemType && !e.config[prefix+'ignoreStock'])
        slots.push({entityId:e.id,storageGroupId:g.id,slotId:s.id,itemType,count,ignoreStock:false});
    }));
  }
  return slots;
}

// 只在回放场景补入有限的启动库存与原图已声明的暗管入口供料。
function supplyPatches(b,ctx) {
  const patches=preload(b).filter(s=>!ctx.run.scene.initialSlots.some(row=>sameSlot(row,s)));
  for(const port of ctx.boundaries.filter(k=>k.role==='supply')) {
    const e=b.entities[port.entityId];
    if(!e.definitionId.startsWith('udpipe_unloader_')) continue;
    const link=b.slotLinks.find(x=>x.source.entityId===e.id && x.target.entityId==='warehouse' && x.target.slotId===port.itemId);
    if(link) patches.push({entityId:e.id,storageGroupId:link.source.storageSlotGroupId,slotId:link.source.slotId,
      itemType:port.itemId,count:1,ignoreStock:true});
  }
  return patches;
}

// 交换格式重建了 ID。按设备、格位和旋转一一匹配，仅重命名引用以复用同一组测点。
export function restoreIds(source,d) {
  const key=e=>[e.definitionId,e.position.x,e.position.y,e.rotation].join(',');
  const originals=new Map(Object.values(source.entities).map(e=>[key(e),e.id]));
  const ids=new Map();
  for(const e of Object.values(d.entities)){
    const id=originals.get(key(e));
    requireThat(id,'交换文件回读后设备或朝向有变化 '+key(e));
    ids.set(e.id,id); originals.delete(key(e));
  }
  requireThat(!originals.size,'交换文件回读后缺少 '+originals.size+' 个实体');
  const entities=Object.fromEntries(Object.values(d.entities).map(e=>[ids.get(e.id),{...e,id:ids.get(e.id)}]));
  for(const link of d.slotLinks) for(const end of [link.source,link.target]) end.entityId=ids.get(end.entityId)??end.entityId;
  return {...d,entities,entityOrder:d.entityOrder.map(id=>ids.get(id))};
}

// 短回放的线程启动开销较大。并发额度包含当前线程，不足三路时补料回放按需排队。
function replayCapacity(p,ctx) {
  return ctx.run.observationSeconds<600?1:Math.min(3,p.spec.workers??availableParallelism());
}

// 只有线程启动或通信失败才重试。仿真未达标是确定的结果，直接用于报告。
function replayInWorker(blueprint,plan,context) {
  try {
    const worker=new Worker(new URL('./replay-worker.mjs',import.meta.url),{
      workerData:{blueprint,plan,context},execArgv:[]
    });
    return new Promise(resolve=>{
      let result;
      worker.once('message',value=>{result=value;});
      worker.once('error',e=>{if(process.env.END_FIELD_DEBUG)console.error('复测线程异常',e.message);});
      worker.once('exit',code=>resolve(code===0?result:null));
    });
  } catch {return null;}
}

export async function replaySummary(blueprint,plan,context) {
  try {
    const {targets}=await simulate(blueprint,plan,context);
    return {passed:true,targets};
  } catch(e) {
    return {passed:false,reason:e.message};
  }
}

async function readback(b,p,ctx,capacity,alongsideNative) {
  const {blueprint,issues}=E.exportGameBlueprint(b,r);
  const summary={format:'akeblueprint/1',issueCodes:[...new Set(issues.map(x=>x.code))],geometry:false,simulated:false};
  if(!blueprint) return {summary,issues};
  try {
    const text=JSON.stringify(blueprint,null,2);
    requireThat(E.parseBlueprintTransferText(text,r),'网页无法回读交换文件');
    const decoded=restoreIds(b,E.convertGameBlueprint(JSON.parse(text),r,{baseId:b.baseId}));
    summary.geometry=true;
    // Geometry was checked against every original ID above. Configuration loss
    // belongs in the exchange audit and must not turn into a false lock error.
    if(ctx.locks)ctx={...ctx,locks:undefined};
    const patches=supplyPatches(b,ctx);
    let supplemented;
    if(patches.length){
      supplemented=structuredClone(ctx);
      supplemented.run.scene.initialSlots.push(...patches);
    }
    const direct=alongsideNative?replayInWorker(decoded,p,ctx):null;
    const parallel=supplemented && capacity>=2?replayInWorker(decoded,p,supplemented):null;
    const result=await direct??await replaySummary(decoded,p,ctx);
    if(result.passed) {
      summary.simulated=true;
      summary.targets=result.targets;
      await parallel;
    } else {
      summary.reason=result.reason;
      if(supplemented){
        const queued=alongsideNative && capacity===1?replayInWorker(decoded,p,supplemented):parallel;
        const checked=await queued??await replaySummary(decoded,p,supplemented);
        summary.supplement={patches,...checked};
      }
    }
  } catch(e) {summary.reason=e.message;}
  return {blueprint:summary.geometry?blueprint:null,summary,issues};
}

export async function exchange(b,p,ctx) {
  return readback(b,p,ctx,replayCapacity(p,ctx),false);
}

export async function verifyAll(b,p,ctx) {
  const capacity=replayCapacity(p,ctx);
  if(capacity===1)return {stats:await simulate(b,p,ctx),game:await exchange(b,p,ctx)};
  // 先检验原生图的几何与约束，避免为非法候选派发回放。原生错误优先且必须上抛。
  const physical=inspect(b,p,ctx);
  const [native,converted]=await Promise.allSettled([
    simulateInspected(b,p,ctx,physical),
    readback(b,p,ctx,capacity-1,true)
  ]);
  if(native.status==='rejected')throw native.reason;
  if(converted.status==='rejected')throw converted.reason;
  return {stats:native.value,game:converted.value};
}

// A short run can eliminate a stalled layout. It can never accept one.
// Keep all warmup, warehouse and seed settings identical to final validation.
export async function screen(b,p,ctx){
  const run=ctx.run;
  if(run.observationSeconds<=90||p.spec.screen===false)return;
  inspect(b,p,ctx);
  const report=await E.executeFactorioDenseBlueprint(r,{...run,blueprint:b,observationSeconds:60,
    collectAnalysis:false,cycleSkip:false},undefined,2);
  const stopped=p.request.plan.targets.filter(t=>t.perMinute>=2&&
    report.probes.find(v=>v.id===t.itemId)?.amount===0).map(t=>itemName(t.itemId));
  return {seconds:report.observationSeconds,stopped,pass:report.status==='completed'&&!stopped.length};
}
