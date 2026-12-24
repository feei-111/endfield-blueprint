import {parentPort,workerData} from 'node:worker_threads';
import * as E from './engine.mjs';
import {registry,checkCounts} from './planning.mjs';
import {capture} from './verify.mjs';
import {lns} from './lns.mjs';

// 计算线程仅排布和布线。主线程按面积筛选后才执行完整 Dense 仿真。
export async function candidate(p,task,device) {
  const {variant,outline,deadline,options}=task;
  const check=()=>{
    if(Date.now()>=deadline)throw new E.PlanningBudgetExhausted('已到搜索时间上限');
  };
  let evaluations=0;
  try {
    check();
    if(task.kind==='lns')return lns(p,task.incumbent,task);
    const backend=device && {
      get wideBatches(){return task.wide && !device.metrics.fallbackReason;},
      search:batch=>device.search(batch)
    };
    const c=await E.createPlannerCandidate(registry,p.request,variant,check,()=>{},{outline,...options},
      count=>{evaluations=count;},undefined,backend);
    evaluations=c.search.evaluations;
    checkCounts(p.expected,Object.values(c.execution.blueprint.entities));
    const {saved,context}=capture(p,c);
    return {variant,outline:c.search.outline,saved,context,count:c.metrics.entityCount,
      method:options.seed?'eda-refine':'eda',seed:c.seed,evaluations};
  }catch(e){
    if(e instanceof TypeError || e instanceof ReferenceError || e instanceof SyntaxError)throw e;
    return {variant,outline,error:e.message||'计算超时',evaluations:e.search?.evaluations??evaluations};
  }
}
if(parentPort && workerData?.job==='layout'){
  const gpu=workerData.port?new E.PlannerGpuLayoutPort(workerData.port):undefined;
  parentPort.on('message',async task=>parentPort.postMessage(await candidate(workerData.plan,task,gpu)));
}
