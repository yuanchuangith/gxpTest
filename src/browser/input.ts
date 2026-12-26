import type { Page } from 'playwright';
import { z } from 'zod';
import { maskedFields } from '../adapters/dom.js';
import { Blocked } from '../types.js';
import { challengeSelector } from './session.js';

const ratio=z.number().min(0).lt(1);
const point={x:ratio,y:ratio};
const keys=z.enum([
  'Tab','Enter','Backspace','Escape','Delete','Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight',
  'Home','End','PageUp','PageDown','Shift+ArrowUp','Shift+ArrowDown','Shift+ArrowLeft','Shift+ArrowRight',
  'Shift+Tab','Shift+Home','Shift+End','Control+a','Control+z','Control+y','Control+Shift+z'
]);
export const controlInput=z.discriminatedUnion('type',[
  z.object({type:z.enum(['click','doubleClick','move']),...point}).strict(),
  z.object({type:z.literal('drag'),...point,toX:ratio,toY:ratio}).strict(),
  z.object({type:z.literal('wheel'),...point,deltaX:z.number().finite(),deltaY:z.number().finite()}).strict(),
  z.object({type:z.literal('key'),key:keys}).strict(),
  z.object({type:z.literal('text'),text:z.string().min(1).max(2048).regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+$/u)}).strict()
]);

type Point={x:number;y:number};
const restricted=[maskedFields,challengeSelector,'[data-sensitive]','[data-private]','.gui-signature',
  '.gxpAccount','[autocomplete~=username i]','[autocomplete^=cc- i]','input[type=email]','input[type=tel]',
  'input[type=url]','input[type=file]',
  'a[href]:not([href^="#"])','a[download]','area[href]','[formaction]','.ant-upload','[data-upload]'].join(',');

// Coordinates are relative to the live viewport, not the dashboard or JPEG.
// Only a position leaves the page; never return focus text, labels or values.
async function target(page:Page,at?:Point,editing=false){
  const pos=await page.evaluate(({at,editing,restricted})=>{
    const pos={x:Math.floor((at?.x??0)*innerWidth),y:Math.floor((at?.y??0)*innerHeight)};
    let {x,y}=pos;
    let doc=document;
    for(;;){
      const hit=at?doc.elementFromPoint(x,y):doc.activeElement;
      if(!hit||hit.closest(restricted)||!hit.getClientRects().length)return;
      if(hit.tagName==='IFRAME'){
        const frame=hit as HTMLIFrameElement;
        if(!frame.contentDocument)return;
        const rect=frame.getBoundingClientRect();
        x=(x-rect.left)*frame.offsetWidth/rect.width-frame.clientLeft;
        y=(y-rect.top)*frame.offsetHeight/rect.height-frame.clientTop;
        doc=frame.contentDocument;
        continue;
      }
      const field=hit.closest('label')?.control??hit;
      if(field.closest(restricted)||field.matches(':disabled,[aria-disabled=true]'))return;
      const hints=['name','id','placeholder','aria-label','autocomplete']
        .map(key=>field.getAttribute(key)).join(' ');
      if(/password|passwd|passcode|secret|token|credential|username|login|captcha|\bpwd\b|密码|口令|验证码|动态码|密钥|电子签名/i.test(hints))return;
      const button=hit.closest('button,[role=button],input[type=submit]');
      if(button&&/登录|登入|验证身份|选择文件|上传文件|sign\s*in|log\s*in|upload/i.test(
        (button.textContent||button.getAttribute('value')||'').replace(/\s/g,'')))return;
      if(editing){
        const text=field.matches('textarea,input:not([type]),input[type=text],input[type=search],input[type=number]');
        if((!text&&!(field as HTMLElement).isContentEditable)||field.matches('[readonly],[aria-readonly=true]'))return;
      }
      return pos;
    }
  },{at,editing,restricted});
  if(!pos)throw new Blocked('只能操作当前业务页面的普通控件，文本须先聚焦可编辑字段');
  return pos;
}

export async function dispatchInput(page:Page,input:z.infer<typeof controlInput>,valid:()=>boolean):Promise<void>{
  const check=()=>{
    if(!valid()||page.isClosed())throw new Blocked('人工接管已失效，输入已停止');
  };
  check();
  if(input.type==='text'){
    await target(page,undefined,true);
    check();
    return page.keyboard.insertText(input.text);
  }
  if(input.type==='key'){
    await target(page,undefined,/^(?:Backspace|Delete|Control\+)/.test(input.key));
    const held:string[]=[];
    try{
      for(const key of input.key.split('+')){
        check();
        held.unshift(key);
        await page.keyboard.down(key);
      }
    }finally{
      for(const key of held)await page.keyboard.up(key).catch(()=>{});
    }
    return;
  }

  const point={x:input.x,y:input.y};
  const start=await target(page,point);
  const destination=input.type==='drag'?{x:input.toX,y:input.toY}:undefined;
  const end=destination&&await target(page,destination);
  check();
  await page.mouse.move(start.x,start.y);
  if(input.type==='move')return;
  const stillAt=async(at:Point,prior:Point)=>{
    check();
    const now=await target(page,at);
    if(now.x!==prior.x||now.y!==prior.y)throw new Blocked('页面尺寸已变化，请按当前画面操作');
    check();
  };
  if(input.type==='wheel'){
    await stillAt(point,start);
    return page.mouse.wheel(input.deltaX,input.deltaY);
  }

  // A hover or the first half of a double click can expose a different control.
  for(let clickCount=1;clickCount<=(input.type==='doubleClick'?2:1);clickCount++){
    await stillAt(point,start);
    let complete=false;
    try{
      await page.mouse.down({clickCount});
      if(end&&destination){
        for(let i=1;i<=8;i++){
          check();
          await page.mouse.move(start.x+(end.x-start.x)*i/8,start.y+(end.y-start.y)*i/8);
        }
        await stillAt(destination,end);
      }
      check();
      complete=true;
    }finally{
      // Release even on revocation, away from any clickable/drop target.
      if(!complete)await page.mouse.move(-1,-1).catch(()=>{});
      await page.mouse.up({clickCount}).catch(error=>{if(complete)throw error});
    }
  }
}
