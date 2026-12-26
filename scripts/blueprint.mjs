#!/usr/bin/env node
import {mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {registry,revision,lookup,bases,prepare,requireThat,label,flow} from './planning.mjs';
import {verifyAll,decode,exchange} from './verify.mjs';
import {render} from './layout.mjs';
import {search} from './search.mjs';
import {balanceBranches} from './branch.mjs';
import {libraryFor} from './library.mjs';

import {read} from './design-state.mjs';
import {compact} from './compact.mjs';
const full=process.argv.includes('--full');
function print(o){
  if(o.pass===false)process.exitCode=1;
  console.log(full?JSON.stringify(o,null,2):JSON.stringify(compact(command,o)));
}
const usage=`node blueprint.mjs doctor [--full]\nnode blueprint.mjs find [物品关键词]
node blueprint.mjs bases
node blueprint.mjs plan spec.json
node blueprint.mjs trim grid.json或已有成果 新目录 [选项.json]
node blueprint.mjs feasibility 源蓝图或几何规格.json 输出目录 [选项.json]
node blueprint.mjs geometry-check 成果目录
node blueprint.mjs width 几何目录
node blueprint.mjs route 几何目录 输出目录 [选项.json]
node blueprint.mjs grid-check 规格.json 新目录
node blueprint.mjs joint 布线目录 新目录 [选项.json]
node blueprint.mjs route-check 布线目录
node blueprint.mjs make spec.json 输出目录
node blueprint.mjs make 物品名 每分钟产量 输出目录
node blueprint.mjs refine 已有成果目录 新输出目录 [追加轮数]
node blueprint.mjs check 成果目录
node blueprint.mjs edit 会话.json [操作.json | JSON | -]
node blueprint.mjs share 成果目录 [回读文件]
node blueprint.mjs auto 来源 新输出目录 [选项.json]
node blueprint.mjs modules [关键词] [模块目录]
node blueprint.mjs region make rebuild|规格.json 新输出目录
node blueprint.mjs region check 成果目录
node blueprint.mjs region query 成果目录 [JSON]
默认简报，追加 --full 查看完整输出`;

function brief(stats,game,dir) {
  return {directory:resolve(dir),base:stats.base,cost:stats.cost,size:stats.size,powerKW:stats.powerKW,targets:stats.targets,
    inputs:stats.inputs,streams:stats.streams,counts:stats.counts,byproducts:stats.ports.filter(q=>q.role==='byproduct'),startup:stats.startup,
    bus:stats.bus,connections:stats.connections,warmup:stats.warmup,observed:stats.observed,
    cycleSkip:stats.cycleSkip,powerMode:stats.powerMode,exchange:game.summary};
}
async function make(spec,dir,previous) {
  requireThat(dir,'缺少输出目录');
  const files=['blueprint.json','game.akeblueprint.json','report.json','replay.json','layout.html'];
  const conflict=files.find(name=>existsSync(join(dir,name)));
  requireThat(!conflict,'输出目录已有 '+conflict+'，请为新方案指定其他目录');
  const begin=performance.now();
  const p=prepare(spec);
  const library=libraryFor(p,dir);
  const best=await search(p,previous,library);
  best.game??=await exchange(best.b,p,best.context);
  const {saved,context,b,stats,variant,outline,game,changes}=await balanceBranches(best,p);
  best.search.verifiedExportMs=Math.round(performance.now()-begin);
  const report={revision,spec,variant,outline,changes,search:best.search,...stats,exchange:game.summary,issues:game.issues};
  const page=render(b,report,context);
  mkdirSync(dir,{recursive:true});
  const save=(file,data)=>writeFileSync(join(dir,file),typeof data==='string'?data:JSON.stringify(data,null,2)+'\n');
  save('blueprint.json',saved.endsWith('\n')?saved:saved+'\n');
  // 保存 EDA 搜索态供下轮压缩。后处理改动过线路时只保留成图，避免复用过时路由。
  save('replay.json',{revision,spec,context,nextStart:best.search.nextStart,seed:changes?undefined:best.seed,
    moduleKey:library?.key,changes});
  if(game.blueprint) save('game.akeblueprint.json',game.blueprint);
  save('report.json',report);
  save('layout.html',page);
  if(library && (game.summary.simulated||game.summary.supplement?.passed)){
    try {library.record(variant,context.size,b.entityOrder.length);}
    catch(e){console.error('已保存蓝图，模块索引写入失败',e.message);}
  }
  print({...brief(stats,game,dir),search:best.search});
}
function loadResult(dir) {
  requireThat(dir,'缺少成果目录');
  const replay=read(join(dir,'replay.json'));
  requireThat(replay.revision===revision,'回放与当前引擎版本不一致');
  const saved=readFileSync(join(dir,'blueprint.json'),'utf8');
  return {...replay,saved,b:decode(saved)};
}
async function refine(dir,out,rounds) {
  const result=loadResult(dir);
  if(result.design||Object.keys(result.context.locks??{}).length){
    const {refineDesign}=await import('./design.mjs');
    return print(await refineDesign(dir,out,rounds));
  }
  const {spec,context,saved,b,seed,nextStart,changes}=result;
  const [width,height]=context.size;
  const attemptCount=rounds===undefined?spec.attempts:Number(rounds);
  await make({...spec,mode:'compact',start:nextStart??spec.start??0,attempts:attemptCount},out,
    {method:'previous',context,saved,seed,changes,outline:{width,height},count:b.entityOrder.length});
}
async function check(dir) {
  const {spec,context,b,design}=loadResult(dir);
  if(design){
    const {open,validate}=await import('./design-state.mjs');
    const {measure,noRegression}=await import('./design-analysis.mjs');
    const s=open({source:dir});
    validate(s);
    const result=await measure(s);
    requireThat(result.pass,'编辑图的约束或仿真复验失败');
    if(s.baseline){const error=noRegression(s.baseline,result);requireThat(!error,error);}
  }
  const p=prepare(spec);
  const {stats,game}=await verifyAll(b,p,context);
  const file=join(dir,'game.akeblueprint.json');
  if(game.blueprint || existsSync(file))
    requireThat(existsSync(file) && JSON.stringify(read(file))===JSON.stringify(game.blueprint),'交换文件与当前蓝图不符');
  print(brief(stats,game,dir));
}

const [command,...args]=process.argv.slice(2).filter(t=>t!=='--full');
try {
  if(command==='doctor'){
    const {doctor}=await import('./doctor.mjs');
    print(await doctor());
  }else if(['width','route','route-check'].includes(command)){
    const {routeCommand}=await import('./native-route.mjs');
    print(await routeCommand(command,...args));
  }else if(command==='feasibility'||command==='geometry-check'){
    const {feasibility,checkGeometry}=await import('./native.mjs');
    print(command==='feasibility'?await feasibility(...args):checkGeometry(args[0]));
  }else if(command==='trim'){
    const {trim}=await import('./trim.mjs');print(await trim(...args));
  }else if(command==='auto'){
    const {automate}=await import('./design.mjs');
    print(await automate(...args));
  }else if(command==='grid-check'){
    const {gridCheck}=await import('./grid-check.mjs');print(await gridCheck(...args));
  }else if(command==='joint'){
    const {jointCommand}=await import('./joint.mjs');print(await jointCommand(...args));
  }else if(command==='region'){
    const {regionCommand}=await import('./region.mjs');
    print(await regionCommand(...args));
  }else if(command==='modules'){
    const {listParts}=await import('./parts.mjs');
    print(listParts(args[1],args[0]));
  }else if(command==='edit'){
    const {edit}=await import('./design.mjs');
    print(await edit(...args));
  }else if(command==='share'){
    const {share}=await import('./design-share.mjs');
    const {open}=await import('./design-state.mjs');
    const {b}=open({source:args[0]});
    print(share(b,{readback:args[1]}));
  }else if(command==='find') {
    const matches=lookup(args.join(' '));
    if(matches.length===1) {
      const {id}=matches[0];
      const recipes=registry.recipeDefinitions.filter(rc=>rc.outputs.some(o=>o.itemId===id))
        .map(rc=>({id:rc.id,device:label(registry.queries.findEntityDefinition(rc.machineId)??{id:rc.machineId,nameKey:''}),seconds:rc.durationSeconds,
          inputs:rc.inputs.map(({itemId,amount})=>({itemId,amount,name:label(registry.queries.findItemDefinition(itemId)??{id:itemId,nameKey:''})})),
          amount:rc.outputs.find(o=>o.itemId===id).amount}));
      matches[0]={...matches[0],recipes};
    }
    print(matches);
  } else if(command==='bases') print(bases.map(b=>({id:b.id,name:b.tag+b.name})));
  else if(command==='plan') {
    const p=prepare(read(args[0]));
    print({base:p.base.tag+p.base.name,targets:p.request.plan.targets.map(flow),netInputs:p.net,environment:p.environment,
      steps:p.steps,exactCounts:p.expected,options:p.request.options});
  } else if(command==='make' && args.length===2) await make(read(args[0]),args[1]);
  else if(command==='make' && args.length===3) await make({targets:{[args[0]]:Number(args[1])}},args[2]);
  else if(command==='refine' && [2,3].includes(args.length)) await refine(...args);
  else if(command==='check') await check(args[0]);
  else if(!command || command==='--help') console.log(usage);
  else throw new Error(usage);
} catch(e) {
  if(!full||['edit','share','auto','region'].includes(command))print({ok:false,index:e.index,op:e.op,id:e.id,error:e.message,committed:false});
  if(process.env.END_FIELD_DEBUG||full&&!['edit','share','auto','region'].includes(command))console.error(process.env.END_FIELD_DEBUG?e.stack:e.message);
  process.exitCode=1;
}

