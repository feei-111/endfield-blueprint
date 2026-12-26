import {existsSync} from 'node:fs';
import {delimiter,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const root=fileURLToPath(new URL('../',import.meta.url));
export const platformKey=process.platform+'-'+process.arch;
export function nativePaths(platform=process.platform,arch=process.arch){
  const binary='endfield-geometry'+(platform==='win32'?'.exe':'');
  return [join(root,'bin',platform+'-'+arch,binary),join(root,'native','build',binary),
    join(root,'native','build','Release',binary)];
}
export const nativePath=()=>nativePaths().find(existsSync);

export function pythonEnv(){
  const paths=[join(root,'.python'),process.env.PYTHONPATH].filter(Boolean);
  return {...process.env,OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1',
    PYTHONIOENCODING:'utf-8',PYTHONPATH:paths.join(delimiter)};
}

export function pythonCandidates(platform,override){
  if(override)return [[override]];
  return platform==='win32'?[['python'],['py','-3'],['python3']]:[['python3'],['python']];
}

// Prefer an interpreter which can see the optional solver, retaining explicit overrides.
const cache=new Map();
export function detectPython(override=process.env.ENDFIELD_PYTHON){
  const key=JSON.stringify([override,process.env.PATH,process.env.PYTHONPATH]);
  if(cache.has(key))return cache.get(key);
  const probe='import sys,json,importlib.util; print(json.dumps([sys.executable,sys.version.split()[0],importlib.util.find_spec("ortools") is not None]))';
  let found;
  for(const [cmd,...args] of pythonCandidates(process.platform,override)){
    const result=spawnSync(cmd,[...args,'-B','-c',probe],{encoding:'utf8',windowsHide:true,env:pythonEnv(),timeout:1800});
    if(result.status!==0)continue;
    try{
      const [path,version,ortools]=JSON.parse(result.stdout);
      if(!path||!version.startsWith('3.'))continue;
      found={path,version,ortools};
      if(ortools)break;
    }catch{}
  }
  cache.set(key,found);
  return found;
}
