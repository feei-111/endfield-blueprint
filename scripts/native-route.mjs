import {budget} from './cost.mjs';
import {rebind} from './flex-ports.mjs';
import {read} from './design-state.mjs';
import {invoke,checkGeometry,verifyPlacement} from './native.mjs';
import {loadSource,network,graphWithPins} from './native-network.mjs';
import {values,ports,same,inside} from './design-graph.mjs';
import {Router} from './routing.mjs';
import {registry as r,rect,requireThat as assert} from './planning.mjs';
import * as E from './engine.mjs';
import {decode} from './verify.mjs';
import {resolve,join,relative} from 'node:path';
import {mkdirSync,writeFileSync,existsSync} from 'node:fs';

const sides=['NORTH','EAST','SOUTH','WEST'],dx=[0,1,0,-1],dy=[-1,0,1,0];
const json=(dir,file,o)=>writeFileSync(join(dir,file),JSON.stringify(o)+'\n');
const key=l=>JSON.stringify([l.kind,l.from,l.out,l.to,l.in]);
const direction=(a,b)=>{
  const i=dx.findIndex((x,i)=>a[0]+x===b[0]&&a[1]+dy[i]===b[1]);
  assert(i!==-1,'线路格不连续');return i;
};
function port(e,dir,id){
  const p=ports(e,dir).find(p=>p.key===id);
  assert(p,'无效端口 '+e.id+' '+id);
  return sides.indexOf(p.edge)^(dir==='input'?2:0);
}

export function routingInput(n,g,opts={}){
  const {draft:b,formations}=g;
  const originals=new Map(n.edges.map(l=>[l.id,l])),old=new Map(n.devices.map(d=>[d.id,d]));
  const devices=values(b).map(e=>{
    const t=rect(e),d=old.get(e.id);
    assert(d&&d.type===e.definitionId,'意外设备 '+e.id);
    return {id:e.id,box:[t.x,t.y,t.width,t.height],beltFree:d.layer!=='belt'&&d.allowBelt,pipeFree:d.layer!=='pipe'&&d.allowPipe};
  });
  const edges=g.pending.map(l=>{
    const o=originals.get(l.id),a=b.entities[l.from],z=b.entities[l.to];
    const d=port(a,'output',l.out),end=port(z,'input',l.in);
    const crossings=l.crossings.map((t,i)=>{
      const f=formations.find(v=>v.id===t.id);
      const q=f.rotation/90,c=o.crossings[i],p=c.first,k=c.first+c.steps;
      const incoming=p?direction(o.corridor[p-1],o.corridor[p]):d-q;
      const outgoing=k===o.corridor.length?end-q:direction(o.corridor[k-1],o.corridor[k]);
      return {...t,incoming:(incoming+q)%4,outgoing:(outgoing+q)%4};
    });
    const row={id:l.id,kind:l.kind,fromCell:l.fromCell,toCell:l.toCell,d,z:end,crossings};
    if(opts.reuse!==false){
      const oldDevice=old.get(l.from),q=(a.rotation-oldDevice.rotation+360)%360;
      const [ox,oy]=o.fromCell;
      const points=o.corridor.map(([x,y])=>{
        x-=ox;y-=oy;
        for(let j=0;j<q;j+=90)[x,y]=[-y,x];
        return [l.fromCell[0]+x,l.fromCell[1]+y];
      });
      if(same(points.at(-1),l.toCell)&&q===(z.rotation-old.get(l.to).rotation+360)%360){
        row.original=points.map((p,i)=>[...p,i?direction(points[i-1],p):d,i===points.length-1?end:direction(p,points[i+1])]);
      }
    }
    return row;
  });
  const blocked=[new Set(),new Set()],zones=new Set(),[w,h]=n.board;
  function paint([x,y,w,h],set){
    for(let i=x;i<x+w;i++)for(let j=y;j<y+h;j++)set.add(i+','+j);
  }
  for(const d of devices){
    if(!d.beltFree)paint(d.box,blocked[0]);
    if(!d.pipeFree)paint(d.box,blocked[1]);
  }
  for(const f of formations)paint(f.box,zones);
  for(const l of edges)if(l.original){
    const pipes=l.kind==='pipe',through=[];
    for(const [x,y] of l.original){
      if(x<0||y<0||x>=w||y>=h||blocked[+pipes].has(x+','+y)){delete l.original;break;}
      if(!pipes&&zones.has(x+','+y))through.push([x,y]);
    }
    if(!same(through,l.crossings.flatMap(t=>t.lane)))delete l.original;
  }
  return {version:1,board:n.board,devices,edges,formations,routing:opts};
}

