import type { Page } from 'playwright';
import { one } from '../adapters/dom.js';
import { Blocked } from '../types.js';

const personalName='.inbiz-PersonalInfo-simpleview-name';
type User={account:string;orgName?:string;orgId?:string;documentKey?:symbol};
type Profile={origin:string;document:number;avatar:string;name:string;user:User};
const profiles=new WeakMap<Page,Profile>();
export class IdentityUnavailable extends Blocked {}

/** SimpleView renders Name, not Account. Bind the site's current-user
 * response to that exact document and avatar. The browser owns its session:
 * no credential or unfiltered profile leaves the page. Observers never fetch. */
async function read(page:Page,selector:string,options?:{origin:string;timeout:number;refresh:boolean}):Promise<User|undefined>{
  const users=page.locator(selector).filter({visible:true});
  if(options)await one(users,'当前登录用户',options.timeout);
  const marker=await users.evaluateAll((nodes,personalName)=>{
    if(nodes.length!==1)return;
    const element=nodes[0] as HTMLElement;
    if(!element.matches(personalName))return {account:element.innerText.trim()};
    const images=element.closest('.inbiz-PersonalInfo-simpleview-infobox')
      ?.querySelectorAll<HTMLImageElement>('img.inbiz-PersonalInfo-simpleview-head-img');
    if(images?.length!==1)return;
    const src=new URL(images[0].src,location.href);
    if(src.origin!==location.origin||src.pathname!=='/gxp2/api/users/avatar')return;
    const avatar=src.searchParams.get('userId');
    const name=(element.title||element.innerText).trim();
    if(!avatar||!name)return;
    return {origin:location.origin,document:performance.timeOrigin,avatar,name};
  },personalName);
  if(!marker)return;
  if('account' in marker)return marker.account?{account:marker.account}:undefined;
  if(options&&marker.origin!==options.origin)return;

  const saved=profiles.get(page);
  const prior=saved&&saved.origin===marker.origin&&saved.document===marker.document&&
    saved.name===marker.name&&saved.avatar===marker.avatar?saved.user:undefined;
  if(!options?.refresh&&prior)return prior;
  if(!options)return;
  profiles.delete(page);
  const fields=await page.evaluate(async ({marker,timeout})=>{
    if(location.origin!==marker.origin||performance.timeOrigin!==marker.document)return;
    const result=await fetch('/gxp2/api/users/getcurrentuserinfo',{
      mode:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(timeout)
    });
    if(!result.ok)return;
    const {result:code,data}=await result.json();
    const text=(value:unknown)=>{
      const field=typeof value==='string'?value.trim():'';
      return field&&field.toLowerCase()!=='@login'?field:undefined;
    };
    const id=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0?String(value):text(value);
    const account=text(data?.Account);
    if(code!==0||!account||id(data.IdentityId)!==marker.avatar||text(data.Name)!==marker.name)return;
    return {account,orgName:text(data.CurrentOrgName)??text(data.OrgName)??text(data.CompanyName),
      orgId:id(data.CurrentOrgId)??id(data.OrgId)};
  },{marker,timeout:options.timeout}).catch(()=>undefined);
  if(!fields)return;
  // Refreshes still verify the server response. Only an unchanged document,
  // avatar and account can reuse the organization observed on that page.
  const documentKey=prior?.account===fields.account?prior.documentKey:Symbol();
  const user={...fields,documentKey};
  profiles.set(page,{...marker,user});
  // A sign-out or identity change during the asynchronous request invalidates it.
  if(await read(page,selector)===user)return user;
}

export function visibleUser(page:Page,selector:string){
  return read(page,selector);
}

export async function visibleAccount(page:Page,selector:string){
  return (await visibleUser(page,selector))?.account;
}

export async function verifiedUser(page:Page,selector:string,origin:string,timeout:number,refresh=false){
  const user=await read(page,selector,{origin,timeout,refresh});
  if(!user||user.account==='@login')throw new IdentityUnavailable('无法核实当前登录账号，请检查个人信息与身份定位，不能用姓名代替账号');
  return user;
}

export async function verifiedAccount(page:Page,selector:string,origin:string,timeout:number,refresh=false){
  return (await verifiedUser(page,selector,origin,timeout,refresh)).account;
}
