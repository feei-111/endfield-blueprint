import {randomUUID} from 'node:crypto';
import * as E from './engine.mjs';
import {registry as r,definition,rect,checkCounts,flow} from './planning.mjs';
import {Router} from './routing.mjs';
import {solidTrees} from './solid-trees.mjs';

const rate=(itemId,perMinute)=>flow({itemId,perMinute});
const supplySlot='storageSlotGroups[0].slots[0].';
const water='item_liquid_water',inert='item_gas_inert';
const turn=(e,width,height,angle)=>{
  const t=rect(e);
  if(angle===90)e.position={x:height-t.y-t.height,y:t.x};
  if(angle===180)e.position={x:width-t.x-t.width,y:height-t.y-t.height};
  e.rotation=(e.rotation+angle)%360;
};

// 模块只约束设备的相对位置。依照当前配方重建进料、回流、测点与物流。
export class Assembly {
  constructor(p,size) {
    this.plan=p;
    this.size=size;
    this.machines=[];
    this.nodes=[];
    this.links=[];
    this.external=[];
    this.initial=[];
    this.belts=[];
  }
  add(id,definitionId,x,y,rotation,role,step={}) {
    const e={id,definitionId,position:{x,y},rotation,config:{},tags:[]};
    const {inputs=[],outputs=[],recipe=null}=step;
    this.nodes.push({entity:{id},recipeId:recipe,purpose:role,inputs,outputs});
    this.machines.push(e);
    if(role==='supply'){
      const itemId=outputs[0].itemId;
      const group=definition(e).storageSlotGroups[0],slot=group.slots[0];
      const link=r.queries.buildWarehouseSlotLinkForEntity({entityId:id,storageSlotGroupId:group.id,slotId:slot.id,itemId});
      this.links.push({...link,id:'supply-'+id});
      e.config[supplySlot+'ignoreStock']=true;
      if(definitionId==='unloader_1'){
        e.config[supplySlot+'lock']=itemId;
        this.initial.push({entityId:id,storageGroupId:group.id,slotId:slot.id,itemType:itemId,count:1,ignoreStock:true});
      }
    }
    if(role==='product')e.config.channelRecipes={warehouse_submit:'r_warehouse_submit'};
    if(definitionId==='seedcol_1'){
      e.config[supplySlot+'initialItemType']=inputs[0].itemId;
      e.config[supplySlot+'initialCount']=definition(e).storageSlotGroups[0].slots[0].capacity;
    }
    return e;
  }
  process(id,step,x,y,rotation){
    return this.add(id,r.queries.findRecipeDefinition(step.recipe).machineId,x,y,rotation,'production',step);
  }
  finish(method,router,rotate=0) {
    const entities=[...this.machines,...router.logistics()];
    if(rotate)for(const e of entities)turn(e,...this.size,rotate);
    const [width,height]=rotate===90?[...this.size].reverse():this.size;
    const p=this.plan;
    if(width>p.size[0]||height>p.size[1])return;
    checkCounts(p.expected,entities);
    const supplies=this.nodes.filter(n=>n.purpose==='supply'),products=this.nodes.filter(n=>n.purpose==='product');
    const isCycle=this.machines.some(e=>e.definitionId==='seedcol_1');
    const hasBus=this.machines.some(e=>e.definitionId==='unloader_1');
    if(hasBus&&p.base.tag==='武陵'){
      const count=Math.ceil(width/8);
      for(let i=0;i<count;i++)this.external.push({id:'bus'+i,definitionId:'log_hongs_bus',
        position:{x:i*8,y:height},rotation:90,config:{},tags:[]});
      this.external.push({id:'bus-source',definitionId:'log_hongs_bus_source',position:{x:count*8,y:height},rotation:0,config:{},tags:[]});
    }
    const instructions=hasBus?(p.base.tag==='四号谷地'?'上侧贴合基地内置存取线':'请在包围盒外下侧自行放置'):'无需接入，协议储存箱自动入仓';
    const description=['范围：'+width+' × '+height,'存取线：'+instructions,'供电：接入外部电网'];
    if(isCycle){
      const crop=this.nodes.find(n=>n.entity.id==='seed0').inputs[0].name;
      description.push('双口暗管供清水，单口暗管供惰气。每台采种机预置 50 个'+crop+'。');
    }
    const now=new Date().toISOString();
    const b={schemaVersion:7,blueprintId:randomUUID(),version:'',name:p.request.plan.name,description:description.join('\n'),
      baseId:p.base.id,initialGridPoint:{x:0,y:0},entityOrder:entities.map(e=>e.id),
      entities:Object.fromEntries(entities.map(e=>[e.id,e])),slotLinks:this.links,regions:[],createdAt:now,updatedAt:now};
    const probes=p.request.plan.targets.map(({itemId})=>({id:itemId,itemId,direction:'input',
      entityIds:products.filter(n=>n.inputs[0].itemId===itemId).map(n=>n.entity.id)}));
    const boundaries=[];
    for(const node of [...supplies,...products]){
      const input=node.purpose==='supply',id='boundary:'+node.entity.id;
      const f=(input?node.outputs:node.inputs)[0],entityId=node.entity.id;
      boundaries.push({id,entityId,role:node.purpose,...f});
      probes.push({id,itemId:f.itemId,direction:input?'output':'input',entityIds:[entityId]});
      if(!input)probes.push({id:'stash-submit:'+entityId,entityIds:[entityId],itemId:f.itemId,direction:'output'});
    }
    for(const n of this.nodes.filter(n=>n.entity.id.startsWith('oven')))
      probes.push({id:'oven:'+n.entity.id,entityIds:[n.entity.id],itemId:n.outputs[0].itemId,direction:'output'});
    const run={engine:{kind:'factorio-dense',ticksPerSecond:2},collectAnalysis:true,
      scene:{externalEntities:this.external,externalSlotLinks:[],initialSlots:this.initial,scheduledSlots:[],powerMode:'infinite'},
      probes,warmupSeconds:isCycle?450:180,observationSeconds:Math.max(120,p.spec.observe??(isCycle?3600:300)),
      inventorySampleCount:9,maxWallTimeMs:120000,activeActivityIds:[]};
    const context={run,boundaries,nodes:this.nodes,connections:[],size:[width,height],supplyAudit:{operatingLimits:[]}};
    return {saved:E.serializeBlueprintDocumentForTransfer(b),context,method,variant:0,wires:[],outline:{width,height},count:entities.length};
  }
}

