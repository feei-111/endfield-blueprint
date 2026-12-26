import {rebind,choices} from './flex-ports.mjs';
// Stage 4 works on a verified stage-3 checkpoint, including partial ones.
import {writeFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {loadGeometry,routingInput,recheckRoutes,inspectRoutes,materialize,routeTo} from './native-route.mjs';
import {invoke,verifyPlacement} from './native.mjs';
import {ports,ranges,same} from './design-graph.mjs';
import {requireThat as assert} from './planning.mjs';
import {read} from './design-state.mjs';
const box=t=>[t.x,t.y,t.width,t.height];
const angle=p=>['NORTH','EAST','SOUTH','WEST'].indexOf(p.edge);
export function jointInput(n,g,paths,options) {
 const {iterations=100000,ms=8000,seed=1,flexBus=true,flexPorts=false}=options;
 const input=routingInput(n,g,{partial:true,reuse:false,ms,seed});
 const source=new Map(n.devices.map(d=>[d.id,d]));
 const b=g.draft.entities;
 for(const v of input.devices){
   const e=b[v.id],d=source.get(v.id),type=d.type;
   const dock=['unloader_1','loader_1'].includes(type);
   const bus=type.startsWith('log_hongs_bus');
   const power=ranges(e).find(t=>t.kind==='power');
   Object.assign(v,{angle:e.rotation,demand:!!d.requiresPower,bus,source:type==='log_hongs_bus_source',
     fixed:d.locked||d.separation>0||!!d.gas,...(power?{power:box(power)}:{}),
     ...(dock?{dock:angle(ports(e,type==='loader_1'?'input':'output')[0])^2}:{})});
 }
 const alternatives=choices(n,g.draft);
 for(const [i,e] of input.edges.entries()){
   if(options.flexPorts){
     const [a,b]=alternatives(g.pending[i]);
     const encode=p=>[p.outside.x,p.outside.y,angle(p)^(p.direction==='input'?2:0),p.key];
     e.sources=a.map(encode);e.targets=b.map(encode);
   }
   const {from,to}=g.pending[i];Object.assign(e,{from,to});
   if(paths[e.id])e.original=paths[e.id];
 }
 input.joint={iterations,flexBus,dynamic:!!options.flexPorts,direct:n.edges.filter(e=>!e.cells.length).map(e=>[e.from,e.to]),
   gas:n.gas.map(t=>({...t,area:box(ranges(b[t.source]).find(v=>v.kind==='gas'))}))};
 return input;
}
const length=paths=>Object.values(paths).reduce((a,v)=>a+v.length,0);
export async function jointCommand(root,out,opt){
 assert(root&&out,'joint 布线目录 新目录 [选项]');
 const options=typeof opt==='string'?(opt.trim().startsWith('{')?JSON.parse(opt):read(opt)):opt??{};
 const {workers=1,cycles=1,iterations=100000,ms=8000,seed=1,flexBus=true,flexPorts=false}=options;
 assert(Object.keys(options).every(k=>['workers','cycles','iterations','ms','seed','flexBus','flexPorts'].includes(k)),'未知联合搜索参数');
 for(const [k,v,max] of [['workers',workers,16],['cycles',cycles,100],['iterations',iterations,1e8],['ms',ms,3600000],['seed',seed,2147480000]])
   assert(Number.isSafeInteger(v)&&v>=(k==='seed'?0:1)&&v<=max,'无效参数 '+k);
 assert(typeof flexPorts==='boolean','flexPorts 需要布尔值');
 assert(typeof flexBus==='boolean','flexBus 需要布尔值');
 const report=recheckRoutes(root),folder=resolve(root,report.geometry),source=loadGeometry(folder),{n:base,src}=source;
 let edited=report.portChanges??{},n=rebind(base,src.b,edited);
 assert(!existsSync(join(out,'route-report.json')),'请指定新目录');
 let poses=read(join(root,'poses.json')),paths=read(join(root,'paths.json')),g=verifyPlacement(src,n,poses).geometry;
 // A short disconnected line is cheaper to finish than an equally missing
 // one spanning half the map. Include its waypoints when breaking ties.
 function wireCost(g,paths){
   let cost=2*length(paths);
   for(const e of g.pending)if(!paths[e.id]){
     let prev=e.fromCell;
     for(const [x,y] of [...e.crossings.flatMap(t=>t.lane),e.toCell]){
       cost+=5*(Math.abs(prev[0]-x)+Math.abs(prev[1]-y));prev=[x,y];
     }
   }
   return cost;
 }
 const start=Date.now(),runs=[],initial=paths,original=poses;
 let screened=0,geometryChecks=0,routeChecks=0;
 for(let c=0;c<cycles;c++){
   const work=jointInput(n,g,paths,{iterations,ms,flexBus,flexPorts});
   const prev=edited;
   const tries=await Promise.all(Array.from({length:workers},(_,i)=>invoke({...work,routing:{...work.routing,seed:seed+c*workers+i}})));
   let retained=false;
   const ranked=Array.from(tries.entries()).sort(([,a],[,b])=>
     a.routing.missing-b.routing.missing||a.routing.estimate-b.routing.estimate);
   const bestCost=wireCost(g,paths);
   for(const [i,{routing:t,ms:elapsed}] of ranked){
     const {poses:next,paths:p,ports:override,...stats}=t;
     const row={cycle:c,seed:seed+c*workers+i,elapsed,...stats};runs.push(row);
     if(retained||t.missing>g.pending.length-Object.keys(paths).length||
        (t.missing===g.pending.length-Object.keys(paths).length&&t.estimate>=bestCost)){
       screened++;continue;
     }
     try{
       const ch={...prev,...override},candidate=rebind(base,src.b,ch);
       geometryChecks++;
       const checked=verifyPlacement(src,candidate,next).geometry;
       if(Object.keys(p).length===Object.keys(paths).length&&wireCost(checked,p)>=wireCost(g,paths))continue;
       routeChecks++;
       inspectRoutes(candidate,checked,materialize(candidate,checked,p),p);
       edited=ch;n=candidate;
       poses=next;paths=p;g=checked;row.retained=retained=true;
     }catch(e){row.rejected=e.message;}
   }
   if(Object.keys(paths).length===g.pending.length)break;
 }
 const overrides=Object.fromEntries(base.edges.flatMap(e=>edited[e.id]&&!same(edited[e.id],[e.out,e.in])?[[e.id,edited[e.id]]]:[]));
 const result=await routeTo(folder,out,{...source,n},{fallback:false,partial:true,ms,rounds:4,seed},{poses,paths,ports:overrides});
 const finalPaths=read(join(out,'paths.json'));
 const summary={screened,geometryChecks,routeChecks,remapped:Object.keys(overrides).length,initial:report.verified,verified:result.verified,edges:result.edges,
  missing:result.missing.length,pass:result.pass,productionVerified:false,retained:Object.keys(initial).filter(k=>same(finalPaths[k],initial[k])).length,
  movedBus:n.devices.filter(d=>d.type.startsWith('log_hongs_bus')&&(poses[d.id].x!==original[d.id].x||poses[d.id].y!==original[d.id].y||poses[d.id].rotation%180!==original[d.id].rotation%180)).length,
  elapsedMs:Date.now()-start,workers,cycles:runs.length/workers,rejected:runs.filter(t=>t.rejected).length};
 writeFileSync(join(out,'joint.json'),JSON.stringify({...summary,options,runs},null,2)+'\n');
 recheckRoutes(out);return summary;
}
