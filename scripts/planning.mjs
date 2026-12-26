import * as E from './engine.mjs';

export const registry = E.createRegistryContract();
export const revision = '46b0491749740b232f9bc352a1990c6135a6c1b1';
export const label = def => E.resolveRegistryDisplayName(def,'zh-CN');
export const itemName = id => label(registry.queries.findItemDefinition(id));
export const definition = e => registry.queries.findEntityDefinition(e.definitionId);
export const rect = entity => E.resolveEntityGridRect({entity, definition:definition(entity)});
export const round = x => Math.round(x * 1e4) / 1e4;
export const flow = ({itemId,perMinute}) => ({itemId,name:itemName(itemId),perMinute:round(perMinute)});
export function requireThat(test, message) { if (!test) throw new Error(message); }

const items = registry.itemDefinitions.map(d=>({id:d.id,name:label(d),en:E.resolveRegistryDisplayName(d,'en-US')}));
export const bases = registry.baseDefinitions.filter(b=>!b.isDraft && ['武陵','四号谷地'].includes(b.tag) && b.id!=='wuling_agricultural_land');
export function lookup(term='') {
  const q=term.trim().toLowerCase();
  const same=items.filter(it=>Object.values(it).some(s=>s.toLowerCase()===q));
  return same.length?same:items.filter(it=>Object.values(it).some(s=>s.toLowerCase().includes(q)));
}
export function itemId(key) {
  requireThat(typeof key === 'string' && key.trim(), '请提供物品名或 ID');
  const match=items.filter(it=>Object.values(it).some(s=>s.toLowerCase()===key.trim().toLowerCase()));
  requireThat(match.length===1, '物品未唯一匹配 '+key+'，请用 find 查找完整名称或 ID。'+lookup(key).slice(0,6).map(x=>x.name+' '+x.id).join('、'));
  return match[0].id;
}
function list(values, key) {
  requireThat(Array.isArray(values),key+' 须为物品数组');
  const ids = values.map(itemId);
  requireThat(new Set(ids).size===ids.length,key+' 中有重复物品');
  return ids;
}
function fields(obj, keys) {
  requireThat(obj && typeof obj==='object' && !Array.isArray(obj),'参数须为对象');
  for (const k of Object.keys(obj)) requireThat(keys.includes(k),'未识别参数 '+k);
}
const choices = {
  solidSupply:['warehouse','external'], fluidSupply:['conduit','external'],
  solidOutput:['stash','warehouse','auto'], byproducts:['output','destroy'],
  plantStartup:['preload','warehouse'], converterStartup:['reject','manual','tank'],
  warehousePortPlacement:['continuous','any','full-side']
};
function baseFor(key) {
  const match=bases.filter(b=>[b.id,b.tag+b.name,b.name,...(b.id.endsWith('_protocol_core')?[b.tag]:[])].includes(key));
  requireThat(match.length===1,'基地未唯一匹配 '+key+'，请用 bases 查看可选基地');
  return match[0];
}

const conduitNames = {
  单口暗管:'udpipe_unloader_1', 双口暗管:'udpipe_unloader_2',
  单口暗管出口:'udpipe_unloader_1', 双口暗管出口:'udpipe_unloader_2',
  单口暗管入口:'udpipe_loader_1', 双口暗管入口:'udpipe_loader_2'
};

export function exactCounts(input={}) {
  requireThat(input && typeof input==='object' && !Array.isArray(input),'exactCounts 须为对象');
  const result={};
  for(const [name,n] of Object.entries(input)){
    const match=registry.entityDefinitions.filter(d=>d.id===name || label(d)===name || conduitNames[name]===d.id);
    requireThat(match.length>0,'未知设备 '+name);
    // 同名设备按整类统计。直接提供 ID 时只限制该变体。
    const id=match.length===1?match[0].id:name;
    requireThat(Number.isSafeInteger(n) && n>=0 && n<=4900 && !Object.hasOwn(result,id),'设备数量无效或重复 '+name);
    result[id]=n;
  }
  return result;
}

