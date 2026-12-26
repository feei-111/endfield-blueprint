import {requireThat as assert,rect} from './planning.mjs';
import {planOf,validate,sync} from './design-state.mjs';
import {same,values,region,inside,fixed,refresh} from './design-graph.mjs';
import {conditions,measure,differences,noRegression} from './design-analysis.mjs';
import {optimize} from './design-optimize.mjs';
import {recover,placeNear,direct} from './semantic.mjs';
import {diagnose} from './feedback.mjs';
import {decode,verifyAll} from './verify.mjs';
import * as E from './engine.mjs';

export async function iterate(s,q={}){
  const p=planOf(s),rounds=q.rounds??6,seconds=q.seconds??p.spec.seconds??90;
  assert(Number.isSafeInteger(rounds)&&rounds>=1&&rounds<=128&&Number.isFinite(seconds)&&seconds>0,'迭代预算错误');
  assert(['auto','lns','cp-sat','route'].includes(q.method??'auto'),'未知求解方法');
  if(q.size)assert(Array.isArray(q.size)&&q.size.length===2&&q.size.every((v,i)=>Number.isInteger(v)&&v>0&&v<=p.size[i]),'目标场地无效');
  if(q.ids)assert(Array.isArray(q.ids)&&q.ids.every(id=>Object.hasOwn(s.b.entities,id)),'未知可移动设备');
  const end=Date.now()+seconds*1000,attempts=[],setting=conditions([s]);
  const start=s.last&&same(s.last.settings,setting)?s.last:await measure(s,setting);
  const trial=structuredClone(s),bounds=q.region&&region(q.region,s.b.baseId);
  const original=diagnose(s,start);
  const constraints=state=>{
    fixed(state);
    if(bounds)for(const e of [...values(s.b),...values(state.b)]){
      if(!same(state.b.entities[e.id],s.b.entities[e.id]))assert(inside(rect(e),bounds),'修改超出选区 '+e.id);
    }
  };
  let best=start;
  try{
    if(q.pairs){
      if(q.ids)assert(q.pairs.every(pair=>[pair.store,pair.pickup].every(id=>q.ids.includes(id))),'中转设备不在可修改列表');
      direct(trial,q);refresh(trial);sync(trial,p);
    }
    if(q.near)placeNear(trial,{...q,...q.near,region:q.region,ids:q.ids});
    refresh(trial);sync(trial,p);
    const fixes=recover(trial,p,{...q,infer:!start.pass&&q.infer!==false});
    constraints(trial);
    if(fixes.length||q.near||q.pairs){
      const record={method:q.pairs?'direct':q.near?'place-near':'recover',fixes};
      attempts.push(record);
      validate(trial,p);
      best=await measure(trial,setting);
      trial.last=best;
      record.pass=best.pass;
    }else trial.last=start;
    if((!best.pass||q.op!=='repair')&&Date.now()<end){
      const result=await optimize(trial,{...q,rounds,seconds:Math.max(.001,(end-Date.now())/1000)});
      attempts.push(...result.attempts);
      best=trial.last;
    }
    constraints(trial);
    const error=noRegression(start,best)||(s.baseline&&noRegression(s.baseline,best));
    if(error)throw Error(error);
    if(q.size)assert(trial.ctx.size.every((v,i)=>v<=q.size[i]),'未达到指定场地');
    if(!same(s.b.entities,trial.b.entities)){
      validate(trial,p);
      if(start.pass&&!q.pairs&&!q.near)assert(best.space.area<=start.space.area,'占地增加');
      const {game}=await verifyAll(decode(E.serializeBlueprintDocumentForTransfer(trial.b)),p,trial.ctx);
      if(attempts[0]?.fixes)Object.assign(attempts[0],{accepted:true,exchange:game.summary.simulated||!!game.summary.supplement?.passed});
      Object.assign(s,trial);
    }else if(q.pairs||q.near)throw Error('没有执行请求的改造');
    s.iteration=trial.iteration;
  }catch(e){
    if(e instanceof TypeError||e instanceof ReferenceError||e instanceof SyntaxError)throw e;
    best=start;
    for(const a of attempts)a.accepted=false;
    attempts.push({method:'keep-original',reason:e.message});
  }
  s.last=best;
  return {passed:best.pass,improved:best!==start,area:best.space.area,delta:differences(start,best),
    targets:best.targets,attempts,diagnosis:original.counts,issues:diagnose(s,best).issues.filter(t=>t.severity!=='info')};
}
