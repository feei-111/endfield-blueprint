import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {prepare, revision} from '../scripts/planning.mjs';
import {decode, verifyAll} from '../scripts/verify.mjs';

const examples = fileURLToPath(new URL('../examples/', import.meta.url));
const dirs = readdirSync(examples, {withFileTypes:true}).filter(d => d.isDirectory() && !d.name.startsWith('.'));
assert.ok(dirs.length, 'No examples found');
for (const {name} of dirs) {
  const read = file => readFileSync(join(examples, name, file), 'utf8');
  const report = JSON.parse(read('report.json'));
  const replay = JSON.parse(read('replay.json'));
  assert.equal(replay.revision, revision, name);
  assert.equal(report.revision, revision, name);
  assert.deepEqual(replay.spec, report.spec, name);
  const {stats, game} = await verifyAll(decode(read('blueprint.json')), prepare(replay.spec), replay.context);
  for (const field of ['base','targets','size','powerKW','observed','inputs','streams','counts','startup']) {
    assert.deepEqual(stats[field], report[field], name+' / '+field);
  }
  assert.deepEqual(game.summary, report.exchange, name+' / exchange');
  assert.deepEqual(JSON.parse(JSON.stringify(game.blueprint)), JSON.parse(read('game.akeblueprint.json')), name);
  assert.ok(game.summary.simulated || game.summary.supplement?.passed, name+' / exchange');
  assert.ok(read('layout.html').includes('<svg'), name+' / layout');
  console.log(name, stats.size.join('×'), stats.targets.map(t => t.actual+'/min').join(' + '),
    game.summary.simulated ? 'AKE direct' : 'AKE with supplies');
}
