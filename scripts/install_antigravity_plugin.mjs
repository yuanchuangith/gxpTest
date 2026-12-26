import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginDir = path.join(homedir(), '.gemini', 'config', 'plugins', 'gxp-auto-test');

const manifest = {
  name: 'gxp-auto-test',
  displayName: 'GXP 自动化测试 (CpmTest)',
  version: JSON.parse(readFileSync(path.join(root,'package.json'), 'utf8')).version,
  description:
    '优先用常驻 Playwright 快测单个 GXP 动作或页面、批量执行验收清单，核对 Look 与实时进度；内置 browser 子代理处理预览、排版和原生排查。',
  author: {
    name: 'Local developer'
  },
  suggestedPrompts: [
    '用 gxp-test 核对本次 GXP 改动的测试范围和前置条件，先生成计划',
    '用 gxp-test 检查专用浏览器会话和清单执行方式',
    '用 gxp-test 列出未解决的测试问题，结合截图和报告给出修复建议'
  ]
};

const mcpConfig = {
  mcpServers: {
    cpmtest: {
      command: 'node',
      env: { CPMTEST_HOST: 'antigravity' },
      args: [path.join(pluginDir, 'scripts', 'start_mcp.mjs')]
    }
  }
};

const pluginFiles = [
  'scripts/start_mcp.mjs',
  'dist/adapters/native-ui.js',
  'skills/gxp-test/SKILL.md',
  'skills/gxp-test/references/operations.md',
  'skills/gxp-test/references/business-map-guide.md',
  'skills/gxp-test/references/pilots.md',
  'skills/gxp-test/references/acceptance.md'
];

const browserGuide = 'scripts/antigravity/browser.md';
for (const rel of [...pluginFiles, browserGuide, 'dist/mcp/index.js', 'dist/cli/index.js']) {
  const full = path.join(root, rel);
  if (!existsSync(full)) {
    throw new Error(`缺少必需文件，请先在项目目录执行 npm run build：${full}`);
  }
}

if(existsSync(pluginDir)){
  const current=JSON.parse(readFileSync(path.join(pluginDir,'plugin.json'),'utf8'));
  if(current.name!==manifest.name)throw new Error('目标目录不是 GXP 自动化测试插件');
  const stamp=new Date().toISOString().replaceAll(/[:.]/g,'-');
  const backup=path.join(process.env.LOCALAPPDATA??homedir(),'GxpCpmTest','backups','antigravity-'+stamp);
  cpSync(pluginDir,backup,{recursive:true,force:false,errorOnExist:true});
}
mkdirSync(pluginDir, { recursive: true });
writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
writeFileSync(path.join(pluginDir, 'mcp_config.json'), JSON.stringify(mcpConfig, null, 2) + '\n', 'utf8');
writeFileSync(
  path.join(pluginDir, 'README.md'),
  `# GXP 自动化测试插件 (gxp-auto-test)\n\n本插件指向本地源码仓库 \`${root}\`，提供 \`gxp-test\` 技能与 \`cpmtest\` MCP 服务。\n\n在源码修改后重新构建并同步：\n\n\`\`\`powershell\nnpm run build\nnode scripts/install_antigravity_plugin.mjs\n\`\`\`\n`,
  'utf8'
);

for (const rel of pluginFiles) {
  const dest = path.join(pluginDir, rel);
  mkdirSync(path.dirname(dest), { recursive: true });
  copyFileSync(path.join(root, rel), dest);
}
writeFileSync(path.join(pluginDir,'scripts','project.json'), JSON.stringify({project:root},null,2)+'\n','utf8');
copyFileSync(path.join(root, browserGuide), path.join(pluginDir, 'skills/gxp-test/references/browser.md'));
console.log(JSON.stringify({ installed: true, version:manifest.version, pluginDir, sourceRoot: root, mcpServer: 'cpmtest' }, null, 2));
