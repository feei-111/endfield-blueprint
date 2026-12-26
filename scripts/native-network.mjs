// Phase 1. Keep world coordinates (including negative offsets) and stable entity/port IDs.
import * as E from './engine.mjs';
import {read} from './design-state.mjs';
import {bounds,ports,ranges,scan,inside,overlap,values,same} from './design-graph.mjs';
import {registry as r,definition,rect,revision,exactCounts,checkCounts,requireThat as assert} from './planning.mjs';
import {existsSync,statSync} from 'node:fs';
import {join} from 'node:path';

const box=({x,y,width,height})=>[x,y,width,height];
const behavior=(e,type)=>definition(e).placementBehaviors.find(o=>o.type===type);
const layer=e=>r.queries.isPipeFamily(e.definitionId)?'pipe':r.queries.isBeltFamily(e.definitionId)?'belt':'device';
const bus=e=>/^log_hongs_bus(_source)?$/.test(e.definitionId);
const contact=(a,b)=>a.x<=b.x+b.width&&b.x<=a.x+a.width&&a.y<=b.y+b.height&&b.y<=a.y+a.height&&
  (a.x<b.x+b.width&&b.x<a.x+a.width||a.y<b.y+b.height&&b.y<a.y+a.height);
const point=({x,y})=>[x,y];
const cellsAt=(p,b)=>overlap({...p,width:1,height:1},b);
const chosen=e=>Object.values(e.config.channelRecipes??{}).map(id=>r.queries.findRecipeDefinition(id)).filter(Boolean);
const defaults=e=>r.recipeDefinitions.filter(c=>c.machineId===e.definitionId&&c.tags.includes('wiki_default_craft'));
const admission=e=>Object.entries(e.config).find(([k])=>k.endsWith('.admissionRule'))?.[1];

export function loadSource(source){
  const dir=statSync(source).isDirectory();
  const data=read(dir?join(source,'blueprint.json'):source);
  const replay=dir&&existsSync(join(source,'replay.json'))?read(join(source,'replay.json')):null;
  const session=data.format==='endfield-design/1'?data:null;
  assert(!session?.pending?.length,'请先补齐原图待接线路');
  const b=session?.b??data.blueprint??data;
  assert(b.entities&&Array.isArray(b.entityOrder)&&b.entityOrder.length&&
    b.entityOrder.length===Object.keys(b.entities).length&&new Set(b.entityOrder).size===b.entityOrder.length,'需要完整原生蓝图、会话或成果目录');
  const ctx=session?.ctx??replay?.context;
  for(const [id,e] of Object.entries(ctx?.locks??{}))assert(same(b.entities[id],e),'源图锁定冲突 '+id);
  return {b,ctx,spec:session?.spec??replay?.spec,prior:session?.lines??replay?.design?.lines,last:session?.last};
}

// Store physical line identities and ordered projection crossings separately from routing.
export function formationsOf(machines){
  const areas=new Map();
  for(const e of machines){
    const d=definition(e);
    for(const a of ranges(e)){
      const rule=d.ranges.find(t=>t.id===a.id)?.placementRule;
      if(rule?.groupId!=='stacked-environment-transformation')continue;
      const key=box(a).join();
      if(!areas.has(key))areas.set(key,{box:box(a),emitters:[],lanes:[]});
      const recipe=e.config.channelRecipes?.[a.id];
      const rc=r.queries.findRecipeDefinition(recipe);
      const side=rc?.periodicRangeConversion?.side;
      assert(side===0||side===1,'投射通道未指定明晦配方 '+e.id+'/'+a.id);
      areas.get(key).emitters.push({id:e.id,channel:a.id,recipe,side});
    }
  }
  return [...areas.values()].map((a,i)=>{
    const ming=a.emitters.filter(t=>t.side===0).length,hui=a.emitters.length-ming;
    const effect=ming&&hui?'heng':ming?'ming':'hui';
    const layers=effect==='heng'?Math.min(ming,hui):ming+hui;
    return {...a,id:'formation-'+i,effect,layers,ming,hui};
  });
}

