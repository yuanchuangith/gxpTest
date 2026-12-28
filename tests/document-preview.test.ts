import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { BrowserDriver } from '../src/browser/index.js';
import { previewBinding } from '../src/browser/document-preview.js';
import { home, loadConfig, root } from '../src/config.js';
import type { BrowserOptions } from '../src/types.js';

it('仅标准主文件可使用内置预览，保留已有租户配置和其他审批预览的标定缺口',()=>{
  const {components}=loadConfig(join(root,'config/environments.example.json')).browser;
  expect(previewBinding(components,'previewMain')?.readySelector).toContain('pdf-canvas-container');
  expect(previewBinding(components,'departmentFile')).toBeUndefined();
  expect(previewBinding({mainUpload:{selector:'#other'}},'previewMain')).toBeUndefined();
  expect(previewBinding({mainUpload:{...components.mainUpload,frame:'#nested'}},'previewMain')).toBeUndefined();
  for(const spec of [{selector:'#open'},{readySelector:'#ready',closePreviewSelector:'#close'}])
    expect(previewBinding({...components,previewMain:spec},'previewMain')).toBe(spec);
});

it('原页上传并核验新增和修订主文件，拒绝空画布、旧窗口、错版、错单与加载失败',async()=>{
  let mode='ok',opens=0;
  const server=createServer((req,res)=>{
    const url=new URL(req.url!,'http://localhost');
    if(url.pathname.startsWith('/api/Previewer/file/session/')){
      res.writeHead(mode==='fail'?403:200,{'Content-Type':'application/pdf'});
      res.end('fixture');
      return;
    }
    res.setHeader('Content-Type','text/html;charset=utf-8');
    if(url.pathname==='/previewer.html'){
      opens++;
      res.end(`<title>${mode==='renamed'?'其他文件':'测试正文.docx'}</title>
        <div class="pdf-viewer-container"><div class="pdf-viewer"><div class="pdf-main-container">
        <div class="pdf-page-container" data-page-number="1"><div class="pdf-canvas-container">
        <canvas id="bodyPage"></canvas></div></div></div></div></div>
        <script>
          const surface=bodyPage.getContext('2d');
          surface.fillStyle='white'; surface.fillRect(0,0,300,150);
          fetch('/api/Previewer/file/session/test?fileVerId=${mode==='wrong'?'old':'new'}')
            .then(r=>r.arrayBuffer()).then(()=>setTimeout(()=>{
              if('${mode}'==='blank')return;
              surface.fillStyle='black'; surface.fillText('PDF content',30,50);
              opener?.postMessage('painted',location.origin);
            },120));
        </script>`);
      return;
    }
    res.end(`<b id="user">maker</b><b id="org">测试机构</b>
      <main class="pageContainer_${url.pathname==='/revision'?'documentreversion':'newdocument'}--42">
        <input data-component-key="FileCode" value="A-1">
        <div data-component-key="File"><input type="file" class="react-fine-uploader-file-input">
          <div class="file-upload-ext-file-content">
            <div class="file-upload-ext-file-name" onclick="window.open('/previewer.html?fileVerId=new')"></div>
            <div class="file-upload-ext-file-size"><span></span></div>
          </div>
        </div>
        <div data-component-key="FormList"><div class="file-upload-ext-file-name">不要点我</div></div>
      </main><script>
        document.querySelector('input[type=file]').onchange=e=>{
          document.querySelector('.file-upload-ext-file-name').textContent=e.target.files[0].name;
          setTimeout(()=>document.querySelector('span').textContent='已上传',80);
        };
        window.onmessage=()=>document.body.dataset.painted='yes';
      </script>`);
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const addr=server.address();
  if(!addr||typeof addr==='string')throw Error('missing loopback listener');
  const baseUrl='http://127.0.0.1:'+addr.port;
  const config:BrowserOptions={
    baseUrl,allowedOrigins:[baseUrl],roles:{drafter:{account:'A',identity:'maker'}},orgName:'@login',
    identitySelector:'#user',orgSelector:'#org',profileDir:join(home,'accounts'),fixtureDir:home,
    pages:{revision:'/revision'},components:{mainUpload:{selector:"[data-component-key='File']"},
      fileCode:{selector:'[data-component-key="FileCode"]'}},headless:true,timeoutMs:2500
  };
  const driver=new BrowserDriver(config);
  const guards=[{component:'fileCode',value:'A-1'}],value='测试正文.docx';
  const preview=()=>driver.execute('drafter',{action:'preview',component:'previewMain',guards});
  const upload=()=>driver.execute('drafter',{action:'upload',component:'mainUpload',write:'upload',value,guards});
  try{
    await writeFile(join(home,value),'fixture');
    await driver.login('drafter');
    await driver.session('drafter');
    const page=driver.livePage('maker');
    if(!page||page==='hidden')throw Error('test page unavailable');
    await upload();
    expect(await page.locator('span').innerText()).toBe('已上传');
    await expect(upload()).rejects.toThrow('已经存在');
    await expect(driver.execute('drafter',{action:'preview',component:'previewMain'})).rejects.toThrow('原文件编号');
    await page.locator('input').first().fill('B-1');
    await expect(preview()).rejects.toThrow('目标归属');
    expect(opens).toBe(0);
    await page.locator('input').first().fill('A-1');
    await preview();
    expect(await page.locator('body').getAttribute('data-painted')).toBe('yes');
    expect(page.context().pages()).toHaveLength(1);
    await driver.execute('drafter',{action:'open',component:'revision'});
    await upload();
    await preview();
    expect(opens).toBe(2);
    const old=await page.context().newPage();
    await old.goto(baseUrl+'/previewer.html?fileVerId=new');
    for(const [scenario,reason] of [['blank','未确认绘制'],['wrong','本次主文件版本'],['fail','预览加载失败'],['renamed','文件名不一致']]){
      mode=scenario;
      await expect(preview(),scenario).rejects.toThrow(reason);
      expect(old.isClosed()).toBe(false);
      const remaining=page.context().pages().filter(p=>p!==old&&p!==page);
      expect(remaining).toHaveLength(1);
      await remaining[0].close();
    }
    expect(opens).toBe(7);
  }finally{
    await driver.close();
    server.close();
  }
},45000);
