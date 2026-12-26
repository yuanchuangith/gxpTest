import {existsSync,readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

// The local marketplace contains a launcher, not a second copy of browser profiles or dependencies.
const here=dirname(fileURLToPath(import.meta.url));
const reference=resolve(here,'project.json');
const root=existsSync(reference)?JSON.parse(readFileSync(reference,'utf8')).project:resolve(here,'..');
const entry=resolve(root,'dist/mcp/index.js');
if(!existsSync(entry)) throw new Error('请在 Cpmtest 项目目录先执行 npm ci 和 npm run build');
await import(pathToFileURL(entry).href);
