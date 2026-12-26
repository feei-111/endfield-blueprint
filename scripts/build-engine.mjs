// Rebuild the offline engine from a local IndustrialPlanner source tree.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(process.argv[2] || 'IndustrialPlanner');
const deps = resolve(process.argv[3] || root, 'node_modules');
const { build } = createRequire(join(deps, '..', 'package.json'))('esbuild');
const result = await build({
  absWorkingDir: root, tsconfig: join(root,'tsconfig.app.json'), nodePaths: [deps],
  stdin: {resolveDir:root, loader:'ts', contents: `
    export {createRegistryContract} from "@/registry";
    export {createWorldDocument} from "@/domain/document/world-document";
    export {compileSimulationTopology} from "@/simulation/topology/compiler";
    export {createFactorioDenseRegionalDocument} from "@/simulation/factorio-dense/factorio-dense-regional-document";
    export {collectBaseFacilityUsage} from "@/shared/base-facility-limits";
    export {resolveRegistryDisplayName} from "@/shared/i18n";
    export {readPlanningInput} from "@/scripts/eda/planning-input";
    export {createProductionNetwork} from "@/blueprint-planner/production-network";
    export {createPlannerCandidate} from "@/blueprint-planner/candidate";
    export {plannerConcurrencyLimit,PlannerAutomaticConcurrency} from "@/blueprint-planner/automatic-concurrency";
    export {PlannerGpuLayout} from "@/blueprint-planner/gpu-layout";
    export {PlannerGpuLayoutQueue,PlannerGpuLayoutPort} from "@/blueprint-planner/gpu-layout-channel";
    export {PlannerCandidateError,PlanningBudgetExhausted} from "@/blueprint-planner/model";
    export {meetsProductionTargets,meetsOperatingLimits,meetsReactorProduction,assertPlannerCandidateBounds,assertPlannerWarehousePorts} from "@/blueprint-planner/verification";
    export {createPlannerPlacementScene} from "@/scripts/eda/placement-scene";
    export {resolvePlacementValidations} from "@/editor/placement-validation";
    export {createEditorStateReadWrite} from "@/editor/state-impl";
    export {createWorkspaceState} from "@/domain/document/workspace-state";
    export {createFactorioDenseBlueprintEngine} from "@/simulation/factorio-dense/blueprint-engine";
    export {compileFactorioDenseTopologyLayout} from "@/simulation/factorio-dense/factorio-dense-topology";
    export {FactorioDenseSimulationKernel} from "@/simulation/factorio-dense/factorio-dense-simulation-kernel";
    export {resolveDeviceOperatingStatus} from "@/simulation/projection";
    export {resolveEntityRangeGridRect} from "@/shared/geometry/entity-range";
    export {findDirectPortConnections} from "@/shared/port-connections";
    export {executeFactorioDenseBlueprint} from "@/simulation/factorio-dense/blueprint-execution";
    export {resolveEntityGridRect,collectPoweredEntityIds} from "@/shared/geometry/power-range";
    export {getPlannerPorts,itemLogisticsKind,transportCapacity} from "@/blueprint-planner/geometry";
    export {serializeBlueprintDocumentForTransfer,parseBlueprintTransferText,createImportedBlueprintDocument} from "@/app/blueprint/blueprint-transfer";
    export {decodeRemoteNativeBlueprint} from "@/app/blueprint/remote-blueprint-loader";
    export {exportGameBlueprint} from "@/shared/game-blueprint-export";
    export {convertGameBlueprint} from "@/shared/game-blueprint";
  `},
  bundle:true, minify:true, charset:'utf8', metafile:true, format:'esm', platform:'node',loader:{'.wgsl':'text'},
  target:'node22', define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}'},
  outfile:join(here,'engine.mjs'), banner:{js:'// IndustrialPlanner | hsyhhssyy | MIT | See ../THIRD-PARTY.txt'},
});
const dirs = new Set([root]);
for (const [file, info] of Object.entries(Object.values(result.metafile.outputs)[0].inputs)){
  if (!file.includes('node_modules/') || !info.bytesInOutput) continue;
  let dir = dirname(resolve(root,file));
  while (dir !== dirname(dir) && !existsSync(join(dir,'package.json'))) dir=dirname(dir);
  dirs.add(dir);
}
let licenses = '';
for (const dir of dirs){
  const pkg=JSON.parse(readFileSync(join(dir,'package.json'),'utf8'));
  const name=dir===root?'IndustrialPlanner (https://github.com/hsyhhssyy/IndustrialPlanner)':pkg.name+' '+pkg.version;
  const file=['LICENSE','LICENSE.txt','LICENSE.md','LICENSE-MIT','LICENSE-MIT.txt'].map(f=>join(dir,f)).find(f=>existsSync(f));
  if(!file) throw new Error('License required for '+relative(root,dir));
  licenses+=name+'\n\n'+readFileSync(file,'utf8')+'\n\n';
  console.log(name);
}
writeFileSync(join(here,'../THIRD-PARTY.txt'),licenses);
