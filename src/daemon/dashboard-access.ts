import { randomUUID } from 'node:crypto';
import { closeSync, constants, fchmodSync, fstatSync, linkSync, lstatSync, mkdirSync,
  openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { Blocked } from '../types.js';

const settings=z.object({token:z.string().uuid()}).strict();

// Publish a complete file without replacing another launcher's token. Only
// this machine's dashboard holds this capability; never put it in a report.
export function dashboardPath(dir:string){
  mkdirSync(dir,{recursive:true});
  const file=path.join(dir,'dashboard.json');
  if(!lstatSync(file,{throwIfNoEntry:false})){
    const temp=file+'.'+randomUUID();
    writeFileSync(temp,JSON.stringify({token:randomUUID()}),{mode:0o600,flag:'wx'});
    try{linkSync(temp,file)}
    catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error}
    finally{unlinkSync(temp)}
  }
  const invalid=()=>new Blocked('本机 dashboard.json 不是有效的看板令牌文件，请核对后重启服务');
  const info=lstatSync(file);
  if(!info.isFile()||info.isSymbolicLink()||info.size>1024)throw invalid();
  const fd=openSync(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try{
    const current=fstatSync(fd);
    if(!current.isFile()||current.dev!==info.dev||current.ino!==info.ino)throw invalid();
    if(process.platform!=='win32'&&(current.mode&0o777)!==0o600)fchmodSync(fd,0o600);
    const {token}=settings.parse(JSON.parse(readFileSync(fd,'utf8')));
    return '/app/'+token;
  }catch{throw invalid()}
  finally{closeSync(fd)}
}

export function dashboardManifest(app:string){
  return {
    name:'GXP 验收看板',short_name:'GXP 看板',lang:'zh-CN',id:app,start_url:app,scope:app,
    display:'standalone',background_color:'#f4f7f7',theme_color:'#006c5d',
    icons:[{src:app+'/icon.svg',sizes:'any',type:'image/svg+xml',purpose:'any'}]
  };
}

export const dashboardIcon='<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">'+
  '<rect width="512" height="512" rx="114" fill="#006c5d"/>'+
  '<g stroke-linecap="round" stroke-linejoin="round" stroke-width="41" fill="none">'+
  '<path stroke="#fff" d="M112 150h170M112 254h102M112 358h60"/>'+
  '<path stroke="#91f0d7" d="m246 314 53 54 106-147"/></g></svg>';
