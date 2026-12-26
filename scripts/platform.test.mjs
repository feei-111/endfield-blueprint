import test from 'node:test';
import assert from 'node:assert/strict';
import {basename,join} from 'node:path';
import {nativePaths,pythonCandidates,detectPython} from './platform.mjs';
import {hardwareAdapter,probeGPU} from './gpu.mjs';

test('原生程序按正在运行的 Node 进程选择平台、架构和扩展名',()=>{
  for(const os of ['linux','darwin','win32'])for(const arch of ['arm64','x64']){
    const [bundle,local,release]=nativePaths(os,arch);
    const file='endfield-geometry'+(os==='win32'?'.exe':'');
    assert.ok(bundle.endsWith(join('bin',os+'-'+arch,file)));
    assert.equal(basename(local),file);
    assert.ok(release.endsWith(join('build','Release',file)));
  }
});

test('自动选择 Python 3，显式覆盖失败时不偷偷改用其他解释器',()=>{
  const path='C:/带 空格/python.exe';
  assert.deepEqual(pythonCandidates('win32',path),[[path]]);
  assert.deepEqual(pythonCandidates('win32'),[['python'],['py','-3'],['python3']]);
  assert.equal(pythonCandidates('darwin')[0][0],'python3');
  assert.equal(detectPython('nonexistent-endfield-python-42'),undefined);
});

test('WebGPU 缺失及无效回读不会报成实际加速',async()=>{
  for(const device of ['microsoft-basic-render-driver','Microsoft Basic Render Driver','SwiftShader','llvmpipe'])
    assert.equal(hardwareAdapter({device,isFallbackAdapter:false}),false);
  assert.equal(hardwareAdapter({device:'nvidia-geforce-rtx-5070-ti-laptop-gpu'}),true);
  const missing=await probeGPU(async log=>{log.fallbackReason='offline';return null;});
  assert.equal(missing.available,false);
  assert.equal(missing.fallbackReason,'offline');
  let closed=false;
  const bad=await probeGPU(async()=>({backend:{search:async()=>({evaluations:2,poses:[[{x:0,y:0}]]})},close(){closed=true;}}));
  assert.equal(bad.available,false);
  assert.equal(closed,true);
});

test('当前环境尝试真实 GPU 布局，无法使用时返回原因',async()=>{
  const result=await probeGPU();
  if(result.available)assert.equal(result.evaluations,2);
  else assert.ok(result.fallbackReason);
});
