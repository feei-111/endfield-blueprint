import * as E from './engine.mjs';
import {registry as r,definition,rect,requireThat as assert} from './planning.mjs';
import {lns,extractNetwork} from './lns.mjs';
import {solve} from './cpsat.mjs';
import {Router} from './routing.mjs';
import {decode,verifyAll,screen} from './verify.mjs';
import {refresh,values,fixed,inside,region,logistics,route,same,key,ports} from './design-graph.mjs';
import {sync,validate,planOf} from './design-state.mjs';
import {measure,conditions,noRegression,differences} from './design-analysis.mjs';

// Keep the user's original nodes, ports, recipe settings and probes. CP coordinates
// here are in the editor's frame; plan-based CP creates different, anonymous nodes.
async function pinned(s,p,q,variant,deadline){
  const net=extractNetwork(s.b);
  assert(net&&net.machines.length<=32&&net.routes.length>0&&net.routes.length<=32,'CP-SAT 只处理至多 32 个节点和 32 条非空短线');
  assert(!s.ctx.connections.length&&!net.routes.some(t=>!t.path.length),'图外接口或零长度直连请用局部搜索');
  const bound=q.region&&region(q.region,s.b.baseId);
  const nodes=net.machines.map(e=>{
    const d=definition(e),t=rect(e),hint=[t.x,t.y,e.rotation/90];
    const locked=!!s.ctx.locks[e.id]||e.definitionId==='loader_1'||e.definitionId==='unloader_1';
    const size=[0,90,180,270].map(rotation=>{const a=rect({...e,rotation});return [a.width,a.height];});
    return {hint,warehouse:false,powered:d.requiresPower,size,range:d.ranges?.find(t=>t.interactionKind==='power')?.localRect,
      fixed:locked?hint:undefined,region:!locked&&bound?q.region:undefined};
  });
  const index=new Map(net.machines.map((e,i)=>[e.id,i]));
  const edges=net.routes.map(t=>{
    function offsets(port,dir){
      const e=s.b.entities[port.entityId],d=definition(e);
      const pin=t.kind==='pipe'||logistics(e)||Object.keys(e.config).some(k=>k.startsWith('portGroups['))||
        s.lines.some(l=>l.strict&&l.from===t.from&&l.to===t.to);
      return [0,90,180,270].flatMap(rotation=>E.getPlannerPorts(r,{...e,rotation,position:{x:0,y:0}},d,dir)
        .filter(a=>a.kind===t.kind&&(!pin||key(a)===key(port)))
        .map(a=>[rotation/90,a.outside.x,a.outside.y,['NORTH','EAST','SOUTH','WEST'].indexOf(a.edge)^(dir==='input'?2:0)]));
    }
    return {kind:t.kind,source:index.get(t.from),target:index.get(t.to),out:offsets(t.source,'output'),in:offsets(t.target,'input')};
  });
  const area=s.ctx.size[0]*s.ctx.size[1],size=q.size??p.size;
  assert(size.length===2&&size.every((v,i)=>Number.isSafeInteger(v)&&v>0&&v<=p.size[i]),'求解场地超出原始要求');
  const solution=await solve({editing:true,nodes,edges,variant,size,ceiling:area,deadline,seconds:2,maxPath:2+variant%4});
  const {paths,poses,status,branches,solveMs}=solution;
  assert(poses,'CP-SAT '+status+' '+(solution.reason??''));
  const machines=net.machines.map((e,i)=>{
    const [x,y,rotation]=poses[i];return {...e,position:{x,y},rotation};
  });
  const grid=new Router(solution.size,machines);
  for(const [i,path] of paths.entries())for(const [x,y,d,z] of path)grid[edges[i].kind][grid.at(x,y)]={d,z};
  const items=[...machines];
  for(const tile of grid.logistics()){
    const {x,y}=tile.position,k=tile.id.startsWith('belt')?'belt':'pipe';
    const old=net.original.get(k+'/'+x+'/'+y);
    if(old&&old.definitionId===tile.definitionId&&old.rotation===tile.rotation)items.push(old);
    else{
      do{tile.id='grid-'+(++s.seq);}while(Object.hasOwn(s.b.entities,tile.id));
      items.push(tile);
    }
  }
  s.b.entities=Object.fromEntries(items.map(e=>[e.id,e]));
  s.b.entityOrder=items.map(e=>e.id);
  return {status,branches,solveMs};
}

// A connected zero-rate edge with an incompatible filter can often use another
// physical port on the same machines, without changing the player's filter.
function alternatives(s,report){
  const candidates=[];
  for(const issue of report.issues.filter(t=>t.code==='port-conflict')){
    const l=s.lines.find(t=>t.id===issue.line);
    if(l.strict)continue;
    for(const [id,dir,k] of [[l.to,'input','in'],[l.from,'output','out']]){
      for(const v of ports(s.b.entities[id],dir)){
        if(v.kind!==l.kind||v.rule?.base?.kind==='none'||v.key===l[k])continue;
        if(s.lines.some(t=>(k==='in'?t.to:t.from)===id&&v.key===t[k]))continue;
        candidates.push({id:l.id,device:id,key:k,port:v.key});
      }
    }
  }
  return candidates;
}

