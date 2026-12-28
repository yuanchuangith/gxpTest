import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { Blocked } from '../types.js';

/** Resolve links before checking the upload boundary, both at planning and dispatch. */
export async function fixtureFile(fixtureDir:string,value:string):Promise<string>{
  if(!value||path.isAbsolute(value)||value.includes(':'))throw new Blocked('仅支持测试附件相对路径');
  const dir=await realpath(fixtureDir);
  const file=await realpath(path.join(dir,value));
  const relative=path.relative(dir,file);
  if(path.isAbsolute(relative)||relative.startsWith('..')||!(await stat(file)).isFile())
    throw new Blocked('上传文件必须属于测试附件目录');
  return file;
}
