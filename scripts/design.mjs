import {existsSync,writeFileSync,readFileSync,mkdirSync,renameSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import * as E from './engine.mjs';
import {registry as r,revision,definition,label,rect,itemId,requireThat as assert} from './planning.mjs';
import {values,machine,ports,bounds,editorLimit,shape,space,logistics,overlap,region,ranges,contacts,refresh,route,detach,fixed} from './design-graph.mjs';
import {sync,open,read,planOf,setSource,setRecipe,validate,source} from './design-state.mjs';
import {conditions,measure,brief,differences,comparable,noRegression} from './design-analysis.mjs';
import {optimize} from './design-optimize.mjs';
import {share} from './design-share.mjs';
import {verifyAll,decode} from './verify.mjs';
import {render} from './layout.mjs';
import {libraryFor} from './library.mjs';
import {page,query,changes,diagnose,recordChanges} from './feedback.mjs';
import {partOf,savePart} from './parts.mjs';
import {iterate} from './iterate.mjs';
import {merge,direct,placeNear} from './semantic.mjs';

const json=o=>JSON.stringify(o,null,2)+'\n';
const parse=input=>!input||input==='-'?JSON.parse(readFileSync(0,'utf8')):/^\s*[\[{]/.test(input)?JSON.parse(input):read(input);
const patchOps=new Set(['add','delete','move','rotate','place','normalize','lock','unlock','recipe','configure','supply','startup','connect','disconnect','reroute','bind','optimize','auto','repair','compress','merge','direct','place-near']);
const existing=(s,id)=>{const e=machine(s,id);assert(!Object.hasOwn(s.ctx.locks,id),'设备已锁定 '+id);return e;};
function idsOf(q){const ids=q.ids??[q.id];assert(Array.isArray(ids)&&ids.length&&ids.every(x=>typeof x==='string'),'需要 id 或 ids');return new Set(ids);}
function freshId(s,id){
  if(!id)do{id='device-'+(++s.seq);}while(Object.hasOwn(s.b.entities,id));
  assert(typeof id==='string'&&id.trim()&&!Object.hasOwn(s.b.entities,id)&&!(id in Object.prototype)&&id!=='warehouse','无效或重复的设备 ID '+id);
  return id;
}
function checkPosition(e,p,baseId){
  const t=rect(e);
  assert([0,90,180,270].includes(e.rotation)&&[t.x,t.y].every(Number.isSafeInteger)&&t.x>=0&&t.y>=0&&
    t.x+t.width<=(p?.size[0]??editorLimit(baseId))&&t.y+t.height<=(p?.size[1]??editorLimit(baseId)),'朝向或坐标超出场地 '+e.id);
}
function checkGeometry(s,p){
  const devices=values(s.b);
  for(const e of devices)checkPosition(e,p,s.b.baseId);
  const document=E.createPlannerPlacementScene(r,{blueprint:s.b,...s.ctx.run});
  const checks=E.resolvePlacementValidations({document,workspace:{registry:r,state:E.createWorkspaceState()},state:E.createEditorStateReadWrite()});
  return Object.entries(checks).filter(([,v])=>!v.canPlace).map(([id,v])=>({id,reasons:v.reasons.map(a=>a.message)}));
}
function summary(s){
  return {name:s.b.name,format:s.sourceFormat,originalOffset:s.originalOffset,base:s.b.baseId,spec:s.spec,size:s.ctx.size,
    area:space(s,{},true),entityCount:s.b.entityOrder.length,lines:s.lines.length,orphans:s.orphans,
    pending:s.pending,locks:Object.keys(s.ctx.locks),hasSimulation:!!s.last};
}
function selected(s,q){
  const box=q.region&&region(q.region,s.b.baseId),ids=q.id||q.ids?idsOf(q):null;
  if(ids)for(const id of ids)machine(s,id);
  return values(s.b).filter(e=>(!ids||ids.has(e.id))&&(!box||overlap(rect(e),box))&&
    (!q.type||[e.definitionId,label(definition(e))].includes(q.type))&&(ids||q.type||q.all||!logistics(e)));
}
function devices(s,q){
  const all=values(s.b),powered=E.collectPoweredEntityIds(all,r.entityDefinitions);
  const indexed=new Map(s.ctx.nodes.map(n=>[n.entity.id,n]));
  const detail=q.detail??!!(q.id||q.ids);
  const connected=detail&&contacts(s.b);
  return selected(s,q).map(e=>{
    const d=definition(e),id=e.id,m=s.last?.devices[id],node=indexed.get(id);
    const lineIds=s.lines.filter(l=>l.from===id||l.to===id||l.cells.includes(id)).map(l=>l.id);
    const info={...shape(e),locked:!!s.ctx.locks[id],role:node?.purpose,recipe:node?.recipeId,configured:e.config.channelRecipes,
      status:m?.status??null,powered:!d.requiresPower||powered.has(id),lines:lineIds,ranges:ranges(e)};
    if(!detail)return info;
    const endpoints=['input','output'].flatMap(dir=>ports(e,dir)).map(p=>({...p,connected:connected(e,p),
      lines:s.lines.filter(l=>p.direction==='output'?l.from===id&&l.out===p.key:l.to===id&&l.in===p.key).map(l=>l.id),
      flow:m?m.ports[p.direction+':'+p.key]??[]:null}));
    return {...info,ports:endpoints,config:e.config,logic:node,channels:d.recipeChannels.map(c=>c.id),measured:m,
      links:s.b.slotLinks.filter(l=>l.source.entityId===id||l.target.entityId===id)};
  });
}
function lines(s,q){
  const box=q.region&&region(q.region,s.b.baseId);
  return [...s.lines,...s.pending].filter(l=>(!q.id||q.id===l.id)&&(!q.device||[l.from,l.to].includes(q.device))&&(!q.kind||l.kind===q.kind)&&
    (!box||[l.from,l.to,...(l.cells??[])].some(id=>overlap(rect(machine(s,id)),box)))).map(l=>({...l,pending:!l.cells,
      length:l.cells?.length,coordinates:q.detail||q.id?l.cells?.map(id=>machine(s,id).position):undefined,
      flow:s.last?.lines[l.id]??null}));
}
function dependencies(s,q){
  machine(s,q.id);
  const walk=back=>{
    const queue=[q.id],seen=new Set(queue),out=[];
    for(const id of queue)for(const l of s.lines){
      if((back?l.to:l.from)!==id)continue;
      const next=back?l.from:l.to;
      out.push({via:l.id,from:l.from,to:l.to,flow:s.last?.lines[l.id]?.perMinute});
      if(!seen.has(next)&&!q.direct){queue.push(next);seen.add(next);}
    }
    return out;
  };
  return {upstream:walk(true),downstream:walk(false)};
}
function config(e,changes){
  assert(changes&&typeof changes==='object'&&!Array.isArray(changes),'缺少配置');
  for(const [k,v] of Object.entries(changes)){
    const match=k.match(/^portGroups\[(\d+)\]\.ports\[(\d+)\]\.(acceptRule|priorityGroup|admissionRule|roundRobinSeed)$/);
    assert(match&&definition(e).portGroups[+match[1]]?.ports[+match[2]],'配置键不合法，请使用 recipe、supply 或 startup '+k);
    if(v===null)delete e.config[k];
    else {
      if(match[3]==='priorityGroup'||match[3]==='roundRobinSeed')assert(Number.isSafeInteger(v)&&v>=0,'需要非负整数');
      if(match[3]==='acceptRule')assert(v.base?.kind&&Array.isArray(v.exclude),'无效的端口筛选');
      if(match[3]==='admissionRule')assert(v.itemId&&r.queries.findItemDefinition(v.itemId)&&
        (v.perMinuteLimit==null||Number.isSafeInteger(v.perMinuteLimit)&&v.perMinuteLimit>=0),'准入物料或限速错误');
      e.config[k]=v;
    }
  }
}
function place(s,poses){
  assert(Array.isArray(poses),'place 需要 poses 数组');
  poses=poses.filter(z=>{
    const e=existing(s,z.id);
    return z.x!=null&&z.x!==e.position.x||z.y!=null&&z.y!==e.position.y||z.rotation!=null&&z.rotation!==e.rotation;
  });
  if(!poses.length)return;
  const ids=new Set(poses.map(z=>z.id));
  assert(ids.size===poses.length&&ids.size,'重复或缺失摆位');
  for(const id of ids)existing(s,id);
  const affected=s.lines.filter(l=>ids.has(l.from)||ids.has(l.to));
  detach(s,new Set(affected.filter(l=>l.cells.length).map(l=>l.id)),true);
  for(const pos of poses){
    const e=machine(s,pos.id);
    e.position={x:pos.x??e.position.x,y:pos.y??e.position.y};e.rotation=pos.rotation??e.rotation;
    checkPosition(e,s.spec?planOf(s):null,s.b.baseId);
  }
  const direct=affected.filter(l=>!l.cells.length);
  const old=s.lines;refresh(s,old);
  for(const {cells,...l} of direct)if(!s.lines.some(t=>t.id===l.id))s.pending.push(l);
}
function mutate(s,q){
  const {id,op}=q,b=s.b;
  if(op==='merge')return merge(s,q);
  if(op==='direct')return direct(s,q);
  if(op==='place-near')return placeNear(s,q);
  if(op==='bind'){
    assert(!s.spec&&q.spec,'仅无规格图可绑定一次');s.spec={...q.spec,base:q.spec.base??(b.baseId==='draft_box'?undefined:b.baseId)};
    const p=planOf(s);if(b.baseId==='draft_box')b.baseId=p.base.id;
    assert(p.base.id===b.baseId,'基地不匹配');
  }else if(op==='lock'||op==='unlock'){
    for(const k of idsOf(q)){
      const e=machine(s,k);
      if(op==='lock')s.ctx.locks[k]=structuredClone(e);else delete s.ctx.locks[k];
    }
  }else if(op==='add'){
    const types=r.entityDefinitions.filter(d=>[d.id,label(d)].includes(q.type));
    assert(types.length===1&&!types[0].id.startsWith('cheat_'),'设备类型不唯一或不可用 '+q.type);
    const e={id:freshId(s,id),definitionId:types[0].id,position:{x:q.x,y:q.y},rotation:q.rotation??0,config:{},tags:[]};
    if(e.definitionId==='storager_1')e.config.channelRecipes={warehouse_submit:'r_warehouse_submit'};
    if(q.recipe)setRecipe(e,q.recipe,q.channel);
    if(q.item)setSource(b,e,q.item);
    if(q.config)config(e,q.config);
    checkPosition(e,s.spec?planOf(s):null,s.b.baseId);
    b.entities[e.id]=e;b.entityOrder.push(e.id);
  }else if(op==='delete'){
    const ids=idsOf(q);
    for(const k of ids)existing(s,k);
    const affected=s.lines.filter(l=>ids.has(l.from)||ids.has(l.to));
    detach(s,new Set(affected.filter(l=>l.cells.length).map(l=>l.id)),false);
    for(const k of ids)delete b.entities[k];
    b.entityOrder=b.entityOrder.filter(k=>!ids.has(k));
    b.slotLinks=b.slotLinks.filter(l=>!ids.has(l.source.entityId)&&!ids.has(l.target.entityId));
    s.pending=s.pending.filter(l=>!ids.has(l.from)&&!ids.has(l.to));
  }else if(op==='normalize'){
    const {x,y}=bounds(values(b));
    for(const e of values(b)){e.position.x-=x;e.position.y-=y;}
    for(const c of [...s.ctx.connections,...s.ctx.run.scene.externalEntities]){c.position.x-=x;c.position.y-=y;}
  }else if(['move','rotate','place'].includes(op)){
    if(op==='rotate')assert(q.rotation!==undefined,'需要绝对朝向 rotation');
    if(op==='move')assert(q.x!==undefined||q.y!==undefined,'需要 x 或 y');
    place(s,op==='place'?q.poses:[q]);
  }else if(op==='configure')config(existing(s,id),q.config);
  else if(op==='recipe')setRecipe(existing(s,id),q.recipe,q.channel);
  else if(op==='supply')setSource(b,existing(s,id),q.item);
  else if(op==='startup'){
    const e=existing(s,id),i=q.group??0,j=q.slot??0,slot=definition(e).storageSlotGroups[i]?.slots[j];
    assert(slot&&Number.isSafeInteger(q.count)&&q.count>=0&&q.count<=slot.capacity&&!source(e),'无效启动槽或数量');
    const prefix='storageSlotGroups['+i+'].slots['+j+'].';
    if(q.count){e.config[prefix+'initialItemType']=itemId(q.item);e.config[prefix+'initialCount']=q.count;}
    else {delete e.config[prefix+'initialItemType'];delete e.config[prefix+'initialCount'];}
  }else if(op==='disconnect'){
    const ids=idsOf(q);
    for(const k of ids)assert([...s.lines,...s.pending].some(l=>l.id===k),'找不到线路 '+k);
    detach(s,ids,!!q.pending);
    if(!q.pending)s.pending=s.pending.filter(l=>!ids.has(l.id));
  }else if(op==='connect'||op==='reroute'){
    const forced=new Set(),desired=[...s.lines];
    if(op==='connect'){
      let next=id;
      if(next==null)do{next='wire-'+(++s.seq);}while([...s.lines,...s.pending].some(l=>l.id===next));
      const line={id:next,kind:q.kind??'belt',from:q.from,to:q.to,out:q.out,in:q.in,strict:!!(q.out||q.in)};
      assert(['belt','pipe'].includes(line.kind)&&typeof line.id==='string'&&line.id&&!(line.id in Object.prototype)&&
        ![...s.lines,...s.pending].some(l=>l.id===line.id),'重复线路 ID 或未知物流种类');
      desired.push(line);forced.add(line.id);
    }else{
      const ids=q.id||q.ids?idsOf(q):new Set((s.pending.length?s.pending:s.lines).map(l=>l.id));
      for(const k of ids){
        const l=[...s.pending,...s.lines].find(l=>l.id===k);assert(l,'找不到线路 '+k);
        if(q.out!=null||q.in!=null){
          const replacement={...l,out:q.out??l.out,in:q.in??l.in,strict:true};
          if(l.cells)desired[desired.indexOf(l)]=replacement;else desired.push(replacement);
        }else if(!l.cells)desired.push(l);
        forced.add(k);
      }
      s.pending=s.pending.filter(l=>!forced.has(l.id));
    }
    const size=q.size??s.ctx.size,p=s.spec?planOf(s):null;
    assert(size.length===2&&size.every((v,i)=>Number.isInteger(v)&&v>0&&v<=(p?.size[i]??editorLimit(s.b.baseId))),'布线区域超限');
    route(s,desired,forced,size,q.variant??0);
  }else throw Error('未知操作 '+op);
}
function delta(before,s){
  const old=before.b.entities,now=s.b.entities;
  const added=s.b.entityOrder.filter(id=>!old[id]),removed=before.b.entityOrder.filter(id=>!now[id]);
  const changed=s.b.entityOrder.filter(id=>old[id]&&!equal(old[id],now[id]));
  const touched=new Set([...added,...removed,...changed]);
  const a=[...before.lines,...before.pending],b=[...s.lines,...s.pending];
  const wires=new Set(),direct=new Set(touched);
  for(const [rows,other] of [[a,b],[b,a]])for(const l of rows)if(!other.some(t=>equal(l,t))||direct.has(l.from)||direct.has(l.to)){
    wires.add(l.id);touched.add(l.from);touched.add(l.to);
  }
  const lockChanges=[...new Set([...Object.keys(s.ctx.locks),...Object.keys(before.ctx.locks)])].filter(id=>!!s.ctx.locks[id]!==!!before.ctx.locks[id]);
  lockChanges.forEach(id=>touched.add(id));
  return {added,removed,changed,lockChanges,affected:[...touched],lines:[...wires],pending:s.pending.map(t=>t.id),size:s.ctx.size};
}
export async function change(s,q){
  const before=structuredClone(s);
  let result;
  if(['auto','repair','compress'].includes(q.op))result=await iterate(s,q);
  else if(q.op==='optimize')result=await optimize(s,q);
  else{
    result=mutate(s,q);
    refresh(s);sync(s);
    if(!['lock','unlock'].includes(q.op)){
      delete s.last;
      const problems=checkGeometry(s,s.spec?planOf(s):null);
      const hard=problems.filter(v=>v.reasons.some(x=>/重叠|碰撞|重合|越界|占用/.test(x)));
      assert(!hard.length,JSON.stringify(hard.slice(0,5)));
      if(problems.length)result={...result,warnings:problems};
    }
  }
  fixed(s);
  const changes=delta(before,s);
  if(changes.changed.length||changes.added.length||changes.removed.length){
    changes.updated=changes.changed.map(id=>({before:shape(before.b.entities[id]),after:shape(s.b.entities[id]),
      config:Object.fromEntries([...new Set([...Object.keys(before.b.entities[id].config),...Object.keys(s.b.entities[id].config)])]
        .filter(k=>!equal(before.b.entities[id].config[k],s.b.entities[id].config[k]))
        .map(k=>[k,{before:before.b.entities[id].config[k]??null,after:s.b.entities[id].config[k]??null}]))}));
    s.b.updatedAt=new Date().toISOString();
    s.b.description=s.b.description.replace(/蓝图码[：:\s]*EF[A-Za-z0-9]+/g,'已编辑，原码不适用');
  }
  return {...changes,result};
}

function release(s,q){
  const trial=structuredClone(s),before=space(s,{grid:true});
  return change(trial,q.pose).then(changes=>{
    const after=space(trial,{grid:true});
    return {changes,before:space(s,{},true),after:space(trial,{},true),
      freed:Object.keys(before.grid).filter(k=>!after.grid[k]),taken:Object.keys(after.grid).filter(k=>!before.grid[k])};
  });
}
export async function compare(states,q={}){
  assert(states.length>=2,'至少两个方案');
  const settings=conditions(states,q),reports=[];
  for(const s of states)reports.push(await measure(s,settings));
  return {settings,plans:reports.map((m,i)=>({name:states[i].b.name,conditions:comparable(states[0],states[i]),
    metrics:q.detail?m:brief(m),delta:differences(reports[0],m)}))};
}
async function deliver(s,dir){
  const p=planOf(s);
  sync(s,p);validate(s,p);
  assert(dir&&typeof dir==='string','需要输出目录 dir');
  const files=['blueprint.json','report.json','replay.json','game.akeblueprint.json','layout.html','share.json'];
  for(const f of files)assert(!existsSync(join(dir,f)),'输出文件已存在 '+f);
  const doc=structuredClone(s.b);
  doc.description=doc.description.replace(/范围：\d+\s*×\s*\d+/,'范围：'+s.ctx.size.join(' × '));
  const saved=E.serializeBlueprintDocumentForTransfer(doc),b=decode(saved);
  assert(equal(b.entities,s.b.entities),'原生文件回读后设备或设置有变化');
  const m=await measure(s);
  assert(m.pass,'未通过仿真 '+JSON.stringify(brief(m).issues.slice(0,3)));
  if(s.baseline){
    const reject=noRegression(s.baseline,m);assert(!reject,reject);
  }
  const {stats,game}=await verifyAll(b,p,s.ctx);
  const report={revision,spec:s.spec,search:{method:'editor'},...stats,analysis:m,exchange:game.summary,issues:game.issues};
  const design={seq:s.seq,lines:s.lines,baseline:s.baseline,iteration:s.iteration,preserveOutputRoles:s.preserveOutputRoles};
  const library=!Object.keys(s.ctx.locks).length&&libraryFor(p,dir);
  const replay={revision,spec:s.spec,context:s.ctx,design,moduleKey:library?.key};
  const audit=share(b);
  const page=render(b,report,s.ctx);
  mkdirSync(dir,{recursive:true});
  const data=[saved,json(report),json(replay),game.blueprint&&json(game.blueprint),page,json(audit)];
  files.forEach((f,i)=>{if(data[i])writeFileSync(join(dir,f),data[i]);});
  if(library&&(game.summary.simulated||game.summary.supplement?.passed)){
    try{library.record(0,s.ctx.size,b.entityOrder.length);}
    catch(e){if(process.env.END_FIELD_DEBUG)console.error(e.message);}
  }
  return {dir:resolve(dir),files:files.filter((_,i)=>data[i]),targets:m.targets,space:m.space,inputs:m.inputs,
    exchange:game.summary,share:audit.status,clientVerified:false};
}
function keepBaseline(s,m){
  if(!s.baseline&&m.pass&&equal(m.settings,conditions([s])))s.baseline={pass:true,targets:m.targets,inputs:m.inputs};
}
export async function execute(s,q){
  if(patchOps.has(q.op))return change(s,q);
  const paged=q.section||q.fields||q.limit!=null||q.offset!=null||q.code||q.related||q.status||q.pending!=null;
  if(['devices','lines','catalog','issues','space'].includes(q.op)&&paged){
    if(q.op==='issues'||q.code||q.status||q.fields?.some(f=>/^(measured|flow)(\.|$)/.test(f))&&s.spec){
      if(!s.last)s.last=await measure(s);
      keepBaseline(s,s.last);
    }
    const detail=q.detail??q.fields?.some(f=>/^(ports|measured|links|config|logic|channels|coordinates)(\.|$)/.test(f));
    if(q.op==='devices'||q.op==='lines')return query(s,q,q.op==='devices'?devices(s,{...q,detail}):lines(s,{...q,detail}));
    if(q.op==='space'){
      const v=space(s,q),key=q.section??'rectangles';
      assert(Array.isArray(v[key]),'未知空间指标 '+key);return page(v[key],q);
    }
    if(q.op==='catalog')return page(await execute(s,{op:'catalog',term:q.term}),q);
  }
  switch(q.op){
    case 'changes':{
      const history=changes(s,q);
      if(!paged)return history;
      const rows=history.records.flatMap(t=>Object.entries(q.section==='lines'?t.lineChanges??{}:t.changed).map(([id,v])=>({revision:t.revision,id,...v})));
      return page(rows.filter(t=>!q.id||q.id===t.id),q);
    }
    case 'learn':{
      const m=await measure(s);
      assert(m.pass&&(!s.baseline||!noRegression(s.baseline,m)),'只能收录通过完整验收的方案');
      const part=partOf(s.b,q,{scope:q.region||q.ids?'parent':'whole',observe:m.observed,targets:m.targets.map(t=>[t.name,t.actual])});
      for(const n of s.ctx.nodes)if(n.recipeId&&part.cells.some(([id])=>id===n.entity.id)&&!part.recipes.includes(n.recipeId))part.recipes.push(n.recipeId);
      return savePart(part,q.library);
    }
    case 'issues':{
      if(!s.last)s.last=await measure(s);
      return page(diagnose(s,s.last,q).issues,q);
    }
    case 'read':return q.full?s:summary(s);
    case 'devices':return devices(s,q);
    case 'catalog':return r.entityDefinitions.filter(d=>!d.id.startsWith('cheat_')&&(!q.term||d.id.includes(q.term)||label(d).includes(q.term)))
      .map(d=>({type:d.id,name:label(d),size:d.footprint,channels:d.recipeChannels.map(c=>c.id),power:d.powerDemand}));
    case 'lines':return lines(s,q);
    case 'dependencies':return dependencies(s,q);
    case 'space':return space(s,q);
    case 'preview':assert(['move','rotate','place'].includes(q.pose?.op),'preview 需要 pose');return release(s,q);
    case 'validate':return validate(s);
    case 'simulate':{
      const m=await measure(s,conditions([s],q));s.last=m;keepBaseline(s,m);
      return q.detail?m:brief(m);
    }
    case 'diagnose':{
      if(!s.last)s.last=await measure(s);
      keepBaseline(s,s.last);
      const d=diagnose(s,s.last,q);
      if(paged)return {pass:d.pass,counts:d.counts,...page(d.issues,q)};
      return d;
    }
    case 'compare':return compare([s,...q.sources.map(x=>open(typeof x==='string'?{source:x}:x))],q);
    case 'share':return share(s.b,q);
    case 'export':return deliver(s,q.dir);
    default:throw Error('未知操作 '+q.op);
  }
}
export function save(path,s,exclusive=false){
  mkdirSync(dirname(path),{recursive:true});
  if(exclusive)writeFileSync(path,json(s),{flag:'wx'});
  else{
    const temp=path+'.'+process.pid+'.tmp';writeFileSync(temp,json(s));renameSync(temp,path);
  }
}
export async function edit(path,input){
  assert(path,'需要会话文件路径');
  const request=parse(input),ops=Array.isArray(request)?request:request.ops??[request];
  assert(Array.isArray(ops)&&ops.length,'操作不能为空');
  let s,before,changed=false,create=false;
  const results=[];
  for(const [index,q] of ops.entries()){
    try{
      assert(q?.op,'缺少 op');
      if(index===0&&['open','new'].includes(q.op)){
        assert(!existsSync(path),'会话已存在');
        assert(q.op!=='open'||q.source,'需要 source');
        s=open(q);create=changed=true;before=structuredClone(s);
        results.push({op:q.op,value:summary(s)});continue;
      }
      if(!s){
        s=read(path);before=structuredClone(s);assert(s.format==='endfield-design/1','请用 open 创建会话');
        if(request.revision!==undefined)assert(request.revision===s.revision,'会话版本冲突');
      }
      assert(!['export','save','learn'].includes(q.op)||index===ops.length-1,'导出或另存请放在批次最后');
      if(q.op==='save'){
        assert(resolve(path)!==resolve(q.path),'会话自动保存，另存需要新路径');
        save(q.path,s,true);results.push({op:q.op,value:{path:q.path}});continue;
      }
      if(s.sourceFormat!=='empty'&&s.spec&&!s.baseline&&patchOps.has(q.op)&&!['bind','lock','unlock'].includes(q.op)){
        const m=s.last&&equal(s.last.settings,conditions([s]))?s.last:await measure(s);s.last=m;
        s.baseline={pass:m.pass,targets:m.targets,inputs:m.inputs,budget:m.budget};
      }
      const value=await execute(s,q);
      changed||=patchOps.has(q.op)||['simulate','diagnose'].includes(q.op)||(!before.last&&!!s.last);
      const entry={op:q.op,value};
      if(q.full||q.detail||q.grid||q.fields)Object.defineProperty(entry,'explicit',{value:true});
      results.push(entry);
    }catch(e){throw Object.assign(e,{index,op:q?.op,id:q?.id});}
  }
  if(changed){s.revision++;recordChanges(s,before,results);save(path,s,create);}
  return {ok:true,revision:s.revision,results};
}
export async function refineDesign(dir,out,rounds){
  const s=open({source:dir});
  const result=await optimize(s,{rounds:rounds?Number(rounds):4});
  return {...await deliver(s,out),search:result};
}

// One CLI invocation from an existing document to a verified result.
// A failed trial never overwrites the original session or exports a draft.
export async function automate(source,dir,options){
  const optionsValue=options?parse(options):{};
  const q=optionsValue.targets?{spec:optionsValue}:optionsValue;
  const s=open({source,spec:q.spec});
  planOf(s);
  assert(dir&&!existsSync(join(dir,'iterations.json')),'请指定新输出目录');
  if(q.lock?.length)await change(s,{op:'lock',ids:q.lock});
  const baseline=await measure(s);
  s.last=baseline;
  s.baseline??={pass:baseline.pass,targets:baseline.targets,inputs:baseline.inputs,budget:baseline.budget};
  const initialIssues=diagnose(s,baseline).issues;
  const {result}=await change(s,{...q,op:'auto'});
  const report=resolve(dir,'iterations.json');
  const reject=noRegression(s.baseline,s.last);
  const pass=result.passed&&!reject&&(!q.pairs&&!q.near||result.improved)&&(!q.size||s.ctx.size.every((v,i)=>v<=q.size[i]));
  const output=pass?await deliver(s,dir):{};
  mkdirSync(dir,{recursive:true});
  writeFileSync(report,json({spec:s.spec,...result,initialIssues,passed:pass,reject}));
  return {...output,...result,pass,size:s.ctx.size,powerKW:s.last.powerKW,observed:s.last.observed,
    accepted:result.attempts.filter(x=>x.accepted).map(x=>x.method),report,reason:pass?undefined:result.attempts.at(-1)?.reason??reject??'未达到指定约束'};
}
