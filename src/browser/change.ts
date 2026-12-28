import type { Locator, Page } from 'playwright';
import { one, readState } from '../adapters/dom.js';
import { choose } from '../adapters/form.js';
import { pageContainer } from '../map/learning.js';
import { Blocked, type BrowserOptions } from '../types.js';

type Controls=BrowserOptions['components'];
const main=pageContainer('wenjianbiangengliucheng')+':visible';
const detail=pageContainer('xinzengwenjianbiangeng')+':visible';
const field=(name:string)=>':is([data-component-key="'+name+'"],[controlid="'+name+'"])';
const button='button:not(tbody *,[role=row] *)';
const dialog=':is(.ant-modal-content,.layui-layer,[role=dialog],.ant-drawer-content)';
// The footer may be a sibling of the embedded page. Bind it only to the
// innermost dialog that owns the registered, visible form.
const windowOf=(target:string)=>dialog+':visible:has('+target+'):not(:has('+dialog+' '+target+'))';

/** Only the registered DMS change path uses these bindings. Child controls
 * are nested dialogs: a button in the outer change must never save a child. */
export function changeControls(existing:Controls):Controls{
  const controls={...existing};
  const child=windowOf(field('FormName')+':visible');
  const owner=detail+':not('+dialog+' *),'+windowOf(detail);
  const defaults:Controls={
    changeType:{scope:detail,selector:field('ReviewType'),options:{fileAddition:'文件新增'}},
    changeFileName:{scope:detail,selector:field('FileName'),kind:'text'},
    changeEnglishName:{scope:detail,selector:field('EnglishName'),kind:'text'},
    changeFileCode:{scope:detail,selector:field('FileCode'),kind:'text'},
    changeStrategy:{scope:detail,selector:field('FileCodeStrategyId')},
    changeFileType:{scope:detail,selector:field('FileTypeId')},
    changeDetailList:{scope:main,selector:field('DcoumentInfoList')},
    changeIsForm:{scope:detail,selector:field('IsForm'),options:{Y:'是',N:'否'}},
    changeFormList:{scope:detail,selector:field('FormList')},
    changeContent:{scope:detail,selector:field('ChangeContent'),kind:'text'},
    addChangeChild:{scope:detail,selector:field('FormList')+' '+button,kind:'changeButton'},
    changeChildName:{selector:field('FormName')+':visible',kind:'text'},
    changeChildCode:{selector:field('FormCode')+':visible',kind:'text'},
    changeChildEnglishName:{selector:field('FormEnglishName')+':visible',kind:'text'},
    changeChildType:{selector:field('FormType')+':visible',options:{pageRecord:'页记录',templateRecord:'模板记录',
      inspectionRecord:'检验记录',documentRecord:'文件记录',batchPackagingRecord:'批包装记录'}},
    changeChildLevel:{selector:field('RiskLevel')+':visible'},
    saveChangeChild:{scope:child,selector:button,kind:'changeButton'},
    saveChangeDetail:{scope:owner,selector:button,kind:'changeButton'},
    submitChange:{scope:main,selector:button,kind:'changeButton'}
  };
  for(const [name,spec] of Object.entries(defaults))controls[name]??=spec;
  for(const name of ['changeStrategy','changeFileType','changeChildLevel']){
    const current=controls[name];
    if(!current.options)controls[name]={...current,kind:current.kind??'changeChoice'};
  }
  return controls;
}

async function chooseNo(control:Locator,page:Page,timeout:number,verify:()=>Promise<void>,before?:()=>void){
  const state=await readState(control);
  if(state.value==='N'||state.value==='否')return;
  if(state.value||state.disabled||state.readOnly)throw new Blocked('评估已填写或不是可选状态，未覆盖原值');
  await verify();
  before?.();
  await choose(control,'N','否',page.mainFrame(),timeout);
  const value=(await readState(control)).value;
  if(value!=='N'&&value!=='否')throw new Blocked('未读回本批变更评估的否选项');
}

// This fixture is an isolated, new test document, with no quality event
// or production impact. Never edit an existing assessment or unrelated table.
export async function prepareAssessment(page:Page,timeout:number,verify:()=>Promise<void>,before?:()=>void,verifyOnly=false){
  const changed=()=>{throw new Blocked('原页评估或质量信息已变化，不重新填报')};
  const form=await one(page.locator(main),'本批文件变更表单',timeout);
  const list=form.locator(field('AssessmentList')+':visible');
  const count=await list.count()?await fillAssessment(await one(list,'本批文件变更评估',timeout),page,timeout,verify,
    verifyOnly?changed:before):0;
  // The published table's save event updates the quality field. It may
  // also lock it, so inspect the actual control only after all rows settle.
  const quality=form.locator(field('IsHaveQualityInfo')+':visible');
  if(await quality.count()){
    const field=await one(quality,'质量信息支持',timeout);
    const options=field.locator('select:visible,.ant-select:visible,.ant-radio-group:visible');
    await chooseNo(await options.count()?await one(options,'质量信息选项',timeout):field,page,timeout,verify,
      verifyOnly?changed:undefined);
  }
  return count;
}

async function fillAssessment(table:Locator,page:Page,timeout:number,verify:()=>Promise<void>,before?:()=>void){
  const headers=table.locator('thead:visible tr:last-child th:visible');
  const names=(await headers.allTextContents()).map(name=>name.replace(/[\s*]/g,''));
  const result=names.indexOf('评估结果');
  const content=names.indexOf('评估内容');
  const rows=table.locator('tbody:visible > tr[data-row-key]:visible');
  const count=await rows.count();
  if(!count)return 0;
  if(result<0||names.lastIndexOf('评估结果')!==result)throw new Blocked('本批变更评估结果列不唯一');
  for(const row of await rows.all()){
    const cells=row.locator(':scope > td:visible');
    if(await cells.count()!==names.length)throw new Blocked('本批变更评估行与表头不符');
    // InBiz's editable table can put the choice under 评估内容 and the
    // free-text remarks under 评估结果. Never write into the remarks field.
    const editor='select:visible,.ant-select:visible,.ant-radio-group:visible';
    const options=row.locator(editor);
    const cell=cells.nth(result);
    const input=await options.count()===1?options:cell.locator(editor);
    if(!await input.count()&&!(await cell.innerText()).trim()){
      await verify();
      await cell.click();
    }
    await chooseNo(await one(input,'本批变更评估结果',timeout),page,timeout,verify,before);
    // This edition validates an independent multiline explanation in the
    // content column. Never replace a user-supplied explanation or an item.
    if(content>=0&&content===names.lastIndexOf('评估内容')){
      const notes=cells.nth(content).locator('textarea:visible');
      if(await notes.count()){
        const note=await one(notes,'本批变更评估内容',timeout);
        if(!await note.inputValue()&&await note.isEditable()){
          const value='隔离环境新增测试，不涉及现有文件及生产变更。';
          await verify();
          before?.();
          await note.fill(value);
          await note.blur();
          if(await note.inputValue()!==value)throw new Blocked('本批变更评估内容未读回，保留断点');
        }
      }
    }
  }
  return count;
}
