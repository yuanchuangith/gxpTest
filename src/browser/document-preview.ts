import { setTimeout as wait } from 'node:timers/promises';
import type { Locator, Page, Response } from 'playwright';
import { one } from '../adapters/dom.js';
import { pageContainer } from '../map/learning.js';
import { Blocked, type BrowserOptions } from '../types.js';

const fileName='.file-upload-ext-file-content > .file-upload-ext-file-name';
const mainViewer={
  scope:[pageContainer('newdocument'),pageContainer('documentreversion')].join(','),
  selector:'[data-component-key="File"]:not(tbody *,[role=row] *,[data-component-key="FormList" i] *) '+fileName+':visible',
  readySelector:'.pdf-viewer-container .pdf-viewer .pdf-main-container '+
    '.pdf-page-container[data-page-number="1"] > .pdf-canvas-container > canvas'
};

/** Only the standard DMS File binding is known to open this viewer. An
 * explicit (even incomplete) tenant binding owns its own readiness rule. */
export function previewBinding(components:BrowserOptions['components'],key:string){
  const upload=components.mainUpload;
  if(key==='previewMain'&&!components[key]&&!upload?.scope&&!upload?.frame&&!upload?.kind&&
      /^\[data-component-key=(['"])File\1\]$/.test(upload?.selector??''))return mainViewer;
  return components[key];
}

export function uploadedFile(root:Locator,basename:string){
  const row=root.locator('.file-upload-ext-file-content').filter({
    has:root.page().locator('.file-upload-ext-file-name').and(root.page().getByText(basename,{exact:true}))
  });
  return row.locator('.file-upload-ext-file-size').getByText(/^(已上传|Uploaded|アップロード済み)$/);
}

// The PDF plugin inserts and whites out a canvas before pdf.js draws. Text
// selection is optional; no document text or pixels leave the viewer.
function painted(node:Element){
  if(!(node instanceof HTMLCanvasElement)||!node.width||!node.height)return false;
  const layer=node.parentElement?.querySelector('.textLayer');
  if(layer&&!layer.querySelector('span:not(:empty)'))return false;
  const sample=document.createElement('canvas');
  sample.width=sample.height=128;
  const ctx=sample.getContext('2d',{willReadFrequently:true})!;
  const read=()=>{
    ctx.fillStyle='white';
    ctx.fillRect(0,0,128,128);
    ctx.drawImage(node,0,0,128,128);
    return ctx.getImageData(0,0,128,128).data;
  };
  const first=read();
  // A uniform surface (including a transparent or all-white first page)
  // cannot prove that any body content was shown.
  if(!first.some((value,i)=>value!==first[i%4]))return false;
  return new Promise<boolean>(resolve=>requestAnimationFrame(()=>{
    resolve(node.isConnected&&read().every((value,i)=>value===first[i]));
  }));
}

/** The opener, rendered file and completed content request must belong
 * to the same click. Never use another tab or close an unverified popup. */
export async function previewDocument(page:Page,timeout:number,check:(url:string)=>void,verify:()=>Promise<void>){
  const owner=await one(page.locator(mainViewer.scope).filter({visible:true}),'新增或修订原编辑页',timeout);
  const trigger=await one(owner.locator(mainViewer.selector),'主文件预览入口',timeout);
  const name=(await trigger.innerText()).trim();
  if(!name)throw new Blocked('主文件名为空，不能核对正文预览');
  await verify();
  const popups:Page[]=[];
  let version:string|undefined;
  const loaded=new Set<string>();
  const failed=new Set<string>();
  const content=async(response:Response)=>{
    const url=new URL(response.url());
    if(!/^\/api\/previewer\/file\/session\/[^/]+$/i.test(url.pathname))return;
    const requested=url.searchParams.getAll('fileVerId');
    if(requested.length!==1||!requested[0]||response.request().method()!=='GET')return;
    const [id]=requested;
    try{
      check(response.url());
      if(!response.ok()||await response.finished())failed.add(id);
      else loaded.add(id);
    }catch{failed.add(id)}
  };
  const opened=(tab:Page)=>{
    popups.push(tab);
    tab.on('response',content);
  };
  page.on('popup',opened);
  try{
    await trigger.click({timeout});
    const end=Date.now()+timeout;
    while(Date.now()<end){
      if(popups.length>1)throw new Blocked('主文件打开多个预览窗口，不能唯一确认');
      const tab=popups[0];
      if(tab?.isClosed())throw new Blocked('正文预览在完成核验前关闭');
      if(tab&&tab.url()!=='about:blank'){
        check(tab.url());
        const url=new URL(tab.url());
        const ids=url.searchParams.getAll('fileVerId');
        if(url.pathname!=='/previewer.html'||ids.length!==1||!ids[0]||version&&ids[0]!==version)
          throw new Blocked('不是本次主文件的版本预览页，保留现场');
        version=ids[0];
        if(failed.has(version)||await tab.locator('.ant-alert-error,.pdf-error-message').filter({visible:true}).count())
          throw new Blocked('正文预览加载失败，请核对文件版本、转换结果和预览权限');
        const canvas=tab.locator(mainViewer.readySelector).filter({visible:true});
        if(loaded.has(version)&&!await tab.locator('.pdf-loading-overlay:visible').count()&&await canvas.count()===1&&
            await canvas.evaluate(painted,undefined,{timeout:Math.max(1,end-Date.now())})){
          const title=(await tab.title()).trim();
          if(title!==name&&title!==name.replace(/\.[^.]+$/,''))
            throw new Blocked('预览文件与原编辑页主文件名不一致');
          await verify();
          if(popups.length!==1||tab.url()!==url.href||failed.has(version)||(await trigger.innerText()).trim()!==name)
            throw new Blocked('预览期间主文件或窗口发生变化');
          await tab.close();
          return;
        }
      }
      await wait(80);
    }
    throw new Blocked(!popups.length?'本次点击未打开主文件预览窗口':
      !version||!loaded.has(version)?'未取得本次主文件版本的正文响应':'正文首屏未确认绘制完成，不发起');
  }finally{
    page.off('popup',opened);
    for(const tab of popups)tab.off('response',content);
  }
}
