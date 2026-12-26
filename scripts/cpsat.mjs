// 布局与短线路共同求解。模型无解仅排除本次固定的节点、接线和路径长度。
import {spawn} from 'node:child_process';
import {detectPython,pythonEnv} from './platform.mjs';
import {fileURLToPath} from 'node:url';
import * as E from './engine.mjs';
import {registry as r,definition,rect,checkCounts} from './planning.mjs';
import {Assembly} from './modules.mjs';
import {Router} from './routing.mjs';
import {decode,inspect} from './verify.mjs';

const path=fileURLToPath(new URL('./cpsat.py',import.meta.url));
const edges=['NORTH','EAST','SOUTH','WEST'];
const epsilon=1e-5;
const kind=item=>E.itemLogisticsKind(r,item);

// 仅搭建每条带/管可以独立交付的网络。混料设备、启动循环及需分流的边由通用规划处理。
function network(p,best,variant){
  const opts=p.request.options;
  if(!p.steps.length||p.steps.length>12||opts.solidSupply!=='warehouse'||opts.solidOutput==='warehouse'||
    p.environment.length>1||p.equipment.some(id=>id==='seedcol_1'||id.startsWith('reactor_')||id.startsWith('transmuter_')))return;
  const a=new Assembly(p,p.size),lines=[],supply=new Map(p.net.map(f=>[f.itemId,f.perMinute]));
  const products=new Map(),byproducts=[],inside=[];
  const env=p.environment[0],diffuser=env&&r.queries.findRecipeDefinition(env.recipe);
  for(const [i,s] of p.steps.entries()){
    const recipe=r.queries.findRecipeDefinition(s.recipe);
    if(!recipe||recipe.machineId!==p.equipment[i]||
       !s.inputs.length||!s.outputs.length||s.outputs.length!==new Set(s.outputs.map(f=>kind(f.itemId))).size)return;
    if(recipe.requiredEnvironmentAnyOf?.length){
      if(!diffuser||!recipe.requiredEnvironmentAnyOf.includes(diffuser.environmentOutput.itemId))return;
      inside.push(i);
    }
    a.process((p.equipment[i]==='xiranite_oven_1'?'oven':'cp-m')+i,s,0,0,0);
    for(const f of s.outputs){
      if(supply.has(f.itemId)||!(f.perMinute>0)||f.perMinute>E.transportCapacity(kind(f.itemId))+epsilon)return;
      if(!products.has(f.itemId))products.set(f.itemId,[]);
      products.get(f.itemId).push({index:i,f});
    }
  }
  function connect(source,target,itemId){
    lines.push({source,target,itemId,kind:kind(itemId)});
  }
  // 此分支用一台中心对称的气体散布机，气体需显式指定外供，管道准入口限制消耗。
  let gas;
  if(inside.length){
    const [f]=env.perDevice;
    if(diffuser.machineId!=='vaporizer_1'||opts.fluidSupply!=='conduit'||env.perDevice.length!==1||
       !p.request.plan.infiniteItemIds.includes(f.itemId)||p.allowed&&!p.allowed.includes(f.itemId))return;
    const source=a.machines.length;
    a.add('cp-gas','udpipe_unloader_1',0,0,0,'supply',{outputs:[f]});
    const spread=a.add('cp-spread',diffuser.machineId,0,0,0,'environment',{inputs:[f],recipe:diffuser.id});
    const range=definition(spread).ranges.find(q=>q.id===diffuser.environmentOutput.rangeId);
    const t=range.localRect,body=rect(spread);
    if(range.coverage!=='contains'||body.width!==body.height||t.width!==t.height||
       t.x!==t.y||2*t.x+t.width!==body.width)return;
    gas={inside,index:source+1,range:t};
    connect(source,gas.index,f.itemId);
    lines[0].valve={itemId:f.itemId,limit:null,perMinuteLimit:f.perMinute};
  }
  for(const [i,s] of p.steps.entries())for(const f of s.inputs){
    const {itemId}=f,type=kind(itemId),capacity=E.transportCapacity(type);
    let left=f.perMinute;
    if(!(left>0))return;
    while(left>epsilon){
      if(a.machines.length>24)return;
      if(supply.has(itemId)){
        if(type==='pipe'&&opts.fluidSupply!=='conduit' || p.allowed&&!p.allowed.includes(itemId))return;
        const amount=Math.min(left,capacity),ix=a.machines.length;
        a.add('cp-in'+ix,type==='pipe'?'udpipe_unloader_1':'unloader_1',0,0,0,'supply',
          {outputs:[{...f,perMinute:amount}]});
        connect(ix,i,itemId);
        left-=amount;
        supply.set(itemId,supply.get(itemId)-amount);
      }else{
        const pool=products.get(itemId);
        if(!pool?.length)return;
        const ix=pool.findIndex(x=>Math.abs(x.f.perMinute-left)<epsilon);
        const part=pool.splice(ix<0?0:ix,1)[0];
        if(part.f.perMinute>left+epsilon||part.index===i)return;
        connect(part.index,i,itemId);
        left-=part.f.perMinute;
      }
    }
  }
  if([...supply.values()].some(v=>Math.abs(v)>epsilon))return;
  for(const goal of p.request.plan.targets){
    const pool=products.get(goal.itemId);
    if(!pool?.length||kind(goal.itemId)!=='belt'||pool.reduce((s,v)=>s+v.f.perMinute,0)+epsilon<goal.perMinute)return;
    for(const {index,f} of pool){
      const ix=a.machines.length;
      a.add('cp-box'+ix,'storager_1',0,0,0,'product',{inputs:[f]});
      connect(index,ix,goal.itemId);
    }
    products.delete(goal.itemId);
  }
  for(const pool of products.values())for(const {index,f} of pool){
    if(kind(f.itemId)!=='pipe'||opts.byproducts!=='output'||opts.fluidSupply!=='conduit'||
        !p.request.plan.byproductItemIds.includes(f.itemId))return;
    const ix=a.machines.length;
    const e=a.add('cp-drain'+ix,'udpipe_loader_1',0,0,0,'byproduct',{inputs:[f]});
    e.config['portGroups[0].ports[0].acceptRule']={base:{kind:'item',itemId:f.itemId},exclude:[]};
    byproducts.push({entityId:e.id,role:'byproduct',id:'boundary:'+e.id,...f});
    connect(index,ix,f.itemId);
  }
  const powered=a.machines.filter(e=>definition(e).requiresPower).length;
  if(opts.warehousePortPlacement==='full-side'&&!a.machines.some(e=>e.definitionId==='unloader_1'))return;
  const posts=p.expected.power_diffuser_1??(powered?Math.max(1,Math.ceil(p.area/120)):0);
  if(posts>powered||powered&&!posts||a.machines.length+posts>24||!lines.length||lines.length>20)return;
  for(let j=0;j<posts;j++)a.add('cp-post'+j,'power_diffuser_1',0,0,0,'power');
  const fixed=Object.fromEntries(Object.entries(p.expected).filter(([id])=>!r.queries.isBeltFamily(id)&&!r.queries.isPipeFamily(id)));
  checkCounts(fixed,a.machines);
  if(a.machines.reduce((sum,e)=>sum+definition(e).powerDemand,0)>(p.spec.maxPower??Infinity))return;
  const old=Object.values(best?.b?.entities??{}),flip=p.base.tag==='武陵';
  const nodes=a.machines.map(e=>{
    const d=definition(e);
    const size=[0,90,180,270].map(rotation=>{
      const t=rect({...e,rotation});return [t.width,t.height];
    });
    const node={size,warehouse:e.definitionId==='unloader_1',powered:d.requiresPower,
      range:d.ranges?.find(q=>q.interactionKind==='power')?.localRect};
    const i=old.findIndex(x=>x.definitionId===e.definitionId);
    if(i>=0){
      const m=old.splice(i,1)[0],t=rect(m);
      const [w,h]=best.context.size;
      node.hint=flip?[w-t.x-t.width,h-t.y-t.height,(m.rotation/90+2)%4]:[t.x,t.y,m.rotation/90];
    }
    return node;
  });
  function offsets(index,dir,wire){
    const e=a.machines[index];
    return [0,90,180,270].flatMap(rotation=>E.getPlannerPorts(r,{...e,rotation},definition(e),dir,wire.itemId)
      .filter(port=>port.kind===wire.kind)
      .map(port=>[rotation/90,port.outside.x,port.outside.y,edges.indexOf(port.edge)^(dir==='input'?2:0)]));
  }
  for(const wire of lines){
    wire.out=offsets(wire.source,'output',wire);
    wire.in=offsets(wire.target,'input',wire);
    if(!wire.out.length||!wire.in.length)return;
  }
  const ceiling=best?.area??p.size[0]*p.size[1];
  const job={nodes,edges:lines,gas,size:p.size,ceiling,warehouse:opts.warehousePortPlacement,variant,
    maxPath:2+variant%3};
  return {job,a,byproducts,flip};
}

