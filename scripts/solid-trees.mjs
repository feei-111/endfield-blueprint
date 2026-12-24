// 将实际生产图按成品拆成物流树。同形子树共享相对摆位，物品与配方仍取各自的节点。
import * as E from './engine.mjs';
import {registry as r,definition,rect} from './planning.mjs';
import {Router} from './routing.mjs';

const capacity=E.transportCapacity('belt');
const epsilon=1e-4;
const warehouse='unloader_1',box='storager_1',post='power_diffuser_1';

function decompose(p) {
  const {solidSupply,warehousePortPlacement}=p.request.options;
  if(solidSupply!=='warehouse'||warehousePortPlacement==='full-side'||!p.net.length)return;
  const external=new Set(p.net.map(f=>f.itemId));
  const producers=new Map(),needs=[],vertices=[];
  for(const [i,step] of p.steps.entries()){
    const id=p.equipment[i],recipe=r.queries.findRecipeDefinition(step.recipe);
    const {width,height}=r.queries.findEntityDefinition(id).footprint;
    if(!recipe||recipe.machineId!==id||recipe.requiredEnvironmentAnyOf?.length||
       !(width===3&&height===3||width===6&&height===4)||
       !step.inputs.length||step.outputs.length!==1||step.outputs[0].perMinute>capacity+epsilon||
       [...step.inputs,...step.outputs].some(f=>f.perMinute<=0||E.itemLogisticsKind(r,f.itemId)!=='belt'))return;
    const output=step.outputs[0];
    if(external.has(output.itemId))return; // 图内回流和外供混用，交给完整求解器配平。
    const node={step,id,width,height,children:[],amount:output.perMinute};
    vertices.push(node);
    if(!producers.has(output.itemId))producers.set(output.itemId,[]);
    producers.get(output.itemId).push(node);
    for(const f of step.inputs)needs.push({node,f});
  }
  let sources=0;
  // 每条边绑定一条独立带。只接受整条上游输出，不切分余量或隐式增加仓库供料。
  for(const {node,f} of needs.sort((a,b)=>b.f.perMinute-a.f.perMinute)){
    let left=f.perMinute;
    const pool=producers.get(f.itemId);
    while(left>epsilon){
      if(external.has(f.itemId)){
        if(++sources*3>p.size[0])return;
        const amount=Math.min(left,capacity);
        node.children.push({id:warehouse,outputs:[{...f,perMinute:amount}],depth:0,key:'in',children:[]});
        left-=amount;
      }else{
        if(!pool?.length)return;
        const index=pool.findIndex(v=>Math.abs(v.amount-left)<epsilon);
        const child=pool.splice(index<0?0:index,1)[0];
        if(child.amount>left+epsilon)return;
        node.children.push(child);
        left-=child.amount;
      }
    }
    if(!node.children.length||node.children.length>node.width)return;
  }
  const roots=[];
  for(const target of p.request.plan.targets){
    const group=producers.get(target.itemId);
    if(!group?.length||group.reduce((sum,v)=>sum+v.amount,0)+epsilon<target.perMinute)return;
    roots.push(...group);
  }
  // 每步只能归属一个成品树。剩余孤环或副产物不得被省略。
  const ordered=[];
  function visit(v){
    if(!v.step)return;
    for(const child of v.children)visit(child);
    v.depth=1+Math.max(...v.children.map(c=>c.depth));
    v.children.sort((a,b)=>a.depth-b.depth);
    v.key=v.width+'x'+v.height+'('+v.children.map(c=>c.key).join(',')+')';
    ordered.push(v);
  }
  roots.forEach(visit);
  if(ordered.length!==vertices.length)return;
  return {roots,ordered,width:3*sources};
}

// 为每种子树生成一次摆位，按送料顺序复用模板。设备从仓库边向内生长，
// 最后一级可折到相邻列并排放置储存箱。增加一格间隙用于转弯或供电。
function placements(tree,{align,pad,bend,flat}) {
  const shapes=new Map(),entries=new Map();
  for(const v of tree.ordered){
    if(shapes.has(v.key))continue;
    const children=v.children.map(c=>shapes.get(c.key)??{w:3,h:1});
    const w=children.reduce((sum,c)=>sum+c.w,0);
    if(v.width>w)return;
    const tallest=Math.max(...children.map(c=>c.h));
    const last=v.children.at(-1);
    const fold=bend&&v.children.length>=2&&last.depth>=2&&children.at(-1).w===3&&
      children.slice(0,-1).every(c=>c.h<=tallest-4);
    const h=Math.max(...children.map((c,i)=>c.h-Number(fold&&i===children.length-1)));
    const y=h+1+Number(v.depth===pad);
    shapes.set(v.key,{w,h:y+v.height,x:Math.floor((w-v.width)*align),y,fold});
  }
  let offset=0,height=0;
  function place(v,left,fold=false){
    if(!v.step){
      entries.set(v,[left,0,0]);
      return 3;
    }
    const t=shapes.get(v.key);
    let x=left;
    for(const [i,c] of v.children.entries())x+=place(c,x,t.fold&&i===v.children.length-1);
    entries.set(v,fold?[left-1,t.y-1,90]:[left+t.x,t.y,0]);
    return t.w;
  }
  for(const root of tree.roots){
    const t=shapes.get(root.key);
    place(root,offset);
    if(!flat&&t.w>=root.width+3){
      const x=3*Math.round((t.w-root.width)*align/3);
      const right=t.w-x-root.width<3;
      entries.set(root,[offset+x,t.y,0]);
      entries.set(root.step,[offset+(right?x-3:x+root.width),t.h-3,180]);
      height=Math.max(height,t.h+1);
    } else {
      entries.set(root.step,[offset+Math.floor((t.w-3)/2),t.h+1,0]);
      height=Math.max(height,t.h+4);
    }
    offset+=t.w;
  }
  return {entries,size:[offset,height]};
}