// 输入与输出都只占一条带的两级链。按物流关系配对，支持多个目标和重复链。
function chains(p) {
  const {solidSupply,warehousePortPlacement}=p.request.options;
  if(solidSupply!=='warehouse'||warehousePortPlacement==='full-side'||p.steps.length%2)return;
  const steps=[...p.steps],lanes=[];
  const capacity=E.transportCapacity('belt');
  for(const step of steps){
    const recipe=r.queries.findRecipeDefinition(step.recipe),d=r.queries.findEntityDefinition(recipe.machineId);
    if(d.footprint.width!==3||d.footprint.height!==3||step.inputs.length!==1||step.outputs.length!==1||
       recipe.requiredEnvironmentAnyOf?.length||[...step.inputs,...step.outputs].some(f=>
         E.itemLogisticsKind(r,f.itemId)!=='belt'||f.perMinute>capacity+1e-6))return;
  }
  for(const target of p.request.plan.targets){
    const end=steps.filter(n=>n.outputs[0].itemId===target.itemId);
    if(!end.length)return;
    for(const b of end){
      steps.splice(steps.indexOf(b),1);
      const a=steps.find(n=>n.outputs[0].itemId===b.inputs[0].itemId &&
        Math.abs(n.outputs[0].perMinute-b.inputs[0].perMinute)<1e-6 &&
        p.net.some(f=>f.itemId===n.inputs[0].itemId));
      if(!a)return;
      steps.splice(steps.indexOf(a),1);
      lanes.push([a,b]);
    }
  }
  if(steps.length || !lanes.length || lanes.length>2)return;
  const w=lanes.length*6;
  if(w>p.size[0]||p.size[1]<8)return;
  const a=new Assembly(p,[w,8]);
  lanes.forEach(([first,last],i)=>{
    // 对称拼接，取货口向中间靠拢，共用供电桩。
    const offset=lanes.length===2&&i===0?3:i*6,mirrored=offset===3;
    a.add('in'+i,'unloader_1',offset,0,0,'supply',{outputs:first.inputs});
    a.process('a'+i,first,offset,2,0);
    a.process('b'+i,last,mirrored?1:offset+2,5,mirrored?90:270);
    a.add('box'+i,'storager_1',mirrored?0:offset+3,2,180,'product',{inputs:last.outputs});
    a.belts.push(['in'+i,'a'+i],['a'+i,'b'+i],['b'+i,'box'+i]);
  });
  a.add('power','power_diffuser_1',lanes.length===2?5:0,6,0,'power');
  const grid=new Router(a.size,a.machines);
  if(!a.belts.every(([src,dst])=>grid.wire(src,dst)))return;
  return a.finish('paired-chains',grid,p.base.tag==='武陵'?180:0);
}

