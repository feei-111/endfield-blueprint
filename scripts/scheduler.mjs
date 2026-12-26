// Node 搜索线程通过同一队列领取 EDA 与局部重排。验收和求解器也占用并发名额。
import {availableParallelism,freemem} from 'node:os';
import {PlannerAutomaticConcurrency,plannerConcurrencyLimit} from './engine.mjs';

export function capacity(spec,attempts,evaluations){
  const hint=plannerConcurrencyLimit({hardwareConcurrency:availableParallelism(),deviceMemory:freemem()/2**30});
  const limit=spec.workers??Math.min(16,hint);
  // 大量小任务启动过多 Worker 得不偿失。长搜索再依实测吞吐、内存和事件循环延迟调档。
  const initial=Math.min(limit,attempts,spec.workers??(evaluations>=12000?8:4));
  return {limit,initial};
}

export async function dispatch({limit,initial,deadline,next,run,collect,verify,compare,improves,stats,freeMemory=freemem}){
  const started=performance.now();
  const tune=new PlannerAutomaticConcurrency(limit,started,0,initial);
  const pending=new Map(),ready=[];
  let active=0,busyMs=0,last=started,evaluations=0,serial=0;
  let peakLag=0,lastSample=started;
  Object.assign(stats,{limit,initial,peak:0,refills:0,completed:0,changes:[]});
  const pulse=setInterval(()=>{
    const now=performance.now();
    peakLag=Math.max(peakLag,now-lastSample-250);
    lastSample=now;
  },250);
  pulse.unref();
  const account=now=>{busyMs+=(now-last)*active;last=now;};
  function launch(slot,cost,task,fn){
    const order=serial++;
    account(performance.now());
    active+=cost;
    stats.peak=Math.max(stats.peak,active);
    if(slot!==-1 && stats.completed && pending.size)stats.refills++;
    const entry={slot,cost,task,order};
    pending.set(slot,Promise.resolve().then(fn).then(result=>({...entry,result}),error=>({...entry,error})));
  }
  try{
    for(;;){
      ready.sort((a,b)=>compare(a.result,b.result)||a.order-b.order);
      while(ready.length&&!improves(ready[0].result))ready.shift();
      // 同时只验证一个原生候选，留出长回放所需的线程，局部最优只由验收通过的候选更新。
      if(ready.length&&!pending.has(-1)){
        const count=ready[0].result.context.run.observationSeconds>=600?Math.min(3,limit):1;
        // 只有一个搜索任务时也可用额外的空闲核心复验长回放。
        if(active+count<=Math.max(tune.target,count)){
          const {result}=ready.shift();
          launch(-1,count,null,()=>verify(result,count));
        }
      }
      while(active<tune.target && Date.now()<deadline && (!ready.length||pending.has(-1)) && ready.length<limit){
        const task=next({running:pending.size,verifying:pending.has(-1),queued:ready.length});
        if(task==null)break;
        let slot=0;
        while(pending.has(slot))slot++;
        launch(slot,1,task,()=>run(slot,task));
      }
      if(!pending.size)break;
      const finished=await Promise.race(pending.values());
      const {slot,cost,error,result,task}=finished;
      pending.delete(slot);
      const now=performance.now();
      account(now);
      if(error)throw error;
      if(slot!==-1){
        stats.completed++;
        evaluations+=result?.evaluations??0;
        collect(result,task);
        if(result?.saved && !result.error && improves(result))ready.push(finished);
      }
      const old=tune.target;
      tune.observe({at:now,evaluations,activeWorkers:active,pendingVerifications:ready.length,
        busyMs,lagMs:peakLag,pressure:freeMemory()<256*2**20?'critical':'nominal'});
      peakLag=0;
      if(old!==tune.target)stats.changes.push({ms:Math.round(now-started),target:tune.target});
      active-=cost;
    }
  }finally{
    clearInterval(pulse);
    stats.busyMs=Math.round(busyMs);
    stats.elapsedMs=Math.round(performance.now()-started);
  }
}
