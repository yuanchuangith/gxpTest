import { afterAll,beforeAll,expect,it } from 'vitest';
import { chromium,type Browser,type Page } from 'playwright';
import { choose } from '../src/adapters/form.js';
import { withChoicePanel } from '../src/adapters/options.js';

let browser:Browser;
beforeAll(async()=>{browser=await chromium.launch({channel:'chrome',headless:true})});
afterAll(async()=>{await browser.close()});

async function detail(run:(page:Page)=>Promise<void>){
  const page=await browser.newPage();
  try{
    await page.setContent(`<section class="ant-modal">文件变更
      <section id="child" class="ant-modal">记录文件
        <div id="type" class="ant-select"><div id="trigger" class="ant-select-selector"
          onclick="combo.focus(); combo.setAttribute('aria-expanded','true'); panel.classList.remove('ant-slide-up-leave-active'); panel.hidden=false">
          <input id="combo" class="ant-select-selection-search-input" role="combobox" readonly
            aria-controls="choices" aria-expanded="false">
        </div></div>
        <div hidden id="level" data-component-key="RiskLevel">一级</div>
      </section>
    </section>
    <div hidden id="panel" class="ant-select-dropdown">
      <div role="listbox" id="choices"><div role="option" onclick="changed()">页记录</div></div>
    </div>
    <output id="keys"></output>
    <script>
      function leave(){
        combo.setAttribute('aria-expanded','false');
        panel.classList.add('ant-slide-up-leave-active');
        setTimeout(()=>panel.hidden=true,350);
      }
      function changed(){leave();setTimeout(()=>level.hidden=false,100)}
      document.onkeydown=e=>{
        if(e.key!=='Escape')return;
        if(e.target===combo&&combo.getAttribute('aria-expanded')==='true'){
          keys.textContent+='选择器;';leave();
        }else{keys.textContent+='弹窗;';child.hidden=true}
      };
    </script>`);
    await run(page);
  }finally{await page.close()}
}

it('S01 选择记录类型时等待 Ant 下拉退场，不让 Escape 关掉加载风险级别的内层业务窗',()=>detail(async page=>{
  await choose(page.locator('#type'),'pageRecord','页记录',page.mainFrame(),1500);
  expect(await page.locator('#keys').textContent()).toBe('');
  expect(await page.locator('#panel').isHidden()).toBe(true);
  expect(await page.locator('#level').isVisible()).toBe(true);
}));

it('主动展开的下拉读取后只收起仍属于原控件的面板，退场中的面板不再按键',()=>detail(async page=>{
  const read=(close:boolean)=>withChoicePanel(page.locator('#type'),page.mainFrame(),1500,async panel=>{
    if(close)await panel.getByRole('option').click();
    return '已读';
  });
  expect(await read(true)).toBe('已读');
  expect(await page.locator('#keys').textContent()).toBe('');
  expect(await read(false)).toBe('已读');
  expect(await page.locator('#keys').textContent()).toBe('选择器;');
  expect(await page.locator('#child').isVisible()).toBe(true);
}));

it('选择后仍展开时只向已核实的原 combobox 发送一次 Escape',()=>detail(async page=>{
  await page.getByRole('option',{includeHidden:true}).evaluate(n=>n.setAttribute('onclick','combo.focus()'));
  await choose(page.locator('#type'),'pageRecord','页记录',page.mainFrame(),1500);
  expect(await page.locator('#keys').textContent()).toBe('选择器;');
  expect(await page.locator('#panel').isHidden()).toBe(true);
  expect(await page.locator('#child').isVisible()).toBe(true);
}));

it('下拉被替换或原控件失去焦点或弹出新窗时不发送 Escape',async()=>{
  for(const reason of ['替换','焦点','新窗','其他归属'])await detail(async page=>{
    await expect(withChoicePanel(page.locator('#type'),page.mainFrame(),1500,async panel=>{
      await panel.evaluate((node,reason)=>{
        const box=document.getElementById('combo')!;
        if(reason==='替换')node.replaceWith(node.cloneNode(true));
        if(reason==='焦点')box.blur();
        if(reason==='新窗')document.body.insertAdjacentHTML('beforeend','<div role="dialog">核对信息</div>');
        if(reason==='其他归属')box.setAttribute('aria-controls','other');
      },reason);
    })).rejects.toThrow(reason==='替换'?'面板已被替换':'下拉归属或焦点已变化');
    expect(await page.locator('#keys').textContent()).toBe('');
    expect(await page.locator('#panel').isVisible()).toBe(true);
    expect(await page.locator('#child').isVisible()).toBe(true);
  });
},12000);