function cycleRoles(p) {
  const {targets}=p.request.plan,opts=p.request.options;
  if(p.base.tag!=='武陵'||opts.fluidSupply!=='conduit'||opts.plantStartup!=='preload'||targets.length!==1 ||
     p.allowed && !(p.allowed.includes(water)&&p.allowed.includes(inert)))return;
  const groups=Object.groupBy(p.steps,(_,i)=>p.equipment[i]);
  const {xiranite_oven_1:ovens,planter_1_liquid:plants,seedcol_1:seeds,furnance_1:furnaces}=groups;
  if(!ovens||!plants||!seeds||!furnaces||Object.keys(groups).length!==4)return;
  const units=ovens.length/4;
  if(!Number.isInteger(units)||units<1||units>8||plants.length!==2*units||
     seeds.length!==plants.length||furnaces.length!==plants.length)return;
  const has=(arr,id,amount)=>arr.some(f=>f.itemId===id&&Math.abs(f.perMinute-amount)<1e-6);
  const crop=seeds[0].inputs[0].itemId,seed=seeds[0].outputs[0].itemId;
  if(!ovens.every(o=>has(o.inputs,water,30)&&has(o.inputs,'item_carbon_mtl',30)&&has(o.outputs,targets[0].itemId,30))
    ||!seeds.every(s=>has(s.inputs,crop,30)&&has(s.outputs,seed,30))
    ||!plants.every(s=>has(s.inputs,seed,30)&&has(s.inputs,water,30)&&has(s.outputs,crop,60))
    ||!furnaces.every(s=>has(s.inputs,crop,30)&&has(s.outputs,'item_carbon_mtl',60)))return;
  return {ovens,plants,seeds,furnaces,units};
}

