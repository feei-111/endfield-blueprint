import {readFileSync,existsSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import * as E from './engine.mjs';
import {registry as r,definition,prepare,revision,itemId,flow,requireThat as assert} from './planning.mjs';
import {preload,inspect} from './verify.mjs';
import {values,logistics,refresh,fixed,bounds} from './design-graph.mjs';

export const read=file=>JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
export const source=e=>/^(unloader_1|udpipe_unloader_[12])$/.test(e.definitionId);
export const output=e=>['storager_1','loader_1','udpipe_loader_1','udpipe_loader_2'].includes(e.definitionId);
const first='storageSlotGroups[0].slots[0].';
const itemLink=(b,id)=>b.slotLinks.find(l=>l.source.entityId===id&&l.target.entityId==='warehouse')?.target.slotId;
export function setSource(b,e,name){
  assert(source(e),'不是仓库取货口或暗管出口 '+e.id);
  const item=itemId(name),g=definition(e).storageSlotGroups[0];
  assert((E.itemLogisticsKind(r,item)==='belt')===(e.definitionId==='unloader_1'),'供料种类和设备不匹配');
  b.slotLinks=b.slotLinks.filter(l=>l.source.entityId!==e.id);
  const link=r.queries.buildWarehouseSlotLinkForEntity({entityId:e.id,storageSlotGroupId:g.id,slotId:g.slots[0].id,itemId:item});
  b.slotLinks.push({...link,id:'supply-'+e.id});
  e.config[first+'ignoreStock']=true;
  if(e.definitionId==='unloader_1'){
    e.config[first+'lock']=item;
    if(e.config[first+'initialItemType'])e.config[first+'initialItemType']=item;
  }
}
export function setRecipe(e,id,channel){
  const d=definition(e),rc=r.queries.findRecipeDefinition(id);
  assert(rc&&rc.machineId===d.id,'配方不适用于 '+e.id+' '+id);
  const i=d.recipeChannels.findIndex(c=>c.id===(channel??'default'));
  assert(i!==-1,'请从设备信息选择配方通道 '+e.id);
  const c=d.recipeChannels[i];
  e.config.channelRecipes={...e.config.channelRecipes,[c.id]:id};
  e.config['recipeChannels['+i+'].manualRecipeOnly']=true;
}
const recipeFlows=(rc,key)=>rc[key].map(({itemId,amount})=>flow({itemId,perMinute:60*amount/rc.durationSeconds}));
export function recipeNode(e,rc,old={}){
  return {...old,entity:{id:e.id},purpose:rc.environmentOutput?'environment':'production',
    recipeId:rc.id,inputs:recipeFlows(rc,'inputs'),outputs:recipeFlows(rc,'outputs')};
}
const emptyRun=()=>({engine:{kind:'factorio-dense',ticksPerSecond:2},collectAnalysis:true,
  scene:{externalEntities:[],externalSlotLinks:[],initialSlots:[],scheduledSlots:[],powerMode:'infinite'},
  probes:[],warmupSeconds:180,observationSeconds:300,inventorySampleCount:9,maxWallTimeMs:120000,activeActivityIds:[]});
export function planOf(s){
  assert(s.spec,'请先用 bind 指定原始生产需求');
  return prepare(s.spec);
}
export function sync(s,p=s.spec&&planOf(s)){
  const {b,ctx}=s,all=values(b),{run}=ctx,old=new Map(ctx.nodes.map(n=>[n.entity.id,n]));
  const keep=id=>Object.hasOwn(b.entities,id);
  const targets=p?.request.plan.targets??[];
  const retained=ctx.boundaries.filter(k=>keep(k.entityId)&&!source(b.entities[k.entityId])&&!output(b.entities[k.entityId]));
  const boundaries=[...retained],nodes=[];
  run.collectAnalysis=true;
  run.scene.initialSlots=run.scene.initialSlots.filter(x=>keep(x.entityId)&&!(source(b.entities[x.entityId])&&x.ignoreStock));
  const goalIds=targets.map(x=>x.itemId);
  const probes=run.probes.filter(q=>!goalIds.includes(q.id)&&!/^(boundary:|stash-submit:|oven:)/.test(q.id)&&q.entityIds.every(keep));
  const add=(e,role,f)=>{
    const id='boundary:'+e.id+':'+f.itemId;
    boundaries.push({id,entityId:e.id,role,...flow(f)});
  };
  const feeds=new Map();
  for(const e of all)if(source(e)){
    const item=itemLink(b,e.id);
    if(item)feeds.set(item,(feeds.get(item)??0)+1);
  }
  for(const e of all){
    const n=old.get(e.id),node={entity:{id:e.id},purpose:'auxiliary',inputs:[],outputs:[]};
    if(source(e)){
      const item=itemLink(b,e.id);
      if(item){
        const rate=p?.net.find(x=>x.itemId===item)?.perMinute??p?.environment.flatMap(x=>x.perDevice).find(x=>x.itemId===item)?.perMinute??0;
        const f=flow({itemId:item,perMinute:rate/feeds.get(item)});
        node.outputs=[f];node.purpose='supply';add(e,'supply',f);
        if(e.definitionId==='unloader_1'){
          const g=definition(e).storageSlotGroups[0];
          run.scene.initialSlots.push({entityId:e.id,storageGroupId:g.id,slotId:g.slots[0].id,itemType:item,count:1,ignoreStock:true});
        }
      }
    }else if(output(e)){
      const type=e.definitionId.startsWith('udpipe')?'pipe':'belt';
      const matching=targets.filter(t=>E.itemLogisticsKind(r,t.itemId)===type);
      node.inputs=n?.purpose==='byproduct'||(s.preserveOutputRoles&&n?.inputs?.length)?n.inputs:matching.map(t=>flow({...t,perMinute:t.perMinute/all.filter(a=>a.definitionId===e.definitionId).length}));
      node.purpose=n?.purpose??'product';
      for(const f of node.inputs)add(e,node.purpose,f);
      if(e.definitionId==='storager_1')for(const f of node.inputs.slice(0,1)){
        probes.push({id:'stash-submit:'+e.id,entityIds:[e.id],itemId:f.itemId,direction:'output'});
      }
    }else{
      const possible=p?.steps.filter((_,i)=>p.equipment[i]===e.definitionId)??[];
      const hint=new Set(possible.map(z=>z.recipe)).size===1?possible[0]?.recipe:null;
      const recipe=e.config.channelRecipes?.default??n?.recipeId??hint;
      const rc=recipe&&r.queries.findRecipeDefinition(recipe);
      if(rc&&rc.machineId===e.definitionId)Object.assign(node,recipeNode(e,rc,n));
      else if(n)Object.assign(node,n);
      else if(logistics(e))continue;
      if(e.definitionId==='xiranite_oven_1'&&node.outputs[0])
        probes.push({id:'oven:'+e.id,itemId:node.outputs[0].itemId,entityIds:[e.id],direction:'output'});
    }
    nodes.push(node);
  }
  for(const f of boundaries)probes.push({id:f.id,itemId:f.itemId,entityIds:[f.entityId],direction:f.role==='supply'?'output':'input'});
  for(const t of targets){
    const entityIds=all.filter(e=>output(e)&&(E.itemLogisticsKind(r,t.itemId)==='pipe')===e.definitionId.startsWith('udpipe')).map(e=>e.id);
    if(!entityIds.length)entityIds.push(...boundaries.filter(x=>x.role==='product'&&x.itemId===t.itemId).map(x=>x.entityId));
    probes.push({id:t.itemId,itemId:t.itemId,entityIds,direction:'input'});
  }
  ctx.nodes=nodes;ctx.boundaries=boundaries;run.probes=probes;
  const cycle=preload(b).length||all.some(e=>e.definitionId==='seedcol_1');
  run.observationSeconds=Math.max(run.observationSeconds,p?.spec.observe??(cycle?3600:300));
  run.warmupSeconds=Math.max(run.warmupSeconds,cycle?450:180);
  if(p?.base.tag==='武陵'&&!ctx.connections.length&&run.scene.externalEntities.every(x=>x.definitionId.startsWith('log_hongs_bus'))){
    const ext=run.scene.externalEntities=[];
    if(all.some(x=>['unloader_1','loader_1'].includes(x.definitionId))&&!all.some(x=>x.definitionId.startsWith('log_hongs_bus'))){
      const count=Math.ceil(ctx.size[0]/8);
      for(let i=0;i<=count;i++)ext.push({id:'external-bus-'+i,definitionId:i<count?'log_hongs_bus':'log_hongs_bus_source',
        position:{x:i*8,y:ctx.size[1]},rotation:i<count?90:0,config:{},tags:[]});
    }
  }
}
export function allowedInputs(p){
  return new Set([...p.net,...p.environment.flatMap(x=>x.perDevice)].map(x=>x.itemId).concat(p.request.plan.infiniteItemIds??[]));
}
export function validate(s,p=planOf(s)){
  fixed(s);
  assert(!s.pending.length,'还有待接线路 '+s.pending.map(l=>l.id).join(','));
  assert(!s.orphans.length,'孤立或断开的线路 '+s.orphans.join(','));
  const {b,ctx}=s;
  const t=bounds(values(b));
  assert(t.x===0&&t.y===0,'导出前请将空白左边和上边移除，保留锁定坐标');
  const allowed=allowedInputs(p);
  for(const k of ctx.boundaries.filter(x=>x.role==='supply')){
    assert(allowed.has(k.itemId),'生产需求未授权额外外供 '+k.itemId);
  }
  for(const e of values(b)){
    if(source(e))assert(itemLink(b,e.id)||b.slotLinks.some(l=>l.source.entityId===e.id&&b.entities[l.target.entityId]),'未设置供料 '+e.id);
    if(!source(e))assert(!Object.entries(e.config).some(([k,v])=>k.endsWith('.ignoreStock')&&v),'设备伪造无限库存 '+e.id);
  }
  for(const l of b.slotLinks)if(l.target.entityId==='warehouse'){
    const e=b.entities[l.source.entityId];
    assert(e&&(source(e)||output(e)),'未知仓库链接 '+l.id);
  }
  const startup=preload(b);
  for(const entry of startup){
    const rc=ctx.nodes.find(n=>n.entity.id===entry.entityId);
    assert(!p.request.plan.targets.some(t=>t.itemId===entry.itemType),'不能预置目标产物 '+entry.entityId);
    const existing=s.preexisting?.some(x=>x.entityId===entry.entityId&&x.itemType===entry.itemType&&x.count>=entry.count);
    assert(existing||/^(seedcol_|planter_|transmuter_|fluid_tank_)/.test(b.entities[entry.entityId].definitionId),
      '不得为普通加工设备预装物料绕过持续供料 '+entry.entityId);
    assert(rc?.inputs.some(f=>f.itemId===entry.itemType)||s.preexisting?.some(x=>x.entityId===entry.entityId&&x.itemType===entry.itemType),
      '设备启动物料不匹配 '+entry.entityId);
  }
  const stations=values(b).filter(e=>['unloader_1','loader_1'].includes(e.definitionId));
  const opts=p.spec.options??{};
  for(const e of values(b)){
    if(opts.solidSupply==='external')assert(e.definitionId!=='unloader_1','要求外接传送带，不能改为仓库取货 '+e.id);
    if(opts.fluidSupply==='external')assert(!e.definitionId.startsWith('udpipe_unloader_'),'要求外接管道，不能改为暗管 '+e.id);
    if(opts.solidOutput==='warehouse')assert(e.definitionId!=='storager_1','要求仓库存货口，不能改为储存箱 '+e.id);
    if(opts.solidOutput==='stash')assert(e.definitionId!=='loader_1','要求储存箱，不能改为存货口 '+e.id);
  }
  const placement=p.request.options.warehousePortPlacement;
  if(stations.length&&placement!=='any'){
    const horizontal=stations[0].rotation%180===0,axis=horizontal?'x':'y',other=horizontal?'y':'x';
    const span=stations.map(e=>e.position[axis]).sort((a,b)=>a-b);
    assert(stations.every(e=>e.rotation===stations[0].rotation&&e.position[other]===stations[0].position[other])&&
      span.every((v,i)=>v===span[0]+3*i),'存取口未连续排列');
    if(placement==='full-side')assert(span.length*3===ctx.size[horizontal?0:1],'存取口未铺满整边');
  }
  return inspect(b,p,ctx);
}
export function open(q){
  let b,spec=q.spec,ctx,format='empty',hints;
  if(q.source){
    const dir=statSync(q.source).isDirectory(),file=dir?join(q.source,'blueprint.json'):q.source;
    const data=read(file);
    if(data.format==='endfield-design/1'){
      assert(!q.spec,'已绑定的会话不可更换生产需求');return data;
    }
    if(dir&&existsSync(join(q.source,'replay.json'))){
      const replay=read(join(q.source,'replay.json'));
      assert(replay.revision===revision,'回放与引擎版本不符');
      assert(!q.spec,'成果目录沿用原规格');spec=replay.spec;ctx=replay.context;hints=replay.design;
    }
    const body=data.blueprint??data;
    if(body.entities){
      format='native';
      try { b=E.decodeRemoteNativeBlueprint(body); }
      catch { b=E.parseBlueprintTransferText(JSON.stringify(body),r); }
      assert(b,'原生蓝图格式错误');
      assert(b.entityOrder.length===Object.keys(body.entities).length,'导入时有无法识别的实体');
    }else{
      format='akeblueprint/1';
      const raw=body.blue_print_data??body;
      assert(Array.isArray(raw.nodes),'未知蓝图格式');
      const baseId=spec?prepare(spec).base.id:'draft_box';
      b=E.convertGameBlueprint(body,r,{baseId});
      const converted=E.exportGameBlueprint(b,r).blueprint;
      assert(converted&&converted.blue_print_data.nodes.length===raw.nodes.length,'AKE 含无法无损读取的节点或折线，请先核对源文件');
    }
    for(const e of values(b)){
      if(e.definitionId==='unloader_1'&&itemLink(b,e.id)&&!e.config[first+'lock'])e.config[first+'lock']=itemLink(b,e.id);
    }
    if(spec&&!spec.base&&b.baseId!=='draft_box')spec={...spec,base:b.baseId};
    if(spec&&b.baseId==='draft_box')b.baseId=prepare(spec).base.id;
  }else{
    const p=prepare(spec),now=new Date().toISOString();
    b={schemaVersion:7,blueprintId:randomUUID(),version:'',name:p.request.plan.name,description:'手工设计',
      baseId:p.base.id,initialGridPoint:{x:0,y:0},entityOrder:[],entities:{},slotLinks:[],regions:[],createdAt:now,updatedAt:now};
  }
  ctx??={run:emptyRun(),nodes:[],boundaries:[],connections:[],supplyAudit:{operatingLimits:[]}};
  ctx.locks??={};
  const s={format:'endfield-design/1',sourceFormat:format,preserveOutputRoles:!!q.source&&!!ctx.nodes.length,seq:0,revision:0,spec,b,ctx,pending:[],preexisting:preload(b),...hints};
  if(format==='native'&&!s.preserveOutputRoles&&values(b).length){
    const {x,y}=bounds(values(b));
    if(x||y){
      s.originalOffset={x,y};
      for(const e of values(b)){e.position.x-=x;e.position.y-=y;}
    }
  }
  refresh(s);sync(s);return s;
}