export function materialize(n,g,paths){
  const b=structuredClone(g.draft);
  const router=new Router(n.board,[]),map=new Map(n.tracks.map(e=>[e.layer+'/'+e.box.slice(0,2),e]));
  const [w,h]=g.board;
  const rows=routingInput(n,g,{reuse:false}).edges;
  const expected=new Map(rows.map(e=>[e.id,e]));
  for(const [id,path] of Object.entries(paths)){
    const l=expected.get(id);
    assert(l&&path.length,'未知或空线路 '+id);
    let [x,y]=l.fromCell,d=l.d;
    for(const p of path){
      const [i,j,u,v]=p;
      assert(i===x&&j===y&&x>=0&&y>=0&&x<w&&y<h&&u===d&&Number.isInteger(v)&&v>=0&&v<=3&&v!==(d^2),'线路方向或坐标错误 '+id);
      const k=router.at(i,j),old=router[l.kind][k];
      if(old)assert(!old.bridge&&old.d===old.z&&d===v&&((d^old.d)&1),'线路非法重叠 '+id);
      router[l.kind][k]=old?{bridge:true}:{d,z:v};
      d=v;
      if(p!==path.at(-1)){x+=dx[v];y+=dy[v];}
    }
    assert(x===l.toCell[0]&&y===l.toCell[1]&&d===l.z,'线路终点不符 '+id);
  }
  const extra=new Set(n.tracks.map(e=>e.id));
  for(const e of router.logistics()){
    const layer=r.queries.isPipeFamily(e.definitionId)?'pipe':'belt';
    const loc=layer+'/'+[e.position.x,e.position.y],old=map.get(loc);
    let id=old&&old.type===e.definitionId&&old.rotation===e.rotation?old.id:'routed-'+e.id;
    if(id!==old?.id)while(extra.has(id)||Object.hasOwn(b.entities,id))id+='_';
    assert(!Object.hasOwn(b.entities,id),'实体 ID 冲突 '+id);
    b.entities[id]={...e,id};b.entityOrder.push(id);
  }
  return b;
}

// Reconstruct the exact line multiset from the imported document, not the pathfinder's counters.
export function inspectRoutes(n,g,b,paths){
  assert(b.baseId===g.draft.baseId&&same(b.slotLinks,g.draft.slotLinks),'基地或仓库链接变化');
  const document=E.createPlannerPlacementScene(r,{blueprint:b,scene:{externalEntities:n.external,externalSlotLinks:[],initialSlots:[],scheduledSlots:[],powerMode:'infinite'}});
  const checks=E.resolvePlacementValidations({document,workspace:{registry:r,state:E.createWorkspaceState()},state:E.createEditorStateReadWrite()});
  const bad=Object.entries(checks).filter(([,v])=>!v.canPlace);
  assert(!bad.length,'放置失败 '+bad.slice(0,3).map(([k,v])=>k+' '+v.reasons.map(t=>t.message)).join('/'));
  for(const e of values(g.draft))assert(same(b.entities[e.id],e),'设备或配置改变 '+e.id);
  const [width,height]=n.board;
  for(const e of values(b))assert(inside(rect(e),{x:0,y:0,width,height}),'线路越界 '+e.id);
  const {net,lines,orphans}=graphWithPins(b,new Set(g.locks));
  assert(!orphans.length,'存在孤线 '+orphans.slice(0,4));
  assert(net.machines.length===n.devices.length,'出现额外设备或外供');
  const expected=n.edges.filter(l=>!l.cells.length||Object.hasOwn(paths,l.id));
  assert(same(lines.map(key).sort(),expected.map(key).sort()),'发生串线、断线或端口变化');
  const active=new Map(lines.map((l,i)=>[key(l),net.routes[i].path]));
  const zones=new Set();
  for(const {box:[x,y,w,h]} of g.formations)
    for(let j=y;j<y+h;j++)for(let i=x;i<x+w;i++)zones.add(i+','+j);
  const detail=[];
  for(const l of g.pending)if(paths[l.id]){
    const path=active.get(key(l)).map(p=>[p.x,p.y,p.d,p.z]);
    assert(same(paths[l.id],path),'回读路径不一致 '+l.id);
    if(l.kind==='belt'){
      const through=path.filter(([x,y])=>zones.has(x+','+y)).map(([x,y])=>[x,y]);
      assert(same(through,l.crossings.flatMap(c=>c.lane)),'穿阵顺序或经过格数变化 '+l.id);
    }
    detail.push({id:l.id,kind:l.kind,length:path.length});
  }
  const limits=E.collectBaseFacilityUsage({registry:r,document:{...E.createWorldDocument({baseId:b.baseId}),
    entities:b.entities,entityOrder:b.entityOrder,slotLinks:b.slotLinks},relatedDocuments:[]});
  for(const m of limits.maps)for(const k of ['deviceCount','pressure'])assert(m[k+'Limit']==null||m[k]<=m[k+'Limit'],'基地超限 '+k);
  for(const spec of [n.spec,n.requirements])if(spec)budget(b,spec,true,limits);
  return {verifiedEdges:lines.length,orphanCount:orphans.length,entities:b.entityOrder.length,limits:limits.maps,detail};
}