// 一支两级加工、一支直接进料的汇合点可横放。后续单输入加工沿下边折返。
function sideFed(tree) {
  if(tree.width!==6||tree.roots.length!==1)return;
  const root=tree.roots[0],tail=[];
  let join=root;
  while(join.children.length===1&&join.width===3){
    tail.unshift(join);
    join=join.children[0];
  }
  if(tail.length>2||join.width!==6||join.children.length!==2)return;
  const [raw,second]=join.children,first=second.children[0];
  if(raw.depth||second.depth!==2||second.width!==3||first?.width!==3)return;
  const entries=new Map([[first.children[0],[0,0,0]],[raw,[3,0,0]]]);
  if(!tail.length){
    entries.set(first,[0,2,0]);
    entries.set(second,[1,5,270]);
    entries.set(join,[5,1,270]);
    entries.set(root.step,[9,1,180]);
    return {entries,size:[12,8]};
  }
  entries.set(first,[1,3,0]);
  entries.set(second,[4,3,180]);
  entries.set(join,[7,2,0]);
  tail.forEach((node,i)=>entries.set(node,[9-4*i,6,90]));
  entries.set(root.step,[0,6,90]);
  return {entries,size:[13,9]};
}

function *variants(tree) {
  const first=tree.roots[0],depth=Math.max(...tree.roots.map(v=>v.depth));
  if(tree.width===3&&depth===1&&first.width===3){
    yield {entries:new Map([[first.children[0],[0,0,0]],[first,[2,1,270]],[first.step,[5,0,180]]]),size:[8,4]};
  }
  const seen=new Set(),side=sideFed(tree),all=side?[side]:[];
  const pads=[0,1,2,depth].filter((x,i,a)=>x<=depth&&a.indexOf(x)===i);
  for(const pad of pads)for(const align of [0,1,.5,1/3])for(const bend of [true,false])for(const flat of [false,true]){
    const layout=placements(tree,{align,pad,bend,flat});
    if(!layout)continue;
    const key=[...layout.entries.values()].join('|');
    if(seen.has(key))continue;
    seen.add(key);
    all.push(layout);
    if(tree.width===3)all.push({...layout,size:[4,layout.size[1]]});
  }
  yield *all.sort((a,b)=>a.size[0]*a.size[1]-b.size[0]*b.size[1]);
}

// 在布线后的空闲格上贪心覆盖。范围参数来自注册表，最终仍由引擎逐台复核。
function power(a,grid){
  const d=r.queries.findEntityDefinition(post),range=d.ranges.find(v=>v.interactionKind==='power').localRect;
  const [w,h]=a.size;
  let targets=a.machines.filter(e=>definition(e).requiresPower).map(rect);
  const free=(x,y)=>{const k=grid.at(x,y);return grid.free[k]&&!grid.belt[k];};
  let count=0;
  while(targets.length){
    let best;
    for(let y=0;y<h-1;y++)for(let x=0;x<w-1;x++){
      if(!free(x,y)||!free(x+1,y)||!free(x,y+1)||!free(x+1,y+1))continue;
      const left=x+range.x,top=y+range.y;
      const missing=targets.filter(t=>t.x+t.width<=left||t.y+t.height<=top||
        t.x>=left+range.width||t.y>=top+range.height);
      if(missing.length<(best?.missing.length??targets.length))best={x,y,missing};
    }
    if(!best)return false;
    const {x,y,missing}=best;
    targets=missing;
    a.add('power'+count++,post,x,y,0,'power');
    for(const i of [x,x+1])for(const j of [y,y+1])grid.free[grid.at(i,j)]=0;
  }
  return a.plan.expected[post]===undefined||a.plan.expected[post]===count;
}

export function solidTrees(p,check,createAssembly){
  const tree=decompose(p);
  if(!tree)return;
  const shapes=new Set(tree.ordered.map(n=>n.key)).size;
  let tries=0;
  for(const {size,entries} of variants(tree)){
    if(size.some((v,i)=>v>p.size[i]))continue;
    check();
    const a=createAssembly(p,size),ids=new Map();
    for(const [node,position] of entries){
      const id='unit'+ids.size;
      ids.set(node,id);
      if(node.id===warehouse)a.add(id,warehouse,...position,'supply',{outputs:node.outputs});
      else if(node.step)a.process(id,node.step,...position);
      else a.add(id,box,...position,'product',{inputs:node.outputs});
    }
    const wires=tree.ordered.flatMap(v=>v.children.map(c=>[ids.get(c),ids.get(v)]));
    for(const root of tree.roots)wires.push([ids.get(root),ids.get(root.step)]);
    for(const reverse of [false,true]){
      tries++;
      const grid=new Router(size,a.machines);
      if(!wires.every(([from,to])=>grid.wire(from,to,reverse,true)))continue;
      if(!power(a,grid))break;
      const result=a.finish('paired-trees',grid,p.base.tag==='武陵'?180:0);
      if(result)return {...result,variant:tries-1,moduleInfo:{roots:tree.roots.length,shapes,
        depth:Math.max(...tree.roots.map(v=>v.depth)),reused:tree.ordered.length-shapes,reusedRoutes:grid.reusedRoutes}};
    }
  }
}