export function checkCounts(expected,entities) {
  if(!expected || !Object.keys(expected).length) return;
  const counts=new Map();
  for(const e of entities) counts.set(e.definitionId,(counts.get(e.definitionId)??0)+1);
  for(const [id,n] of Object.entries(expected)){
    const actual=registry.queries.findEntityDefinition(id)?counts.get(id)??0:
      registry.entityDefinitions.reduce((sum,d)=>sum+(label(d)===id?counts.get(d.id)??0:0),0);
    requireThat(actual===n,id+' 数量应为 '+n+'，实际 '+actual);
  }
}

export function prepare(spec) {
  fields(spec,['name','targets','base','external','onlyInputs','maxSize','maxPower','maxDevices','reservedDevices','objective','options','attempts','evaluations','start','seconds','observe','recipes','exactCounts','workers','mode','gpu','library','lns','cpSat','cycleSkip','screen']);
  requireThat(spec.screen===undefined||typeof spec.screen==='boolean','screen 须为布尔值');
  const expected=exactCounts(spec.exactCounts);
  requireThat(spec.workers===undefined || Number.isInteger(spec.workers) && spec.workers>=1 && spec.workers<=16,'workers 需要 1 到 16 的整数');
  requireThat(spec.mode===undefined || ['auto','first','compact'].includes(spec.mode),'mode 可选 auto / first / compact');
  for(const field of ['gpu','lns','cpSat'])
    requireThat(spec[field]===undefined || ['auto','on','off'].includes(spec[field]),field+' 可选 auto / on / off');
  requireThat(spec.cycleSkip===undefined || typeof spec.cycleSkip==='boolean','cycleSkip 须为布尔值');
  requireThat(spec.library===undefined || spec.library===false || typeof spec.library==='string' && spec.library.trim(),'library 须为模块目录或 false');
  const {targets,external=[],options={},recipes={}}=spec;
  requireThat(targets && typeof targets==='object' && !Array.isArray(targets) && Object.keys(targets).length,'targets 需要填写产物及每分钟产量');
  const outs=Object.entries(targets).map(([key,perMinute],i)=>{
    requireThat(Number.isFinite(perMinute) && perMinute>0,'目标产量须为正数');
    return {id:'goal'+i,itemId:itemId(key),perMinute};
  });
  const ids=list(external,'external');
  const allowed=spec.onlyInputs===undefined?null:list(spec.onlyInputs,'onlyInputs');
  requireThat(new Set(outs.map(x=>x.itemId)).size===outs.length,'同一目标重复指定');
  requireThat(!outs.some(x=>ids.includes(x.itemId)),'目标产物不能作为外供输入');
  fields(options,Object.keys(choices));
  for (const [k,v] of Object.entries(options)) requireThat(choices[k].includes(v),k+' 可选 '+choices[k].join(' / '));
  const size=spec.maxSize??[70,70];
  requireThat(Array.isArray(size) && size.length===2 && size.every(x=>Number.isSafeInteger(x)&&x>0&&x<=80),'maxSize 需要 [宽,高]，各为 1 到 80 的整数');
  for (const k of ['attempts','evaluations','seconds','observe','start'])
    if (spec[k]!==undefined) requireThat(Number.isSafeInteger(spec[k]) && spec[k]>=(k==='start'?0:1),'无效的 '+k);
  for(const k of ['maxDevices','reservedDevices'])if(spec[k]!==undefined)requireThat(Number.isSafeInteger(spec[k])&&spec[k]>=0,k+' 须为非负整数');
  if(spec.objective!==undefined)requireThat(['area','devices','build'].includes(spec.objective),'无效的 objective');
  if (spec.maxPower!==undefined) requireThat(Number.isFinite(spec.maxPower)&&spec.maxPower>=0,'maxPower 须为非负数');
  const name=spec.name??outs.map(t=>itemName(t.itemId)+' '+t.perMinute+'/min').join(' + ');
  requireThat(typeof name==='string' && name.trim(),'蓝图名不能为空');
  fields(recipes,Object.keys(recipes));
  const recipeChoices=Object.fromEntries(Object.entries(recipes).map(([k,v])=>{
    const id=itemId(k);
    requireThat(registry.queries.findRecipeDefinition(v)?.outputs.some(o=>o.itemId===id),'无效配方 '+v+' / '+k);
    return [id,'recipe:'+v];
  }));
  let base=baseFor(spec.base??'四号谷地');
  const request=E.readPlanningInput(registry,{
    name,sourceBaseId:base.id,targets:outs,recipeChoices,
    // 上游表单的无限供应条目也需要非零数值。用真实配平量和探针读数报告耗量。
    supplies:ids.map((itemId,i)=>({id:'supply'+i,itemId,perMinute:1,isInfinite:true})),
    options:{...options,evaluationsPerRound:spec.evaluations??5000}
  });
  for (const v of Object.values(recipeChoices)) requireThat(request.plan.recipes.some(x=>'recipe:'+x.recipeId===v),'指定配方未生效 '+v);
  const network=E.createProductionNetwork(registry,request);
  requireThat(network.nodes.length,'没有可规划的加工设备。采集资源请作为外部输入');
  const balance=new Map();
  let area=0;
  const adjust=(f,sign)=>balance.set(f.itemId,(balance.get(f.itemId)??0)+sign*f.perMinute);
  const steps=network.nodes.map(n=>{
    const {width,height}=n.definition.footprint;
    area+=width*height;
    n.inputs.forEach(f=>adjust(f,1)); n.outputs.forEach(f=>adjust(f,-1));
    return {machine:label(n.definition),recipe:n.recipe?.id,inputs:n.inputs.map(flow),outputs:n.outputs.map(flow)};
  });
  const net=[...balance].filter(([,v])=>v>1e-6).map(([itemId,perMinute])=>flow({itemId,perMinute}));
  // 环境设备取决于实际覆盖范围，单独列每台消耗，不能混入确定的加工净耗。
  const gases=new Set(network.nodes.flatMap(n=>n.recipe?.requiredEnvironmentAnyOf??[]));
  const environment=registry.recipeDefinitions
    .filter(rc=>rc.environmentOutput && gases.has(rc.environmentOutput.itemId))
    .map(rc=>({machine:label(registry.queries.findEntityDefinition(rc.machineId)),recipe:rc.id,
      perDevice:rc.inputs.map(f=>flow({itemId:f.itemId,perMinute:60*f.amount/rc.durationSeconds}))}));
  const incompatible=b=>network.nodes.find(n=>n.definition.placementWhitelist && !n.definition.placementWhitelist.some(a=>a.baseId===b.id));
  if (spec.base===undefined && (incompatible(base)||net.some(f=>E.itemLogisticsKind(registry,f.itemId)==='pipe'))) base=baseFor('武陵');
  requireThat(size.every(x=>x<=70)||base.id==='wuling_protocol_core','仅武陵主城支持大于 70 的 maxSize');
  request.plan.sourceBaseId=base.id;
  const blocked=incompatible(base);
  if (blocked) throw new Error(base.tag+base.name+' 不支持 '+label(blocked.definition)+'，请检查地区或指定外供');
  if(spec.evaluations===undefined) request.options.evaluationsPerRound=area>=250?50000:area>=90?12000:5000;
  requireThat(area<=size[0]*size[1], '加工设备至少占 '+area+' 格，已超过尺寸上限');
  // 仅使用不可低于的下界。反应池等存在可替代/合并设备的路径，不能据此锁定所有台数。
  const equipment=network.nodes.map(n=>n.definition.id);
  let lowerArea=0,lowerPower=0;
  for(const [id,count] of Object.entries(expected)){
    const d=registry.queries.findEntityDefinition(id);
    if(!d){
      const variants=registry.entityDefinitions.filter(x=>label(x)===id);
      const fixed=variants.filter(x=>Object.hasOwn(expected,x.id));
      const total=fixed.reduce((sum,x)=>sum+expected[x.id],0);
      requireThat(total<=count && (fixed.length<variants.length||total===count),id+' 的总数和变体数量冲突');
      continue;
    }
    if(!count)continue;
    if(d.placementWhitelist)requireThat(d.placementWhitelist.some(a=>a.baseId===base.id),'指定基地不可放置 '+id);
    lowerPower+=count*d.powerDemand;
    if(!registry.queries.isBeltFamily(id) && !registry.queries.isPipeFamily(id))
      lowerArea+=count*d.footprint.width*d.footprint.height;
  }
  requireThat(lowerPower<=(spec.maxPower??Infinity),'指定设备的最低用电超过功率上限');
  requireThat(lowerArea<=size[0]*size[1],'指定设备的最低占地超过尺寸上限');
  const ovens=equipment.filter(id=>id==='xiranite_oven_1').length;
  if(ovens && expected.xiranite_oven_1!==undefined)
    requireThat(expected.xiranite_oven_1===ovens,'当前配方规划需要 '+ovens+' 台天有洪炉，数量约束不匹配');
  if(ovens && request.plan.recipes.some(rc=>rc.recipeId==='xiranite_oven_xiranite_powder_2')
      && request.options.fluidSupply==='conduit' && !network.nodes.some(n=>n.outputs.some(o=>o.itemId==='item_gas_inert'))){
    const flowLimit=E.transportCapacity('pipe');
    const supply=net.find(x=>x.itemId==='item_liquid_water')?.perMinute??0;
    const singles=expected.udpipe_unloader_1,doubles=expected.udpipe_unloader_2;
    if(singles!==undefined && doubles!==undefined && supply>0){
      // 惰气独占一台，优先从单口数量中扣除。双口不能同时输送两种物料。
      const available=singles>0?singles-1+doubles*2:Math.max(0,doubles-1)*2;
      requireThat(available*flowLimit>=supply,'暗管出口数量不足，需分别供应惰气及每分钟 '+supply+' 清水');
    }
  }
  return {spec,request,base,allowed,area,net,environment,steps,size,expected,equipment};
}

