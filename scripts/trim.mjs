import {mkdirSync,existsSync,writeFileSync,statSync,copyFileSync} from 'node:fs';
import {resolve,join,dirname} from 'node:path';
import {read,open,sync} from './design-state.mjs';
import {refresh,same,values} from './design-graph.mjs';
import {network} from './native-network.mjs';
import {budget,buildCost,budgetOptions} from './cost.mjs';
import {polish} from './polish.mjs';
import {simplify} from './simplify.mjs';
import {decode} from './verify.mjs';
import {requireThat as assert,definition} from './planning.mjs';
import {gridCheck} from './grid-check.mjs';
import {execute} from './design.mjs';
import {regionPage} from './region.mjs';
import * as E from './engine.mjs';

const put=(f,d)=>writeFileSync(f,JSON.stringify(d,null,2)+'\n');
export const costOf=(b,c)=>({...budget(b,c,false),...buildCost(b)});
export function diff(old,b){
 const removed=[],added=[],changed=[];
 for(const e of values(old)){
   const q=b.entities[e.id];
   if(!q)removed.push(e);
   else if(!same(e,q))changed.push({before:e,after:q});
 }
 for(const e of values(b))if(!old.entities[e.id])added.push(e);
 return {removed,added,changed};
}
export function demand(report){
 const flows={};
 for(const a of report.bases??[])for(const f of a.nodes){
   if(f.purpose!=='supply'||f.outputs.length!==1)continue;
   const v=f.outputs[0].perMinute;
   if(Number.isFinite(v)&&v>0)flows[f.entity.id]=Math.ceil(v);
 }
 return flows;
}
function optionsOf(opts){
 const q=typeof opts==='string'?(opts.trim().startsWith('{')?JSON.parse(opts):read(opts)):opts??{};
 const keys=['objective','maxDevices','reservedDevices','lock','seed','seedStep','iterations','ms','rounds','supply','storage','power','junctions','outlets','rates','production','swapDocks','simple','spec','screenSeconds'];
 assert(q&&typeof q==='object'&&!Array.isArray(q)&&Object.keys(q).every(k=>keys.includes(k)),'未知 trim 参数');
 budgetOptions(q);
 for(const k of ['power','storage','supply','swapDocks','simple','junctions'])if(k in q)assert(typeof q[k]==='boolean',k+' 必须为布尔值');
 for(const [k,min,max] of [['iterations',0,1e7],['seed',0,2147480000],['seedStep',1,100],['ms',1,3600000],['rounds',1,32],['screenSeconds',10,3600]])
   if(k in q)assert(Number.isInteger(q[k])&&q[k]>=min&&q[k]<=max,k+' 超出范围');
 assert(q.lock===undefined||Array.isArray(q.lock)&&q.lock.every(k=>typeof k==='string'),'lock 须为 ID 数组');
 assert(['auto','single','dual'].includes(q.outlets??'auto'),'outlets 必须为 auto、single 或 dual');
 assert(!q.rates||typeof q.rates==='object'&&!Array.isArray(q.rates)&&Object.values(q.rates).every(n=>Number.isFinite(n)&&n>0),'rates 需要正数');
 return q;
}
function constraints(spec,q){
 const result={...spec,objective:q.objective??(spec.objective==='build'?'build':'devices')};
 if(q.maxDevices!==undefined)result.maxDevices=Math.min(q.maxDevices,spec.maxDevices??Infinity);
 if(q.reservedDevices!==undefined)result.reservedDevices=Math.max(q.reservedDevices,spec.reservedDevices??0);
 return result;
}
function signature(b){
 return b.slotLinks.map(l=>[l.source.entityId,l.target.slotId].join('/'));
}
function checkChanges(base,b,c){
 for(const id of c.lock)assert(same(b.entities[id],base.entities[id]),'锁定变化 '+id);
 const original=new Set(signature(base));
 for(const f of signature(b))assert(original.has(f),'新增外供 '+f);
 const n=network({b},c);
 assert(!n.devices.some(d=>d.type.startsWith('cheat_')),'非法物料源');
 for(const e of values(b)){
   const d=definition(e);
   if(d.requiresPower&&base.entities[e.id])assert(same(base.entities[e.id].config,e.config),'生产配方变动 '+e.id);
 }
 return n;
}
export async function trim(file,out,opts){
 assert(file&&out,'trim 需要 grid.json 或原生图/成果目录、新目录及可选参数');
 const q=optionsOf(opts),root=resolve(out);
 assert(!existsSync(root),'请指定未使用的输出目录');
 const meta=statSync(file).isFile()?read(file):null;
 const grid=meta?.constraints&&meta?.field&&meta?.source?meta:null;
 const folder=dirname(resolve(file));
 const session=grid?null:open({source:file,spec:q.spec});
 if(grid)assert(!q.spec&&!grid.diagnostic,'需要正式电网规格，不能覆盖约束文件');
 if(!grid)assert(session.spec&&!session.pending.length,'普通蓝图需绑定 spec 并补齐待接线');
 const base=grid?read(resolve(folder,grid.source)):session.b;
 const spec=constraints(grid?read(resolve(folder,grid.constraints)):session.spec,q);
 const locks=[...new Set([...(spec.lock??[]),...Object.keys(session?.ctx.locks??{}),...q.lock??[]])];
 const c=grid?{...spec,lock:locks}:{lock:locks,exactCounts:spec.exactCounts,maxSize:session.ctx.size};

 const {maxDevices,reservedDevices,...loose}=c; // permit an over-budget starting point, never an over-budget export
 const n=network({b:base,ctx:session?.ctx},loose);
 const stage={...q,rates:{...(q.production?demand(read(q.production)):{}),...q.rates}};
 if(!q.production&&grid){
   const prior=['verified','交易联测'].map(s=>join(folder,s,'production.json')).find(existsSync);
   if(prior)stage.rates={...demand(read(prior)),...stage.rates};
 }
 for(const [k,v] of Object.entries(q.rates??{}))assert(base.entities[k]?.definitionId==='udpipe_unloader_1'&&v<=E.transportCapacity('pipe'),'无效暗管峰值 '+k);
 for(const id of Object.keys(stage.rates)){
   if(base.entities[id]?.definitionId!=='udpipe_unloader_1')delete stage.rates[id];
 }
 const before=costOf(base,spec),runs=[],pool=[];
 if(!grid&&session.ctx.connections?.length){
   for(const d of n.devices)if(d.locked&&!locks.includes(d.id))locks.push(d.id);
 }
 const objective=spec.objective;
 assert(objective!=='area','trim 支持 devices 或 build，面积优化请使用 refine');
 const compare=(a,b)=>a.cost.over-b.cost.over||(objective==='build'?a.cost.effort-b.cost.effort:0)||
    a.cost.devices-b.cost.devices||a.cost.effort-b.cost.effort||a.cost.pressure-b.cost.pressure;
 const add=(b,details)=>{
    const cost=costOf(b,spec);
    const v={cost,...details};runs.push(v);
    if(cost.over===0&&!pool.some(t=>same(t.b.entities,b.entities)&&same(t.b.slotLinks,b.slotLinks)))pool.push({b,cost,v});
    return v;
 };
 const iterations=q.iterations??30000,rounds=q.rounds??1;
 let last=base;
 add(base,{op:'original'});
 const staticOnly=session?.ctx.connections?.length||session?.ctx.run.scene.externalEntities?.length;
 if(staticOnly)runs.push({op:'preserve-external',reason:'保留外接接口，跳过原生重布'});
 for(let i=0;i<rounds;i++){
   const seed=(q.seed??1)+i*(q.seedStep??1);
   try{
     let changed=last;
     if(iterations&&!staticOnly){
        const {b,stats}=await polish(last,loose,{...q,objective,iterations,seed});
        changed=b;
        add(b,{op:'route',seed,stats});
     }
     if(i===0){
       const t=simplify(changed,n.board,loose,stage);
       const a=add(t.b,{op:'simplify',changes:t.changes,alternatives:t.stats});
       last=compare(a,{cost:costOf(changed,spec)})<0?t.b:changed;
     }else if(compare({cost:costOf(changed,spec)},{cost:costOf(last,spec)})<0)last=changed;
   }catch(e){
     if(e instanceof TypeError||e instanceof ReferenceError)throw e;
     runs.push({op:'rejected',seed,reason:e.message});
     if(i===0){
       const t=simplify(base,n.board,loose,stage);
       add(t.b,{op:'simplify',changes:t.changes,alternatives:t.stats});last=t.b;
     }
   }
 }
 mkdirSync(root,{recursive:true});
 const report={pass:false,objective,before,runs,settings:q,flowBounds:stage.rates};
 const save=()=>put(join(root,'trim.json'),report);
 let rank=0;
 for(const {b,cost,v} of pool.sort(compare)){
   try{
     const saved=JSON.stringify(b),decoded=decode(saved);
     assert(same(decoded.entities,b.entities)&&same(decoded.slotLinks,b.slotLinks),'回读改变了图纸');
     const final=checkChanges(base,b,c);
     budget(b,spec);
     if(grid){
       const dir=join(root,'trial-'+(++rank));mkdirSync(dir);
       const full={...grid,source:'blueprint.json',constraints:'constraints.json'};
       const short={...full,observe:Math.min(full.observe??72000,q.screenSeconds??600)};
       assert(short.observe%10===0,'筛选时长需为 10 的倍数');
       // Keep failed trials under draft names. Only publish the top-level native
       // blueprint after re-reading and validating the required observation.
       const candidate='candidate.json';short.source=candidate;
       writeFileSync(join(dir,candidate),saved);put(join(dir,full.constraints),c);
       put(join(dir,'short.json'),short);
       const result=await gridCheck(join(dir,'short.json'),join(dir,'short'));
       v.screen={pass:result.pass,maintenance:result.maintenance,short:result.short,power:result.powerPass};
       assert(result.pass,'短测失败');
       put(join(dir,'grid.json'),{...full,source:candidate});
       const test=short.observe===full.observe?'short':'verified';
       const verified=test==='short'?result:await gridCheck(join(dir,'grid.json'),join(dir,test));
       assert(verified.pass,'长测失败');
       const production=read(join(dir,test,'production.json'));
       const page=regionPage(b,production.bases[0],production,{geometry:false,simulated:false})
         .replace('href="report.json"','href="verified/report.json"');
       put(join(root,full.constraints),c);put(join(root,'grid.json'),full);put(join(root,'short.json'),{...short,source:full.source});
       writeFileSync(join(root,'layout.html'),page);
       copyFileSync(join(dir,candidate),join(root,full.source));
       const dst=join(root,'verified');mkdirSync(dst);
       for(const f of ['energy.json','production.json'])copyFileSync(join(dir,test,f),join(dst,f));
       put(join(dst,'report.json'),{...read(join(dir,test,'report.json')),source:full.source});
       report.measured={rates:verified.rates,net:verified.net,maintenance:verified.maintenance,produced:verified.produced,consumed:verified.consumed};
     }else{
       const trial=structuredClone(session);
       trial.b=b;trial.spec=spec;
       for(const id of locks)trial.ctx.locks[id]=base.entities[id];
       refresh(trial);sync(trial);
       const result=await execute(trial,{op:'export',dir:root});
       report.measured=result.targets;
     }
     report.pass=true;report.selected=runs.indexOf(v);report.after=cost;report.edges=final.edges.length;
     report.saved=before.devices-cost.devices;
     put(join(root,'changes.json'),diff(base,b));
     break;
   }catch(e){
      if(e instanceof TypeError||e instanceof ReferenceError)throw e;
      v.reason=e.message;
   }
 }
 if(!report.pass)report.reason=pool.length?'没有通过复测的方案':'全部候选超出设备上限';
 save();
 return {pass:report.pass,saved:report.saved,before:before.devices,after:report.after?.devices,
   effort:[before.effort,report.after?.effort],measured:report.measured,reason:report.reason,report:join(root,'trim.json')};
}
