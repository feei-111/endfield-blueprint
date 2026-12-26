import {fileURLToPath} from 'node:url';
import {existsSync} from 'node:fs';
const local=new URL('../tests/fixtures/',import.meta.url);
export const fixtureRoot=fileURLToPath(existsSync(local)?local:new URL('../../',import.meta.url));