export function outlineFor(p,index,best) {
  const [maxW,maxH]=p.size;
  const options=p.request.options;
  const belts=flows=>flows.reduce((sum,f)=>sum+(E.itemLogisticsKind(registry,f.itemId)==='belt'?Math.ceil(f.perMinute/30):0),0);
  const inputs=options.solidSupply==='warehouse'?belts(p.net):0;
  const outputs=options.solidOutput==='warehouse'?belts(p.request.plan.targets):0;
  const minW=Math.max(3,3*(inputs+outputs));
  if(index===0 && p.spec.maxSize && maxW*maxH<Math.max(120,4*p.area)) return {width:maxW,height:maxH};
  const pass=index%6;
  // 估算普通暗管本体的空间，避免液体工序最初几轮挤掉必要管路。只作选框启发，不剪枝。
  const pipes=options.fluidSupply==='conduit'?p.net.reduce((sum,f)=>{
    if(E.itemLogisticsKind(registry,f.itemId)!=='pipe')return sum;
    const ports=Math.ceil(f.perMinute/E.transportCapacity('pipe'));
    return sum+Math.floor(ports/2)*15+(ports%2)*9;
  },0):0;
  const waste=options.byproducts==='output'?p.request.plan.byproductItemIds
    .filter(id=>E.itemLogisticsKind(registry,id)==='pipe').length*9:0;
  const estimate=p.area+inputs*3+outputs*3+(outputs?0:9*p.request.plan.targets.length)+4+pipes+waste;
  const scale=p.area>=250?[3.3,2.95,3.8,2.5,4.2,3.5]:p.area<90?[1.65,1.3,2,1.5,2.4,3]:[2.2,2.7,1.85,3.2,2.4,3.6];
  const area=best?best.area*[.86,.75,.93,.8,.97,.68][pass]:estimate*scale[pass];
  const shape=[p.area>=250?1.19:1,1.35,1.12,1.6,.89,1.23][pass];
  const width=Math.min(maxW,Math.max(minW,Math.ceil(area/maxH),Math.round(Math.sqrt(area*shape))));
  return {width,height:Math.min(maxH,Math.max(4,Math.ceil(area/width)))};
}

