// 一个 Node 进程只在实际启动 EDA 时申请设备。所有布局线程共用一条有界 WebGPU 队列。
import {MessageChannel} from 'node:worker_threads';
import {PlannerGpuLayout,PlannerGpuLayoutQueue} from './engine.mjs';

export function hardwareAdapter(info){
  if(!info||info.isFallbackAdapter)return false;
  const name=[info.vendor,info.device,info.architecture,info.description].join(' ');
  // Some Dawn backends report WARP as a non-fallback adapter.
  return !/microsoft[ -]basic[ -]render[ -]driver|swiftshader|llvmpipe|lavapipe|\bwarp\b/i.test(name);
}

export async function openGPU(log) {
  let timer;
  try {
    let gpu=globalThis.navigator?.gpu;
    if(!gpu){
      const {create,globals}=await import('webgpu');
      // 不把 Dawn 实例挂到全局，释放设备后 Node 可以正常退出。
      globalThis.GPUBufferUsage??=globals.GPUBufferUsage;
      globalThis.GPUMapMode??=globals.GPUMapMode;
      gpu=create([]);
    }
    const adapter=await Promise.race([
      gpu.requestAdapter({powerPreference:'high-performance'}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('等待显卡超时')),3000);})
    ]);
    if(!adapter || !hardwareAdapter(adapter.info))throw Error('硬件 WebGPU 不可用');
    const {vendor,device,description,architecture}=adapter.info;
    log.adapter=device||description||[vendor,architecture].join(' ');
    const backend=new PlannerGpuLayout(adapter);
    const queue=new PlannerGpuLayoutQueue(backend);
    const clients=[];
    return {
      // Dawn 的原生实例必须比所有设备和命令队列活得更久。
      instance:gpu,backend,
      connect(){
        const {port1,port2}=new MessageChannel();
        const id=clients.length;
        queue.attach(id,port1);
        clients.push(id);
        return port2;
      },
      close(){
        for(const id of clients)queue.detach(id);
        Object.assign(log,backend.metrics);
        log.kernelMs=Math.round(log.kernelMs);
        log.wallMs=Math.round(log.wallMs);
        backend.dispose();
        this.instance=null;
      }
    };
  }catch(e){
    log.fallbackReason=e.code==='ERR_MODULE_NOT_FOUND'?'未安装可选 webgpu 依赖':e.message;
    return null;
  }finally{clearTimeout(timer);}
}

// Exercise the bundled planner shader, including device creation and readback.
// One fixed 1x1 node at (2,1), four rotations, no edges. A zeroed result fails.
export async function probeGPU(open=openGPU){
  const log={evaluations:0};
  const gpu=await open(log);
  if(!gpu)return {available:false,...log};
  let available=false;
  try{
    const geometry=new Int32Array(4*80);
    for(let i=0;i<4;i++){
      geometry.set([1,1,-1],80*i);
      geometry[80*i+40]=1;
    }
    const result=await gpu.backend.search({chains:1,geometry,
      parameters:new Int32Array([1,0,4,4,2,17,8000,3,1,0]),
      poses:new Int32Array([2,1,0]),edges:new Int32Array(1),overlaps:new Int32Array(1)});
    const pose=result?.poses?.[0]?.[0];
    available=result?.evaluations===2&&pose?.x===2&&pose.y===1;
  }catch(error){log.fallbackReason=error.message;}
  finally{gpu.close();}
  if(!available)log.fallbackReason??='WebGPU 布局计算回读失败';
  return {available,...log};
}
