import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname,join,resolve } from 'node:path';
import { afterAll } from 'vitest';

// Set these before config.ts is first imported. A per-test run directory
// alone does not isolate the daemon's daily log or credentials location.
const temp=resolve(tmpdir());
const home=mkdtempSync(join(temp,'cpmtest-vitest-'));
process.env.CPMTEST_HOME=home;
process.env.CPMTEST_CREDENTIALS_FILE=join(home,'offline-only.json');
afterAll(()=>{
  if(dirname(resolve(home))===temp)rmSync(home,{recursive:true,force:true,maxRetries:3});
});
