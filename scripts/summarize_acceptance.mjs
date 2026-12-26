import { readFileSync } from 'node:fs';
import { request } from '../dist/daemon/pipe.js';
import { checkedError } from '../dist/config.js';
import { summarizeAcceptance } from '../dist/reports/acceptance.js';

try {
  const files = process.argv.slice(2);
  if (!files.length) throw new Error('用法：npm run acceptance -- 主台账.md [分线台账.md ...]');
  const ledgers = files.map(file => ({file, text:readFileSync(file, 'utf8')}));
  const issues = await request({op:'issue', issue:{kind:'list', category:'business'}});
  console.log(JSON.stringify(summarizeAcceptance(ledgers, issues), null, 2));
} catch (error) {
  console.error(checkedError(error));
  process.exitCode = 1;
}
