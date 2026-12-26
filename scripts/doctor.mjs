import {detectPython,nativePath,platformKey} from './platform.mjs';
import {invoke} from './native.mjs';
import {probeGPU} from './gpu.mjs';
import {prepare} from './planning.mjs';
import {cpsat} from './cpsat.mjs';

async function checkNative(){
  const path=nativePath();
  try{
    const result=await invoke({version:1,board:[2,2],inspectOnly:true,tracks:[],edges:[],formations:[],
      devices:[{id:'测试 设备',layer:'device',box:[0,0,1,1]}]});
    if(result.input?.occupied!==1)throw Error('原生网格回读失败');
    return {available:true,path};
  }catch(error){
    return {available:false,path,reason:error.message,
      hint:error.code==='EACCES'?'检查原生程序执行权限':'使用对应平台的 Release 包或按 references/native-stages.md 构建'};
  }
}

async function checkPython(){
  const interpreter=detectPython();
  if(!interpreter)return {available:false,reason:'未找到 Python 3，可指定 ENDFIELD_PYTHON'};
  const {path,version}=interpreter;
  const p=prepare({targets:{紫晶零件:30}});
  const {solver,saved}=await cpsat(p,null,{deadline:Date.now()+15000});
  return {available:!!saved,path,version,status:solver.status,reason:solver.reason,
    hint:!interpreter.ortools?'用所选解释器执行 -m pip install --target .python -r requirements.txt':undefined};
}

export async function doctor(){
  const [native,cpSat,gpu]=await Promise.all([checkNative(),checkPython(),probeGPU()]);
  return {pass:Number(process.versions.node.split('.')[0])>=22,node:process.version,platform:platformKey,
    native,cpSat,gpu};
}
