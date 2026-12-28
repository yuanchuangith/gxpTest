import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (base, file) => readFileSync(path.join(base, file), 'utf8').replaceAll('\r\n', '\n');
const version = JSON.parse(read(root, 'package.json')).version;
const skill = 'skills/gxp-test/SKILL.md';
const refs = 'skills/gxp-test/references/';
const rules = ['执行模式', '默认自审', '电子签名与审计留痕', '凭据安全', '任务级自动执行', '不切换浏览器'];
const main = read(root, skill);
const codexGuide = refs+'browser.md';
const antigravityGuide = 'scripts/antigravity/browser.md';

function install(exe, args) {
  const output = execFileSync(exe, args, {
    cwd: root, encoding: 'utf8', windowsHide: true, timeout: 180000, stdio: ['ignore','pipe','inherit']
  });
  return JSON.parse(output);
}

function verify(name, dir, manifest, expected, guide) {
  const actual = JSON.parse(read(dir, manifest)).version;
  if (actual !== expected) throw new Error(`${name} 版本差异：${actual} ≠ ${expected}`);
  console.log(`${name} ${actual}`);
  for (const rule of rules) {
    const line = text => text.split('\n').find(s => s.includes(rule));
    const same = line(main) === line(read(dir, skill));
    console.log(`  ${rule}：${same ? '一致' : '存在差异'}`);
    if (!same) throw new Error(`${name} 关键规则不一致：${rule}`);
  }
  const codex=name==='Codex';
  const config=JSON.parse(read(dir,codex?'.mcp.json':'mcp_config.json'));
  const host=config.mcpServers[codex?'gxp-test':'cpmtest'].env?.CPMTEST_HOST;
  if(host!==name.toLowerCase())throw new Error(name+' MCP 宿主不匹配');
  const project=JSON.parse(read(dir,'scripts/project.json')).project;
  if(path.resolve(project)!==path.resolve(root))throw new Error(name+' MCP 未指向本次构建的项目');
  const common=[skill, refs+'operations.md', refs+'business-map-guide.md',refs+'pilots.md',refs+'acceptance.md',
    refs+'browser.md','scripts/start_mcp.mjs','dist/adapters/native-ui.js'];
  for (const file of common) {
    const source = read(root, file === refs+'browser.md' ? guide : file);
    const installed = read(dir, file);
    if (source !== installed) {
      const lines = installed.split('\n');
      const index = source.split('\n').findIndex((line,i) => line !== lines[i]);
      throw new Error(`${name} ${file}:${index < 0 ? source.split('\n').length+1 : index+1} 与源文件不同`);
    }
  }
  console.log('  操作手册、业务地图、宿主浏览器指引：一致');
}

if (!main.includes(`version: "${version}"`) || JSON.parse(read(root,'.codex-plugin/plugin.json')).version !== version) {
  throw new Error('请统一 package.json、技能和插件版本');
}
for (const rule of rules) {
  if (!main.includes(rule)) throw new Error('源技能缺少关键规则：'+rule);
}
for (const [guide,native] of [[codexGuide,'tab.playwright.domSnapshot()'],[antigravityGuide,'webview_browser']]) {
  const content=read(root,guide);
  for(const key of ['test_task','start_test_run','NEEDS_BATCH','NEEDS_NATIVE',native]){
    if(!content.includes(key))throw new Error(guide+' 缺少浏览器指引：'+key);
  }
}
install('python',['-X','utf8','-B','scripts/install_codex_plugin.py','--dry-run']);
const antigravity = install(process.execPath, ['scripts/install_antigravity_plugin.mjs']);
verify('Antigravity', antigravity.pluginDir, 'plugin.json', version, antigravityGuide);
const codex = install('python', ['-X','utf8','-B','scripts/install_codex_plugin.py']);
const cache = path.join(process.env.CODEX_HOME || path.join(homedir(),'.codex'),
  'plugins','cache','cpmtest-local','gxp-test',codex.version);
verify('Codex', cache, '.codex-plugin/plugin.json', codex.version, codexGuide);
const nativeServer=JSON.parse(read(antigravity.pluginDir,'mcp_config.json')).mcpServers.cpmtest;
const results=install(process.execPath,['scripts/check_hosts.mjs',path.join(cache,'scripts/start_mcp.mjs'),nativeServer.args[0]]);
for(const r of results){
  const status=r.checklist?` · 清单 ${r.checklist} · 原生观察 ${r.observation} · 摘要 ${r.bytes} B`:'';
  console.log(`  ${r.host} · MCP 工具 ${r.tools} 项`+status);
}
console.log('刷新两个客户端的插件和 MCP 工具后，新建对话加载新版。');