export function loadGeometry(folder){
  const root=resolve(folder),report=checkGeometry(root);
  const src=loadSource(resolve(root,report.source)),n=network(src,report.options);
  return {src,n,g:read(join(root,'geometry.json')),report};
}

function summarize(capacity){
  const {cuts,...numbers}=capacity;
  return {...numbers,worst:cuts[0]};
}
export async function routeCommand(command,root,out,opt){
  assert(root,'请提供几何或布线目录');
  if(command==='route-check')return recheckRoutes(root);
  const source=loadGeometry(root),{n,g}=source;
  if(command==='width'){
    const {capacity}=await invoke(routingInput(n,g,{inspectWidth:true}));
    json(root,'capacity.json',capacity);
    return {pass:capacity.feasible,...summarize(capacity),file:join(root,'capacity.json')};
  }
  assert(out,'需要输出目录');
  const options=!opt?{}:typeof opt==='string'?(opt.trim().startsWith('{')?JSON.parse(opt):read(opt)):opt;
  return routeTo(root,out,source,options);
}

export const sourcePoses=n=>Object.fromEntries(n.devices.map(d=>[d.id,{x:d.box[0],y:d.box[1],rotation:d.rotation}]));
const draftPoses=b=>Object.fromEntries(values(b).map(e=>[e.id,{...e.position,rotation:e.rotation}]));
function optionsOf(o){
  const keys=['seed','rounds','ms','reuse','partial','poses','fallback','hints'];
  assert(o&&typeof o==='object'&&Object.keys(o).every(k=>keys.includes(k)),'未知布线选项');
  for(const k of ['seed','rounds','ms'])if(k in o)assert(Number.isInteger(o[k])&&o[k]>=(k==='seed'?0:1)&&o[k]<=2147483647,'无效参数 '+k);
  for(const k of ['reuse','partial','fallback'])if(k in o)assert(typeof o[k]==='boolean','无效参数 '+k);
  const {poses,fallback=true,...params}=o;
  if(o.hints)assert(typeof o.hints==='string'&&o.reuse!==false,'hints 需要可复用的已验证路径文件');
  if(poses)assert(typeof poses==='string','poses 应为摆位文件路径');
  return {poses,fallback,params};
}
export async function solveRoutes(n,g,options={},previous){
  const input=routingInput(n,g,options);
  if(options.hints||previous){
    const hints=previous??read(options.hints);
    const verified=materialize(n,g,hints);
    inspectRoutes(n,g,decode(E.serializeBlueprintDocumentForTransfer(verified)),hints);
    for(const edge of input.edges)edge.original=hints[edge.id];
  }
  const {routing,capacity,ms}=await invoke(input);
  if(!routing)return {pass:false,capacity,ms,reason:'截面宽度不足，已在寻路前淘汰该布局'};
  const {paths,pending,...stats}=routing;
  const doc=materialize(n,g,paths);
  const saved=E.serializeBlueprintDocumentForTransfer(doc);
  const check=inspectRoutes(n,g,decode(saved),paths);
  const reused=input.edges.filter(e=>e.original&&same(e.original,paths[e.id])).length;
  const pass=pending.length===0&&check.verifiedEdges===n.edges.length;
  return {pass,paths,saved,pending,stats:{...stats,reused},check,capacity,ms,
    reason:pass?undefined:'仍有 '+pending.length+' 条线路未接通'};
}
export async function routeTo(root,out,source,options={},checkpoint){
  const {src,n,g}=source,dir=resolve(out);
  const {poses,fallback,params}=optionsOf(options);
  assert(!['route-report.json','blueprint.json','partial.json'].some(f=>existsSync(join(dir,f))),'请选择新的布线输出目录');
  const choices=checkpoint?[['joint',checkpoint.poses]]:poses?[['adjusted',read(poses)]]:[[source.report?.solver.referencePlacement?'source':'geometry',draftPoses(g.draft)]];
  if(fallback&&!poses){
    const initial=sourcePoses(n);
    if(!same(choices[0][1],initial))choices.push(['source',initial]);
  }
  const attempts=[];
  let best;
  const started=Date.now();
  for(const [mode,p] of choices){
    try{
      const verified=verifyPlacement(src,n,p);
      const candidate=await solveRoutes(n,verified.geometry,params,checkpoint?.paths);
      const {pass,ms,stats,check,capacity,reason}=candidate;
      attempts.push({mode,pass,ms,stats,reason,verified:check?.verifiedEdges,width:summarize(capacity)});
      if(!best||(check?.verifiedEdges??0)>(best.check?.verifiedEdges??0))best={...candidate,poses:p,mode};
      if(pass)break;
    }catch(e){attempts.push({mode,pass:false,reason:e.message});}
  }
  mkdirSync(dir,{recursive:true});
  const pass=best?.pass??false;
  const report={stage:3,pass,productionVerified:false,geometry:relative(dir,resolve(root)),board:n.board,edges:n.edges.length,
    direct:n.edges.length-g.pending.length,mode:best?.mode,attempts,verified:best?.check?.verifiedEdges??0,
    missing:best?.pending??g.pending.map(l=>l.id),stats:best?.stats,elapsedMs:Date.now()-started,
    reason:pass?undefined:best?.reason??attempts[0]?.reason};
  if(best){
    json(dir,'capacity.json',best.capacity);
    json(dir,'poses.json',best.poses);
    if(checkpoint?.ports)report.portChanges=checkpoint.ports;
    const {geometry:layout}=verifyPlacement(src,n,best.poses);
    const remaining=new Set(report.missing);
    json(dir,'pending.json',layout.pending.filter(l=>remaining.has(l.id)));
    if(best.check){
      json(dir,'paths.json',best.paths);
      json(dir,'lines.json',best.check.detail);
      report.limits=best.check.limits;report.entities=best.check.entities;
      if(pass)writeFileSync(join(dir,'blueprint.json'),best.saved+'\n');
      else json(dir,'partial.json',{format:'endfield-routing-draft/1',draft:JSON.parse(best.saved),pending:report.missing});
    }
  }

  writeFileSync(join(dir,'route-report.json'),JSON.stringify(report,null,2)+'\n');
  return report;
}
export function recheckRoutes(folder){
  const dir=resolve(folder),report=read(join(dir,'route-report.json'));
  assert(report.stage===3&&report.mode,'无可复核的布线结果');
  const {src,n:base}=loadGeometry(resolve(dir,report.geometry));
  const n=report.portChanges?rebind(base,src.b,report.portChanges):base;
  const {geometry:g}=verifyPlacement(src,n,read(join(dir,'poses.json')));
  assert(existsSync(join(dir,'paths.json')),'该摆位在布线前已被淘汰，没有路径可复核');
  const paths=read(join(dir,'paths.json'));
  const body=report.pass?read(join(dir,'blueprint.json')):read(join(dir,'partial.json')).draft;
  const b=decode(JSON.stringify(body));
  const rebuilt=materialize(n,g,paths);
  assert(same(b.entities,rebuilt.entities)&&same(b.entityOrder,rebuilt.entityOrder),'路径与成图不符');
  const checked=inspectRoutes(n,g,b,paths);
  const missing=g.pending.filter(l=>!Object.hasOwn(paths,l.id));
  assert(same(missing,read(join(dir,'pending.json')))&&same(missing.map(l=>l.id).sort(),report.missing.slice().sort()),'待接清单不符');
  assert(checked.verifiedEdges===n.edges.length-missing.length&&checked.verifiedEdges===report.verified&&
    report.pass===(missing.length===0),'连接数量不符');
  return {...report,verified:checked.verifiedEdges,rechecked:true,productionVerified:false};
}
