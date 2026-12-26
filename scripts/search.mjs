import {budget,buildCost} from './cost.mjs';
import {Worker} from 'node:worker_threads';
import {availableParallelism} from 'node:os';
import {candidate} from './candidate.mjs';
import {outlineFor} from './planning.mjs';
import {assemble} from './modules.mjs';
import {decode,simulate,verifyAll,screen} from './verify.mjs';
import {openGPU} from './gpu.mjs';
import {capacity,dispatch} from './scheduler.mjs';
import {cpsat} from './cpsat.mjs';

function workerFor(p,gpu) {
  const port=gpu?.connect();
  const worker=new Worker(new URL('./candidate.mjs',import.meta.url),{
    workerData:{job:'layout',plan:p,port},transferList:port?[port]:[],
    execArgv:[]
  });
  let pending,failure;
  worker.on('message',result=>{pending?.resolve(result);pending=null;});
  worker.on('error',e=>{failure=e;pending?.reject(e);pending=null;});
  worker.on('exit',code=>{
    if(pending)pending.reject(new Error('布局线程意外退出 '+code));
  });
  return {
    run(task) {
      if(failure)throw failure;
      return new Promise((resolve,reject)=>{
        pending={resolve,reject};
        worker.postMessage(task);
      });
    },
    close:()=>worker.terminate()
  };
}

const areaOf=x=>x.context.size[0]*x.context.size[1];
const byArea=(a,b)=>areaOf(a)-areaOf(b)||a.count-b.count;
const unexpected=e=>e instanceof TypeError||e instanceof ReferenceError||e instanceof SyntaxError;

