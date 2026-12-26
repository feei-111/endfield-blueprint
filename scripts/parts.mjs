// Reusable relative placements. Keep the actual ports, recipes and slot links,
// and recompute the logical graph after inserting a part.
import {existsSync,readFileSync,writeFileSync,mkdirSync,readdirSync} from 'node:fs';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {revision,rect,requireThat as assert,definition} from './planning.mjs';
import {values,bounds,inside,region,logistics} from './design-graph.mjs';
const bundled=fileURLToPath(new URL('../references/modules/',import.meta.url));
export function modulePath(name,library){
  assert(typeof name==='string'&&/^[\p{L}\p{N}_-]+$/u.test(name),'模块名只能包含字母、数字、下划线和连字符');
  return join(library??bundled,name+'.json');
}
export function readPart(name,library){
  if(!library&&!existsSync(modulePath(name)))library='.endfield-parts';
  const part=JSON.parse(readFileSync(modulePath(name,library),'utf8'));
  assert(part.format==='endfield-part/1'&&part.revision===revision,'模块版本不兼容');
  return part;
}
export function listParts(library=bundled,term=''){
  const rows=[];
  for(const file of readdirSync(library).sort()){
    if(!file.endsWith('.json'))continue;
    const p=JSON.parse(readFileSync(join(library,file),'utf8'));
    if(p.format!=='endfield-part/1')continue;
    const {name,size,description,recipes,uses,verified}=p;
    if(JSON.stringify([name,description,recipes,uses]).includes(term))rows.push({name,size,description,recipes,uses,verified});
  }
  if(library===bundled&&existsSync('.endfield-parts'))rows.push(...listParts('.endfield-parts',term));
  return rows;
}
export function partOf(b,q,verified){
  const area=q.region&&region(q.region),ids=q.ids&&new Set(q.ids);
  const items=values(b).filter(e=>(!ids||ids.has(e.id))&&(!area||inside(rect(e),area)));
  const selected=new Set(items.map(e=>e.id));
  assert(items.length&&(!ids||[...ids].every(k=>selected.has(k))),'模块为空或含未知 ID');
  const box=bounds(items),links=b.slotLinks.filter(l=>selected.has(l.source.entityId));
  assert(links.every(l=>l.target.entityId==='warehouse'||selected.has(l.target.entityId)),'选区存在跨模块槽位链接');
  const recipes=new Set(),uses={};
  const cells=items.map(e=>{
    for(const id of Object.values(e.config.channelRecipes??{}))recipes.add(id);
    if(!logistics(e))uses[e.definitionId]=(uses[e.definitionId]??0)+1;
    return [e.id,e.definitionId,e.position.x-box.x,e.position.y-box.y,e.rotation,e.config,e.tags??[]];
  });
  return {format:'endfield-part/1',revision,name:q.name,description:q.description,size:[box.width,box.height],
    verified,uses,recipes:[...recipes],links,cells};
}
export function savePart(part,library){
  const path=modulePath(part.name,resolve(library??'.endfield-parts'));
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,JSON.stringify(part)+'\n',{flag:'wx'});
  return {path,size:part.size,count:part.cells.length};
}
export function insert(b,part,{prefix='',rotation=0,x=0,y=0}={}){
  assert(typeof prefix==='string'&&[0,90,180,270].includes(rotation)&&[x,y].every(Number.isSafeInteger),'模块坐标或朝向无效');
  const [w,h]=part.size,added=[];
  for(const [id,definitionId,i,j,angle,config,tags] of part.cells){
    const e={id:prefix+id,definitionId,position:{x:i,y:j},rotation:angle,config:structuredClone(config),tags:[...tags]};
    assert(e.id&&e.id!=='warehouse'&&!(e.id in b.entities),'重复模块实体 '+e.id);
    assert(definition(e)&&!definitionId.startsWith('cheat_'),'非法模块设备 '+definitionId);
    const t=rect(e);
    const [u,v]=[[i,j],[h-j-t.height,i],[w-i-t.width,h-j-t.height],[j,w-i-t.width]][rotation/90];
    e.rotation=(angle+rotation)%360;e.position={x:x+u,y:y+v};
    b.entityOrder.push(e.id);b.entities[e.id]=e;added.push(e.id);
  }
  for(const link of structuredClone(part.links)){
    link.id=prefix+link.id;
    assert(!b.slotLinks.some(l=>l.id===link.id),'重复模块槽位链接 '+link.id);
    for(const end of [link.source,link.target])if(end.entityId!=='warehouse')end.entityId=prefix+end.entityId;
    b.slotLinks.push(link);
  }
  return added;
}
