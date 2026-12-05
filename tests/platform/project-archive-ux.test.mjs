import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('项目切换器提供整包导出和导入', async () => {
  const [switcher, preload, main, messages] = await Promise.all([
    readFile('frontend/src/components/ProjectSwitcher.vue', 'utf8'),
    readFile('desktop/preload.cjs', 'utf8'),
    readFile('desktop/main.mjs', 'utf8'),
    readFile('frontend/src/i18n/locales/zh-CN.js', 'utf8')
  ]);
  assert.match(messages, /export: '导出项目'/);
  assert.match(messages, /import: '导入项目'/);
  assert.match(switcher, /desktopApi\.exportProjectWithContents/);
  assert.match(switcher, /autotestDesktop\.importProject/);
  assert.match(preload, /exportProject: 'autotest:projects:export-with-contents'/);
  assert.match(main, /exportProject: 'autotest:projects:export-with-contents'/);
  assert.match(preload, /importProject: 'autotest:projects:import'/);
  assert.match(main, /exportActiveProject/);
  assert.match(main, /importProjectArchive/);
  assert.match(messages, /removeFromList: '仅从列表移除'/);
  assert.match(messages, /removeWithFiles: '删除目录并移除'/);
  assert.match(switcher, /autotestDesktop\.removeProject/);
  assert.match(switcher, /deleteFiles/);
  assert.match(main, /deleteProjectDirectory/);
  assert.match(main, /filesDeleted/);
  assert.match(switcher, /project\.id === current\?\.id/);
  assert.match(switcher, /v-else/);
  assert.match(messages, /指定目录/);
  assert.match(messages, /默认保存在安装目录下/);
  assert.match(switcher, /grid-template-columns: 1fr 1fr/);
  assert.match(main, /allocateDefaultProjectRoot/);
  assert.match(main, /resolveWritableProjectsRoot/);
  assert.match(preload, /suggestProjectRoot/);
});

test('项目导出显示持续进度、保存路径并支持定位结果', async () => {
  const [switcher, preload, main] = await Promise.all([
    readFile('frontend/src/components/ProjectSwitcher.vue', 'utf8'),
    readFile('desktop/preload.cjs', 'utf8'),
    readFile('desktop/main.mjs', 'utf8')
  ]);
  assert.match(switcher, /role="status"/);
  assert.match(switcher, /:model-value="exportResult.filePath" readonly/);
  assert.match(switcher, /desktopApi\.onProjectExportProgress/);
  assert.match(switcher, /autotestDesktop\.revealExportedProject/);
  assert.match(preload, /ipcRenderer\.removeListener\(projectExportProgress/);
  assert.match(main, /app\.getPath\('downloads'\)/);
  assert.match(main, /filePath !== this\.lastExportedProjectPath/);
});

test('开发版热更新后不会调用旧主进程的整包导出入口', async () => {
  const [switcher, preload] = await Promise.all([
    readFile('frontend/src/components/ProjectSwitcher.vue', 'utf8'),
    readFile('desktop/preload.cjs', 'utf8')
  ]);
  assert.doesNotMatch(preload, /'autotest:projects:export'/);
  assert.match(switcher, /if \(!desktopApi\.exportProjectWithContents\) \{[\s\S]*?exportRestartRequired[\s\S]*?return;/);
  assert.match(switcher, /No handler registered for 'autotest:projects:export-with-contents'/);
});