export function solve(job,python){
  const interpreter=detectPython(python);
  if(!interpreter)return Promise.resolve({status:'unavailable',reason:'找不到 Python 3，请设置 ENDFIELD_PYTHON'});
  if(!interpreter.ortools)return Promise.resolve({status:'unavailable',reason:'当前 Python 未安装 OR-Tools'});
  return new Promise(resolveResult=>{
    const env=pythonEnv();
    const proc=spawn(interpreter.path,['-B',path],{env,stdio:['pipe','pipe','pipe'],windowsHide:true});
    let out='',err='',timedOut=false;
    const timer=setTimeout(()=>{timedOut=true;proc.kill();},Math.max(1,job.deadline-Date.now()));
    proc.stdout.setEncoding('utf8').on('data',buf=>{out+=buf;});
    proc.stderr.setEncoding('utf8').on('data',buf=>{err+=buf;});
    proc.on('error',e=>{err=e.message;});
    proc.stdin.on('error',e=>{err=e.message;});
    proc.on('close',code=>{
      clearTimeout(timer);
      if(timedOut)return resolveResult({status:'timeout'});
      if(!code)try{return resolveResult(JSON.parse(out));}catch{}
      resolveResult({status:code===-2?'unavailable':'error',reason:err.trim().slice(-300)});
    });
    proc.stdin.end(JSON.stringify(job));
  });
}

