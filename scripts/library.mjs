// 按生产规格索引已验收的整线。只保存成果引用，实体、线路和测点以原文件为准。
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {dirname,resolve,relative,join} from 'node:path';
import {revision} from './planning.mjs';

const hash=data=>createHash('sha256').update(data).digest('hex');
function key(p){
  const {evaluationsPerRound,...options}=p.request.options;
  // 场地、功率与数量允许变化，命中后仍要按新约束检查。观测时长不能从短回放继承。
  return hash(JSON.stringify([revision,p.base.id,p.request.plan.targets,p.steps,p.net,options,p.spec.observe??null]));
}
export function libraryFor(p,output){
  if(p.spec.library===false)return;
  const directory=resolve(p.spec.library??join(dirname(resolve(output)),'.endfield-modules'));
  const index=join(directory,key(p)+'.json');
  let entries=[];
  try {
    const paths=JSON.parse(readFileSync(index,'utf8'));
    if(Array.isArray(paths))entries=paths.filter(x=>x&&typeof x.path==='string'&&typeof x.digest==='string');
  }catch(e){
    if(e.code!=='ENOENT' && process.env.END_FIELD_DEBUG)console.error('忽略无效模块索引',e.message);
  }
  return {
    *candidates(){
      for(const entry of entries){
        try {
          const dir=resolve(directory,entry.path);
          const native=readFileSync(join(dir,'blueprint.json'),'utf8');
          const replay=readFileSync(join(dir,'replay.json'),'utf8');
          if(hash(native+replay)!==entry.digest)continue;
          const data=JSON.parse(replay),b=JSON.parse(native);
          if(data.revision!==revision||data.moduleKey!==key(p)||b.baseId!==p.base.id)continue;
          const {seed,context}=data;
          if(context.size.some((n,i)=>n>p.size[i]))continue;
          b.name=p.request.plan.name;
          b.blueprintId=randomUUID();
          b.updatedAt=b.createdAt=new Date().toISOString();
          yield {method:'library',saved:JSON.stringify(b,null,2),seed,context,count:b.entityOrder.length,nextStart:data.nextStart,
            variant:entry.variant,outline:{width:context.size[0],height:context.size[1]},changes:data.changes};
        }catch(e){if(process.env.END_FIELD_DEBUG)console.error('跳过不可读模块',e.message);}
      }
    },
    key:key(p),
    record(variant,size,count){
      const path=relative(directory,resolve(output))||'.';
      const digest=hash(readFileSync(join(output,'blueprint.json'),'utf8')+readFileSync(join(output,'replay.json'),'utf8'));
      const item={path,digest,variant,area:size[0]*size[1],count};
      // 同一布局多次使用时优先保留最近的有效成果，限制单一规格的历史数量。
      const choices=[item,...entries.filter(x=>x.path!==path)]
        .sort((a,b)=>a.area-b.area||a.count-b.count).slice(0,8);
      mkdirSync(directory,{recursive:true});
      writeFileSync(index,JSON.stringify(choices)+'\n');
    }
  };
}