export async function optimize(s,q={}){
  const p=planOf(s),rounds=q.rounds??4;
  assert(Number.isSafeInteger(rounds)&&rounds>0&&rounds<=128,'rounds 需要 1–128');
  assert(['auto','lns','cp-sat','route'].includes(q.method??'auto'),'未知求解方法');
  assert(!s.pending.length&&!s.orphans.length,'请先重连待接线路或处理孤线');
  const box=q.region&&region(q.region,s.b.baseId),ids=q.ids&&new Set(q.ids);
  if(ids)for(const id of ids)assert(Object.hasOwn(s.b.entities,id),'未知可移动设备 '+id);
  const network=extractNetwork(s.b);
  assert(network,'无法完整还原线路，请先修复缺口');
  const fixedNodes=network.machines.filter(e=>((ids&&!ids.has(e.id))||(box&&!inside(rect(e),box))));
  const setting=conditions([s]),base=s.last&&same(s.last.settings,setting)?s.last:await measure(s,setting);
  let best=base,attempts=[];
  const deadline=Date.now()+1000*(q.seconds??p.spec.seconds??90);
  for(let i=0;i<rounds&&Date.now()<deadline;i++){
    const variant=i+(s.iteration??0);
    const repair=!best.pass&&(!q.method||q.method==='auto')?alternatives(s,best)[i]:null;
    const method=repair?'repair-port':q.method&&q.method!=='auto'?q.method:['lns','cp-sat','route','cp-sat'][i%4];
    const trial=structuredClone(s),record={method,variant};
    attempts.push(record);
    try{
      for(const e of fixedNodes)trial.ctx.locks[e.id]=e;
      if(repair){
        record.repair=repair;
        const lines=trial.lines.map(l=>l.id!==repair.id?l:{...l,[repair.key]:repair.port,strict:true});
        route(trial,lines,new Set([repair.id]));
      }else if(method==='lns'){
        const run=lns(p,{b:trial.b,context:trial.ctx},{variant,deadline});
        assert(run,'未找到可行切口');
        trial.b=decode(run.saved);trial.ctx=run.context;record.search=run.localInfo;
      }else if(method==='cp-sat'){
        record.search=await pinned(trial,p,q,variant,Math.min(deadline,Date.now()+4000));
      }else{
        const candidates=trial.lines.filter(l=>l.cells.length&&(!box||l.cells.every(id=>inside(rect(trial.b.entities[id]),box))))
          .sort((a,b)=>b.cells.length-a.cells.length);
        assert(candidates.length,'没有待缩短的线路');
        const l=candidates[variant%candidates.length];record.line=l.id;
        route(trial,trial.lines,new Set([l.id]),trial.ctx.size,variant);
      }
      refresh(trial,repair?trial.lines:s.lines,true);
      fixed(trial);
      if(box)for(const e of values(trial.b)){
        if(!same(e,s.b.entities[e.id])&&!logistics(e))assert(inside(rect(e),box),'设备超出选区 '+e.id);
      }
      if(box)for(const e of [...values(trial.b),...values(s.b)]){
        if(logistics(e)&&!same(trial.b.entities[e.id],s.b.entities[e.id]))assert(inside(rect(e),box),'线路变化超出选区 '+e.id);
      }
      if(q.size)assert(trial.ctx.size.every((v,i)=>v<=q.size[i]),'未达到指定场地');
      trial.ctx.locks=structuredClone(s.ctx.locks);sync(trial,p);validate(trial,p);
      if(q.screen!==false){
        record.screen=await screen(trial.b,p,trial.ctx);
        if(record.screen&&!record.screen.pass)throw Error('短测未通过 '+record.screen.stopped.join());
      }
      const m=await measure(trial,setting);
      record.delta=differences(best,m);record.pass=m.pass;
      const reject=noRegression(best,m)||noRegression(base,m)||(s.baseline&&noRegression(s.baseline,m));
      if(reject)throw Error(reject);
      const score=a=>[a.space.area,a.logistics.length,a.powerKW,a.efficiency.blocked];
      const diff=score(m).map((n,i)=>n-score(best)[i]).find(x=>x!==0);
      assert(!best.pass||diff<0,'没有改善');
      const {game}=await verifyAll(decode(E.serializeBlueprintDocumentForTransfer(trial.b)),p,trial.ctx);
      record.exchange=game.summary.simulated||!!game.summary.supplement?.passed;
      Object.assign(s,trial);
      best=m;record.accepted=true;
    }catch(e){
      if(e instanceof TypeError||e instanceof ReferenceError)throw e;
      record.reason=e.message;
    }
  }
  s.iteration=(s.iteration??0)+attempts.length;s.last=best;
  return {improved:best!==base,passed:best.pass,attempts,issues:best.issues.filter(i=>i.severity!=='info'),delta:differences(base,best),targets:best.targets,area:best.space.area};
}