// 气体散布机的覆盖范围内放两组双炉，复用相对摆位，所有线路重新搜索。
function furnaceGroup(a,roles,index,x,y) {
  const {plants,seeds,furnaces,ovens}=roles;
  const suffix=String(index),w='water'+suffix,g='gas'+suffix,d='diffuser'+suffix;
  const diffuser=r.recipeDefinitions.find(rc=>rc.machineId==='vaporizer_1'&&rc.environmentOutput?.itemId===inert);
  const gasRate=60*diffuser.inputs[0].amount/diffuser.durationSeconds;
  const wet=[],pairs=[];
  for(let i=0;i<2;i++){
    const j=index*2+i;
    const seed='seed'+j,plant='plant'+j,f='furnace'+j,box='box'+j,top='oven'+(2*j),bottom='oven'+(2*j+1);
    a.process(top,ovens[2*j],x+(i?15:8),y+1,180);
    a.process(bottom,ovens[2*j+1],x+(i?14:8),y+9,0);
    a.process(f,furnaces[j],x+(i?17:9),y+6,i?90:270);
    a.process(seed,seeds[j],x+(i?22:1),y,i?270:90);
    a.process(plant,plants[j],x+(i?22:1),y+(i?6:5),i?90:270);
    a.add(box,'storager_1',x+(i?20:3),y+12,i?270:90,'product',{inputs:[rate(ovens[2*j].outputs[0].itemId,60)]});
    a.add('post'+j,'power_diffuser_1',x+(i?19:7),y+(i?9:7),0,'power');
    pairs.push([[f,top],[f,bottom],[seed,plant],[plant,seed],[plant,f],[top,box],[bottom,box]]);
    wet.push([plant,bottom,top]);
  }
  a.add(d,diffuser.machineId,x+13,y+6,90,'environment',{inputs:[rate(inert,gasRate)],recipe:diffuser.id});
  a.add(g,'udpipe_unloader_1',x,y+11,270,'supply',{outputs:[rate(inert,gasRate)]});
  a.add(w,'udpipe_unloader_2',x+23,y+12,270,'supply',{outputs:[rate(water,180)]});
  return {pairs,wet,w,g,d,gasRate};
}

function connectGroup(grid,group,variant) {
  const {pairs,wet,w,g,d,gasRate}=group;
  const orders=[[0,1,2,3,4,5,6],[0,1,2,4,3,6,5],[2,4,3,1,0,5,6],[5,6,0,1,4,3,2]];
  for(const [side,lines] of pairs.entries()){
    const reverse=!!(variant&(1<<side));
    const order=orders[(variant>>2)%orders.length];
    for(const index of order)if(!grid.wire(...lines[index],reverse))return false;
  }
  const source=grid.get(g,'output','pipe')[0],waterPorts=grid.get(w,'output','pipe').sort((a,b)=>a.cell-b.cell);
  const blocked=[source,...waterPorts].map(s=>s.cell);
  const nozzle=id=>grid.get(id,'input','pipe')[0];
  const order=(variant>>4)&3;
  if(!grid.connect(nozzle(d),source,g,blocked,order))return false;
  // 两条主管各服务三个 30/min 用水端，优先打通最远的用水端。
  const first=[wet[0][0],wet[0][1],wet[1][1]],second=[wet[0][2],wet[1][2],wet[1][0]];
  for(const [side,targets] of [first,second].entries()){
    for(const id of targets)if(!grid.connect(nozzle(id),waterPorts[side],w+':'+side,blocked,order))return false;
  }
  const v=grid.pipe.find((piece,k)=>piece?.group===g&&piece.d===piece.z&&!piece.split&&!grid.belt[k]&&k!==source.cell&&k!==nozzle(d).cell);
  if(!v)return false;
  v.valve={itemId:inert,limit:null,perMinuteLimit:gasRate};
  return true;
}

function cycles(p,check) {
  const roles=cycleRoles(p);
  if(!roles)return;
  for(let cols=1;cols<=roles.units;cols++){
    if(roles.units%cols)continue;
    const size=[28*cols,15*(roles.units/cols)];
    const rotate=size.every((v,i)=>v<=p.size[i])?0:90;
    if(!size.every((v,i)=>v<=p.size[rotate?1-i:i]))continue;
    const a=new Assembly(p,size);
    const groups=Array.from({length:roles.units},(_,i)=>furnaceGroup(a,roles,i,(i%cols)*28,Math.floor(i/cols)*15));
    for(let variant=0;variant<64;variant++){
      check();
      const grid=new Router(a.size,a.machines);
      if(groups.every(group=>connectGroup(grid,group,variant))){
        const result=a.finish('paired-ovens',grid,rotate);
        if(result)return {...result,variant};
      }
    }
  }
}

export function assemble(p,check=()=>{}) {
  if(p.request.options.solidOutput==='warehouse')return;
  return cycles(p,check)??chains(p)??solidTrees(p,check,(plan,size)=>new Assembly(plan,size));
}