it('交还的展开面板只读复用，不能借该面板选择或读取其他控件',()=>detail(async page=>{
  await page.locator('#trigger').click();
  const root=page.locator('#type');
  expect(await withChoicePanel(root,page.mainFrame(),1500,panel=>panel.innerText())).toBe('页记录');
  await expect(choose(root,'pageRecord','页记录',page.mainFrame(),1500)).rejects.toThrow('已有下拉弹层');
  await page.locator('#combo').evaluate(n=>n.setAttribute('aria-controls','other'));
  await expect(withChoicePanel(root,page.mainFrame(),1500,panel=>panel.innerText())).rejects.toThrow('无法核实归属');
  expect(await page.locator('#keys').textContent()).toBe('');
  expect(await page.locator('#panel').isVisible()).toBe(true);
}));

function picker(kind:'blur'|'outside'|'wrong'|'unknown'){
  return `<div id="dialogBox" class="layui-layer">
    <div class="layui-layer-title">新增</div>
    <div class="ant-form-item">
      <div class="ant-form-item-label"><label for="combo">文件类型</label></div>
      <div controlid="FileTypeId"><div class="ant-select">
        <div class="ant-select-selector" onclick="show()">
          <input id="combo" role="combobox" class="ant-select-selection-search-input" ${kind==='outside'?'readonly':''}
            oninput="log.textContent+='重查;'"
            aria-expanded="false" aria-controls="rows">
          <span id="chosen" class="ant-select-selection-item"></span>
        </div>
      </div></div>
    </div>
    <button onclick="log.textContent+='保存;'">保存</button>
  </div>
  <div hidden id="panel" class="ant-select-dropdown">
    ${kind==='outside'?`<div role="tree" id="rows">
      <div role="treeitem"><span class="ant-select-tree-title" onclick="pick()">质量部</span></div></div>`:
      `<table id="rows"><thead><tr><th>文件类型</th></tr></thead><tbody><tr><td>产品部</td></tr>
        <tr onclick="pick()"><td>质量部</td></tr><tr><td>质量体系</td></tr></tbody></table>`}
  </div>
  <output id="log"></output><script>
    function show(){combo.focus();combo.setAttribute('aria-expanded','true');panel.hidden=false;log.textContent+='展开;'}
    function pick(){
      log.textContent+='选中;';
      chosen.textContent='${kind==='wrong'?'质量体系':'质量部'}';
      combo.focus();
      combo.setAttribute('aria-expanded','${kind==='outside'}');
      ${kind==='unknown'?`document.body.insertAdjacentHTML('beforeend','<div role="dialog">弹窗</div>')`:''}
    }
    combo.onblur=()=>{if(chosen.textContent){log.textContent+='失焦;';if(${kind==='blur'})panel.hidden=true}};
    document.onmousedown=e=>{
      if(e.target.classList.contains('layui-layer-title')){log.textContent+='标题;';panel.hidden=true}
    };
    document.onkeydown=e=>{if(e.key==='Escape'){log.textContent+='错误按键;';dialogBox.hidden=true}};
  </script>`;
}

it('S01 质量部已唯一回显时只失焦收起同窗表格；树下拉保持展开时仅点击无交互窗标题',()=>detail(async page=>{
  for(const kind of ['blur','outside'] as const){
    await page.setContent(picker(kind));
    await choose(page.locator('[controlid=FileTypeId]'),'controlled','质量部',page.mainFrame(),1800);
    expect(await page.locator('#chosen').innerText()).toBe('质量部');
    expect(await page.locator('#log').innerText()).toBe(kind==='blur'?'展开;选中;失焦;':'展开;选中;失焦;标题;');
    expect(await page.locator('#panel').isVisible()).toBe(false);
    expect(await page.locator('#dialogBox').isVisible()).toBe(true);
  }
}),12000);

it('表格选中值不匹配或已换窗时保留现场，不失焦、不重复点选、不按键',()=>detail(async page=>{
  for(const kind of ['wrong','unknown'] as const){
    await page.setContent(picker(kind));
    await expect(choose(page.locator('[controlid=FileTypeId]'),'controlled','质量部',page.mainFrame(),1800))
      .rejects.toThrow(kind==='wrong'?'未核实唯一目标':'弹层或控件已变化');
    expect(await page.locator('#log').innerText()).toBe('展开;选中;');
    expect(await page.locator('#panel').isVisible()).toBe(true);
  }
}),12000);