function groupBus(machines){
  const buses=machines.filter(bus),groups=[];
  for(const [i,e] of buses.entries()){
    for(const f of buses.slice(0,i))if(contact(rect(e),rect(f)))groups.push([e.id,f.id]);
  }
  for(const e of machines.filter(e=>behavior(e,'must-connect-to-hub-via-opposite-port-edge'))){
    const t=rect(e),dir=e.definitionId==='loader_1'?'input':'output';
    const p=ports(e,dir)[0];
    const other={x:t.x+t.width-1-(p.outside.x-t.x),y:t.y+t.height-1-(p.outside.y-t.y)};
    const strip=p.edge==='NORTH'||p.edge==='SOUTH'?{x:t.x,y:other.y,width:t.width,height:1}:
      {x:other.x,y:t.y,width:1,height:t.height};
    const dock=buses.find(f=>overlap(strip,rect(f)));
    if(dock)groups.push([e.id,dock.id]);
  }
  return groups;
}
function material(b,e,kind){
  const item=admission(e)?.itemId??b.slotLinks.find(l=>l.source.entityId===e.id&&l.target.entityId==='warehouse')?.target.slotId;
  if(item)return item;
  const outputs=chosen(e).flatMap(rc=>rc.outputs).filter(o=>E.itemLogisticsKind(r,o.itemId)===kind);
  return outputs.length===1?outputs[0].itemId:null;
}
function gasBindings(machines,edges){
  const gas=machines.flatMap(e=>ranges(e).filter(a=>a.kind==='gas').map(area=>({
    id:e.id,area,item:edges.find(l=>l.to===e.id&&l.kind==='pipe')?.itemId
  })));
  const bindings=[];
  for(const e of machines){
    const configured=chosen(e);
    const rc=(configured.length?configured:defaults(e)).find(c=>c.requiredEnvironmentAnyOf?.length);
    if(!rc)continue;
    const g=gas.find(g=>inside(rect(e),g.area)&&rc.requiredEnvironmentAnyOf.includes(g.item));
    assert(g,'原图缺少可识别的气体覆盖 '+e.id+' '+rc.requiredEnvironmentAnyOf.join('/'));
    bindings.push({source:g.id,target:e.id,item:g.item,recipe:rc.id});
  }
  return bindings;
}
function describe(e,locks){
  const d=definition(e),rs=ranges(e),t=rect(e),kind=layer(e);
  const device={id:e.id,type:e.definitionId,box:box(t),rotation:e.rotation,layer:kind,
    locked:locks.has(e.id),allowPipe:!!behavior(e,'allow-pipe-overlap'),allowBelt:!!behavior(e,'allow-belt-overlap'),
    requiresPower:d.requiresPower,powerKW:d.powerDemand,config:e.config,
    separation:behavior(e,'no-near-same-entity')?.range??0,
    ports:['input','output'].flatMap(dir=>ports(e,dir).map(p=>({id:p.key,direction:dir,kind:p.kind,edge:p.edge,
      cell:point(p.cell),outside:point(p.outside),priority:p.priority})))};
  for(const a of rs)if(a.kind==='power'||a.kind==='gas')device[a.kind]=box(a);
  return device;
}
export function network(source,options={}){
  const {b,ctx,spec,prior}=source,all=values(b);
  for(const [i,e] of all.entries()){
    assert(e?.id===b.entityOrder[i]&&definition(e)&&!e.definitionId.startsWith('cheat_'),'非法实体 '+b.entityOrder[i]);
    assert([0,90,180,270].includes(e.rotation)&&[e.position.x,e.position.y].every(x=>Number.isSafeInteger(x)&&Math.abs(x)<=10000),'非法位置或旋转 '+e.id);
  }
  const locks=new Set([...Object.keys(ctx?.locks??{}),...(options.lock??[])]);
  for(const id of locks)assert(Object.hasOwn(b.entities,id),'未知锁定实体 '+id);
  for(const connection of ctx?.connections??[]){
    const endpoints=all.filter(e=>cellsAt(connection.position,rect(e))&&
      ports(e,connection.direction).some(p=>p.kind===connection.kind&&p.edge===connection.edge));
    assert(endpoints.length===1,'外部物流端点无法定位 '+connection.itemId);
    locks.add(endpoints[0].id);
  }
  const {net,lines,orphans}=graphWithPins(b,locks);
  assert(!orphans.length,'原图含残线 '+orphans.slice(0,4).join());
  const {machines,original}=net;
  const a=r.baseDefinitions.find(d=>d.id===b.baseId)?.areas?.[0]?.bounds;
  const cap=a?[a.maxX-a.minX,a.maxY-a.minY]:[80,80];
  const external=ctx?.run?.scene?.externalEntities??[];
  const board=options.board??options.allWithin??options.maxSize??(external.length?ctx.size:spec?.maxSize)??cap;
  if(external.length)assert(same(board,ctx.size),'外接仓储或管网的回放应保持原场地尺寸');
  assert(Array.isArray(board)&&board.length===2&&board.every((v,i)=>Number.isInteger(v)&&v>0&&v<=cap[i]&&v<=256&&v<=(spec?.maxSize?.[i]??256)),'场地超出基地或绑定的尺寸限制');
  for(const limit of [options.allWithin,options.maxSize])if(limit)
    assert(limit.length===2&&board.every((x,i)=>x<=limit[i]),'不得放宽场地上限');
  if(options.base)assert(options.base===b.baseId,'原图与目标基地不符');
  checkCounts(exactCounts(spec?.exactCounts),all);
  checkCounts(exactCounts(options.exactCounts),all);
  const configured=all.flatMap(e=>Object.values(e.config.channelRecipes??{}));
  for(const [id,n] of Object.entries(options.required??{}))assert(configured.filter(z=>z===id).length===n,'工艺数量不符 '+id);
  if(options.equipment)assert(configured.includes(options.equipment.recipe),'缺少装备配方');
  const formations=formationsOf(machines);
  const edges=lines.map((l,i)=>{
    const path=net.routes[i],e=b.entities[l.from];
    const saved=prior?.find(t=>['kind','from','to','in','out'].every(k=>t[k]===l[k]));
    const id=saved?.id??'edge-'+i;
    const touched=[];
    for(const f of formations){
      const [x,y,width,height]=f.box;
      const through=path.path.filter(p=>cellsAt(p,{x,y,width,height}));
      if(l.kind==='belt'&&through.length){
        touched.push({id:f.id,steps:through.length,first:path.path.indexOf(through[0]),lane:through.map(point)});
        f.lanes.push(id);
      }
    }
    const itemId=material(b,e,l.kind);
    const flows=saved&&source.last?.lines?.[id];
    return {...l,id,itemId,measured:flows?{start:flows.start,end:flows.end}:null,capacityPerMinute:E.transportCapacity(l.kind),
      limitPerMinute:admission(e)?.perMinuteLimit??null,fromCell:point(path.source.outside),toCell:point(path.target.outside),
      corridor:path.path.map(point),crossings:touched.sort((a,b)=>a.first-b.first)};
  });
  // A splitter with one input propagates the identity, but not an assumed flow rate.
  const inbound=new Map();
  for(const l of edges){if(!inbound.has(l.to))inbound.set(l.to,[]);inbound.get(l.to).push(l);}
  for(let pass=0;pass<machines.length;pass++){
    let changed=false;
    for(const l of edges)if(!l.itemId&&layer(b.entities[l.from])!=='device'){
      const ins=inbound.get(l.from);
      if(ins?.[0]?.itemId&&ins.every(x=>x.itemId===ins[0].itemId)){l.itemId=ins[0].itemId;changed=true;}
    }
    if(!changed)break;
  }
  if(options.equipment?.limit!=null){
    const {recipe,limit}=options.equipment,rc=r.queries.findRecipeDefinition(recipe);
    assert(Number.isSafeInteger(limit)&&limit>=0&&rc,'装备准入限额无效');
    for(const e of machines.filter(e=>chosen(e).includes(rc))){
      const controls=edges.filter(l=>l.to===e.id).map(l=>admission(b.entities[l.from]));
      for(const o of rc.inputs)assert(controls.some(c=>c?.itemId===o.itemId&&c.limit===limit*o.amount),
        '装备准入口配置不符 '+o.itemId);
    }
  }
  const gas=gasBindings(machines,edges);
  const groups=[...groupBus(machines),...gas.map(g=>[g.source,g.target])];
  const tracks=[...original.values()].map(e=>({id:e.id,type:e.definitionId,box:box(rect(e)),rotation:e.rotation,
    layer:layer(e),bridge:/^(log|pipe)_connector$/.test(e.definitionId),locked:locks.has(e.id)}));
  // A built-in or scene-provided warehouse stays in world coordinates.
  const attached=new Set(groups.flat());
  for(const e of machines)if(behavior(e,'must-connect-to-hub-via-opposite-port-edge')&&!attached.has(e.id))locks.add(e.id);
  const devices=machines.map(e=>describe(e,locks));
  const nodeIds=new Set(devices.map(d=>d.id));
  for(const id of locks)assert(nodeIds.has(id),'未保留锁定线路 '+id);
  const kw=devices.reduce((sum,d)=>sum+d.powerKW,0);
  assert(kw<=Math.min(options.maxPower??Infinity,spec?.maxPower??Infinity),'功耗超限');
  const recipes=Object.fromEntries([...new Set(configured)].map(id=>[id,r.queries.findRecipeDefinition(id)]));
  return {version:1,revision,base:b.baseId,board,sourceBounds:bounds(all),devices,tracks,edges,gas,formations,groups,
    recipes,slotLinks:b.slotLinks,spec,requirements:options,kw,external};
}

// Keep user-pinned conveyor segments as explicit graph nodes. Do not write the
// marker to the actual document, only stop path extraction at these cells.
export function graphWithPins(b,locks){
  if(!locks.size)return scan(b);
  const entities={...b.entities};
  for(const id of locks){
    const e=entities[id];
    if(e&&layer(e)!=='device'&&!Object.keys(e.config).length)
      entities[id]={...e,config:{pinnedGeometry:true}};
  }
  const graph=scan({...b,entities});
  graph.net.machines=graph.net.machines.map(e=>b.entities[e.id]);
  return graph;
}