export async function cpsat(p,best,{variant=0,deadline=Date.now()+3000,python}={}){
  const start=Date.now(),solver={status:'unsupported'};
  const fail=reason=>({error:reason||'CP-SAT '+solver.status,solver:{...solver,ms:Date.now()-start}});
  if(start>=deadline){solver.status='timeout';return fail();}
  let graph;
  try{graph=network(p,best,variant);}catch(e){
    if(e instanceof TypeError||e instanceof ReferenceError)throw e;
    return fail(e.message);
  }
  if(!graph)return fail('CP-SAT 不适用当前配方、设备配置或物流拓扑');
  const {job,a,byproducts,flip}=graph;
  const {poses,paths,size,...metrics}=await solve({...job,deadline,seconds:1.25},python);
  Object.assign(solver,metrics,{nodes:job.nodes.length,links:job.edges.length,maxPath:job.maxPath});
  if(!poses)return fail(solver.reason);
  try{
    for(const [i,[x,y,rotation]] of poses.entries())Object.assign(a.machines[i],{position:{x,y},rotation});
    a.size=size;
    const grid=new Router(size,a.machines);
    for(const [i,cells] of paths.entries()){
      const {kind,valve}=job.edges[i],layer=grid[kind];
      for(const [x,y,d,z] of cells){
        const k=grid.at(x,y);
        if(!grid.free[k]||layer[k]||d===(z^2))throw Error('求解器线路重叠或反向');
        layer[k]={d,z};
      }
      if(valve)layer[grid.at(cells[0][0],cells[0][1])].valve=valve;
    }
    const result=a.finish('cp-sat',grid,flip?180:0);
    if(!result)return fail('求解器结果越界');
    for(const port of byproducts){
      result.context.boundaries.push(port);
      result.context.run.probes.push({id:port.id,entityIds:[port.entityId],itemId:port.itemId,direction:'input'});
    }
    inspect(decode(result.saved),p,result.context);
    return {...result,variant,solver:{...solver,ms:Date.now()-start,area:size[0]*size[1]}};
  }catch(e){
    if(e instanceof TypeError||e instanceof ReferenceError)throw e;
    solver.status='rejected';
    return fail(e.message);
  }
}