export async function search(p,previous,library) {
  const {spec,area,request}=p;
  const rank=result=>{
    if(!result.rank){
      const b=result.b??decode(result.saved);
      const {devices}=budget(b,spec,false);
      const {effort}=buildCost(b);
      result.rank=spec.objective==='devices'?[devices,effort]:[effort,devices];
    }
    return result.rank;
  };
  const weighted=spec.objective==='devices'||spec.objective==='build';
  const compare=(a,b)=>weighted?(rank(a)[0]-rank(b)[0]||rank(a)[1]-rank(b)[1]||byArea(a,b)):byArea(a,b);
  const start=performance.now(),elapsed=()=>Math.round(performance.now()-start);
  const deadline=Date.now()+1000*(spec.seconds??90);
  const attempts=spec.attempts??(area>=250?6:14);
  let startIndex=spec.start??0;
  const mode=spec.mode??'auto';
  const errors=new Set(),pool=[];
  const log={mode,workers:0,attempts:0,evaluations:0,refinements:0,simulations:0,screened:0,discarded:0};
  const record=message=>{
    errors.add(message);
    if(process.env.END_FIELD_DEBUG)console.error(message);
  };
  let best,gpu,edaSeed;
  const acceleration=spec.gpu??'auto';
  log.gpu={mode:acceleration,batches:0,evaluations:0,wideAttempts:0};
  async function verify(result,lanes=spec.workers??availableParallelism()) {
    if(!result||result.error)return;
    if(best&&compare(result,best)>=0)return;
    const ready=elapsed();
    try {
      const b=decode(result.saved);
      if(best||['eda','lns','cp-sat'].includes(result.method)){
        const filter=await screen(b,p,result.context);
        if(filter){
          log.screened++;
          if(!filter.pass){log.discarded++;record('短测无产出 '+filter.stopped.join());return;}
        }
      }
      log.simulations++;
      const extra=result.method==='lns'||result.method==='cp-sat';
      const parallel=result.context.run.observationSeconds>=600 && lanes>1;
      const limited={...p,spec:{...spec,workers:lanes}};
      const {stats,game}=parallel||extra?await verifyAll(b,limited,result.context):{stats:await simulate(b,p,result.context)};
      if(extra && best && !(game.summary.simulated||game.summary.supplement?.passed)){
        record(result.method+' 的交换图复测失败，保留原图');
        return;
      }
      best={...result,b,stats,game,area:areaOf(result),wires:result.seed?.wires??result.wires??[]};
      // CP 和局部重排的获胜布局可能没有 EDA 种子，保留已验证的独立搜索起点。
      if(result.seed)edaSeed=result.seed;
      log.firstLayoutMs??=ready;
      log.firstVerifiedMs??=elapsed();
      if(process.env.END_FIELD_DEBUG)console.error('通过验收 · '+result.context.size.join('×')+' · '+result.method);
    } catch(e) {
      if(unexpected(e))throw e;
      record(e.message);
    }
  }
  if(previous){
    await verify(previous);
    if(!best)throw Error('原方案复验失败。'+[...errors].join(' / '));
    log.previousArea=best.area;
  }
  if(library && !previous && !spec.start){
    for(const cached of library.candidates()){
      if(Date.now()>=deadline)break;
      await verify(cached);
      if(best){
        log.libraryHit=true;
        startIndex=spec.start??cached.nextStart??0;
        break;
      }
    }
  }
  try {
    const module=assemble(p,()=>{if(Date.now()>=deadline)throw Error('已到搜索时间上限');});
    if(module)log.moduleLayouts=(module.variant??0)+1;
    await verify(module);
  } catch(e) {
    if(unexpected(e))throw e;
    record(e.message);
  }

  const automatic=!weighted && mode==='auto' && (best?.method.startsWith('paired-') || best?.method==='library');
  const first=mode==='first'||(!weighted && mode==='auto' && area>=250 && spec.attempts===undefined);
  const enough=()=>automatic || first && best;
  const compact=mode==='compact';
  const local=spec.lns==='on'||(spec.lns!=='off' && compact);
  const localLimit=local?Math.min(8,attempts):0;
  const constrained=spec.cpSat==='on'||(spec.cpSat!=='off' && compact);
  const cpu=capacity(spec,attempts+localLimit+Number(constrained),request.options.evaluationsPerRound);
  log.lns={attempts:0,candidates:0};
  log.cpu={};
  let refineIndex=0;
  const incumbent=()=>best && {b:best.b,context:best.context,area:best.area,count:best.count,changes:best.changes};
  function eda(){
    const index=log.attempts++,variant=startIndex+index;
    const options={maxEvaluations:request.options.evaluationsPerRound};
    let outline=outlineFor(p,index,best);
    if(edaSeed && index%3===(previous?0:1) && request.options.solidOutput!=='auto'){
      options.seed=edaSeed;
      options.maximumArea=best.area-1;
      options.continuationStep=refineIndex++;
      outline={width:p.size[0],height:p.size[1]};
      log.refinements++;
    }else if(weighted || spec.maxDevices!=null || spec.reservedDevices!=null || p.expected.udpipe_unloader_2!==undefined || p.expected.udpipe_unloader_1!==undefined){
      options.conduitTopology=['shared','trunk','local'][variant%3];
    }
    const wide=!!gpu?.backend.available && !options.seed && index%2===1 && options.maxEvaluations>=8192;
    if(wide)log.gpu.wideAttempts++;
    return {kind:'eda',variant,options,deadline,outline,wide};
  }
  // 附加求解器与 EDA 共用截止时间，任务计数分开。局部候选始终从最近验收通过的整图出发。
  function next({running,verifying,queued}){
    const mayTryEDA=!enough() && log.attempts<attempts;
    // 自动模式下单线程先给通用算法一次完整的首解机会，避免 Python 启动耗尽短预算。
    if(!best && mayTryEDA && !log.attempts && cpu.limit===1 && spec.cpSat!=='on')return eda();
    const coldFallback=!best && !mayTryEDA && !running && !queued && spec.cpSat!=='off' && spec.attempts===undefined;
    if(!log.cpSat && (constrained||coldFallback)){
      log.cpSat={status:'pending'};
      return {kind:'cp-sat',variant:startIndex,deadline:Math.min(deadline,Date.now()+3000),incumbent:incumbent()};
    }
    if(best && log.lns.attempts<localLimit && (!mayTryEDA||log.lns.attempts<=log.attempts)){
      const variant=startIndex+log.lns.attempts++;
      return {kind:'lns',variant,deadline,incumbent:incumbent()};
    }
    // 优先首解时只完成第一组已领取任务；出现可验收的候选后先取得验收结果。
    if(!mayTryEDA || first && (verifying || queued))return;
    return eda();
  }
  function collect(result,task){
    if(task.kind==='cp-sat'){
      log.cpSat=result.solver;
      if(result.error)log.cpSat.reason??=result.error;
    }
    if(task.kind==='lns' && result?.saved)log.lns.candidates++;
    log.evaluations+=result?.evaluations??0;
    if(result?.error)record(result.error);
  }
  async function run(slot,task){
    if(task.kind==='cp-sat')return cpsat(p,task.incumbent,task);
    log.workers=Math.max(log.workers,slot+1);
    if(cpu.limit===1 || cpu.initial===1 && !local && !constrained)return candidate(p,task,gpu?.backend);
    pool[slot]??=workerFor(p,gpu);
    return pool[slot].run(task);
  }
  try {
    // 大线单独尝试一次原始初排，保留首轮冷启动开销和标准 GPU 批次。
    if(!enough() && mode==='auto' && area>=250 && spec.workers===undefined &&
        spec.attempts===undefined && spec.cpSat!=='on' && Date.now()<deadline){
      if(acceleration==='on')gpu=await openGPU(log.gpu);
      const task=eda();
      log.workers=1;
      const result=await candidate(p,task,gpu?.backend);
      collect(result,task);
      await verify(result);
    }
    if(!enough() && Date.now()<deadline && gpu===undefined && (acceleration==='on' ||
        acceleration==='auto' && request.options.evaluationsPerRound>=12000 && attempts>=2)){
      gpu=await openGPU(log.gpu);
    }
    await dispatch({...cpu,deadline,next,run,collect,verify,compare,stats:log.cpu,
      improves:result=>!best||compare(result,best)<0});
  } finally {
    await Promise.all(pool.map(worker=>worker.close()));
    gpu?.close();
  }
  if(!best)throw new Error('本轮未找到达标布局。'+[...errors].slice(0,5).join(' / '));
  if(best.moduleInfo)log.moduleInfo=best.moduleInfo;
  if(best.localInfo)log.lns.selected=best.localInfo;
  return {...best,search:{...log,nextStart:startIndex+log.attempts,method:best.method,searchMs:elapsed()}};
}
