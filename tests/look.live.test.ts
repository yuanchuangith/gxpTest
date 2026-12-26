import { expect, test } from 'vitest';
import { discoverScope, LookClient } from '../src/integrations/index.js';

const root=process.env.CPMTEST_LOOK_ROOT;
test.skipIf(!root)('通过本机 Look stdio 复核已发布动作和关联页面（不读取业务记录）', async () => {
  const scope=await discoverScope(root!,12000);
  const look=new LookClient({...scope,root:root!,timeoutMs:12000,orgId:'metadata-only',checks:{}});
  try {
    await look.connect();
    await look.verifyScope();
    const pins=await look.verifyPublication(['UnhVyDLx'],[]);
    expect(pins[0].code).toBe('UnhVyDLx');
    const discovery=await look.discover('newdocument');
    expect(discovery.actions.find(a=>a.code==='UnhVyDLx')?.designId).toBe(pins[0].designId);
  } finally {
    await look.close();
  }
},60000);
