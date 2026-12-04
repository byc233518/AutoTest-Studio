import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = (file) => readFile(file, 'utf8');

test('脚本编辑器使用 CodeMirror 并通过事务同步外部值', async () => {
  const source = await read('frontend/src/components/ScriptEditor.vue');
  assert.match(source, /EditorView/);
  assert.match(source, /javascript\(\)/);
  assert.match(source, /searchKeymap/);
  assert.match(source, /defaultKeymap/);
  assert.match(source, /historyKeymap/);
  assert.match(source, /defineModel|modelValue/);
  assert.match(source, /readonly/);
  assert.match(source, /errors/);
  assert.match(source, /view\.destroy\(\)/);
  assert.match(source, /dispatch\(/);
  assert.doesNotMatch(source, /new EditorView[\s\S]*watch\([^\n]*source[\s\S]*new EditorView/);
});

test('脚本编辑器提供行号、括号匹配、格式化和语法诊断', async () => {
  const [editor, drawer] = await Promise.all([
    read('frontend/src/components/ScriptEditor.vue'),
    read('frontend/src/components/ScenarioDrawer.vue')
  ]);
  assert.match(editor, /lineNumbers/);
  assert.match(editor, /bracketMatching/);
  assert.match(editor, /formatScript/);
  assert.match(editor, /parse|syntax/i);
  assert.match(editor, /diagnostic|lint|语法错误/i);
  assert.match(drawer, /savedScriptSource/);
  assert.match(drawer, /scriptDirty/);
  assert.match(drawer, /scenarioDrawer\.unsaved/);
  assert.doesNotMatch(drawer, /comparePublished/);
});

test('录制复核、合约同步和发布版本组件包含完整 API 闭环', async () => {
  const [review, sync, releases] = await Promise.all([
    read('frontend/src/components/RecordingReviewDialog.vue'),
    read('frontend/src/components/SchemaSyncDialog.vue'),
    read('frontend/src/components/ScenarioReleases.vue')
  ]);
  assert.match(review, /recording\.stepFields/);
  assert.match(review, /recording\.stepAssertions/);
  assert.match(review, /recording\.stepPreview/);
  assert.match(review, /\/api\/recordings\/\$\{[^}]+\}\/apply/);
  assert.match(review, /analysis/);
  assert.match(review, /fields/);
  assert.match(review, /assertions/);
  assert.match(sync, /GET|api\(/);
  assert.match(sync, /\/api\/scenarios\/\$\{[^}]+\}\/contract/);
  assert.match(sync, /resolution/);
  assert.match(sync, /platform/);
  assert.match(sync, /script/);
  assert.match(sync, /merge/);
  assert.match(sync, /mappings/);
  assert.match(sync, /conflicts/);
  assert.match(sync, /migrationRequired/);
  assert.match(releases, /publish/);
  assert.match(releases, /releases/);
  assert.match(releases, /compare/);
  assert.match(releases, /restore/);
  assert.match(releases, /draft/);
});

test('编辑用例的默认测试数据与基本信息、脚本录制同级', async () => {
  const source = await read('frontend/src/components/ScenarioDrawer.vue');
  assert.deepEqual([...source.matchAll(/<el-tab-pane[^>]+name="([^"]+)"/g)].map((match) => match[1]), ['base', 'data', 'record']);
  const basePane = source.match(/name="base">([\s\S]*?)<\/el-tab-pane>/)?.[1];
  const dataPane = source.match(/name="data">([\s\S]*?)<\/el-tab-pane>/)?.[1];
  assert.doesNotMatch(basePane, /<TestDataTable/);
  assert.match(dataPane, /<TestDataTable :rows="dataRows"/);
  assert.match(dataPane, /loadDataset\(defaultDataset\.id\)/);
  assert.match(dataPane, /@paste="pasteDataRows"/);
  assert.match(source, /if \(defaultDataset\.value\) await loadDataset\(defaultDataset\.value\.id\)/);
  assert.match(source, /datasets\/preview[\s\S]*?dataRows\.value = result\.rows/);
  assert.match(source, /ScriptEditor/);
  assert.match(source, /RecordingReviewDialog/);
  assert.match(source, /SchemaSyncDialog/);
  assert.match(source, /DatasetMigrationDialog/);
  assert.match(source, /@migration-required="schemaMigrationRequired"/);
  assert.doesNotMatch(source, /ScenarioReleases|publishCurrent/);
  assert.doesNotMatch(source, /desktopLaunchUrl/);
  assert.doesNotMatch(source, /下载免安装录制器/);
  assert.doesNotMatch(source, /复制录制码/);
  assert.match(source, /scenarioDrawer\.refreshStatus/);
  assert.match(source, /analysis/);
});

test('用例工作区头部只保留脚本、字段摘要和执行操作', async () => {
  const source = await read('frontend/src/components/ScenarioDrawer.vue');
  assert.match(source, /scenarioDrawer\.currentScript/);
  assert.match(source, /scenarioDrawer\.fieldCount/);
  assert.match(source, /RunDialog/);
  assert.match(source, /runRef\.open\(scenario/);
  assert.doesNotMatch(source, /recentRun|tabRuns|publishNow/);
  assert.match(source, /RunDetailDrawer/);
});

test('草稿执行按钮仍使用统一 RunDialog 且不按状态禁用', async () => {
  const source = await read('frontend/src/views/ScenariosView.vue');
  assert.match(source, /RunDialog/);
  assert.match(source, /@click="runRef\.open\(row\)"/);
  assert.doesNotMatch(source, /:disabled="row\.status==='draft'"/);
});

test('用例目录使用桌面树形选择且不保留手机专用选择器', async () => {
  const source = await read('frontend/src/views/ScenariosView.vue');
  assert.match(source, /buildScenarioDirectoryTree/);
  assert.match(source, /findScenarioTreeNode/);
  assert.match(source, /<el-tree/);
  assert.match(source, /class="scenario-layout directory-layout"/);
  assert.doesNotMatch(source, /mobile-category-select/);
  assert.doesNotMatch(source, /flattenCategoryOptions/);
});

test('保存结果直接合并到用例目录并重新计算就绪度', async () => {
  const [view, drawer, store] = await Promise.all([
    read('frontend/src/views/ScenariosView.vue'),
    read('frontend/src/components/ScenarioDrawer.vue'),
    read('frontend/src/stores/platform.js')
  ]);
  assert.match(view, /@changed="handleCatalogChanged"/);
  assert.match(view, /@saved="handleCatalogChanged"/);
  assert.match(view, /store\.mergeScenario\(nextScenario\)/);
  assert.match(view, /await store\.loadCatalog\(\)/);
  assert.match(view, /ElMessage\.error/);
  assert.doesNotMatch(view, /@(?:changed|saved)="store\.loadCatalog\(\)"/);
  assert.match(drawer, /emit\('changed', scenario\.value\)/);
  assert.match(store, /function mergeScenario\(next\)/);
});

test('新建用例继承目录并支持保存脚本、默认数据和启动录制', async () => {
  const [view, form] = await Promise.all([
    read('frontend/src/views/ScenariosView.vue'),
    read('frontend/src/components/ScenarioFormDialog.vue')
  ]);
  assert.match(view, /formRef\.value\.open\(null, selectedNode\.value\?\.directory/);
  assert.match(view, /startRecording: true/);
  assert.deepEqual([...form.matchAll(/<el-tab-pane[^>]+name="([^"]+)"/g)].map((match) => match[1]), ['base', 'script', 'data']);
  assert.match(form, /<ScriptEditor v-model="scriptSource"/);
  assert.match(form, /data\.append\('makeDefault', 'true'\)/);
  assert.match(form, /emit\('record', result, recordEnvironment\.value\)/);
});

test('用例目录加载期间显示 Loading 且只请求用例和环境目录', async () => {
  const [view, store] = await Promise.all([
    read('frontend/src/views/ScenariosView.vue'),
    read('frontend/src/stores/platform.js')
  ]);
  const loadCatalogSource = store.match(/async function loadCatalog\(\)[\s\S]*?(?=async function loadRuns)/)?.[0] || '';
  assert.match(view, /v-loading="store\.loading"/);
  assert.match(view, /:element-loading-text="t\('scenarios\.loading'\)"/);
  assert.match(view, /:aria-busy="store\.loading"/);
  assert.match(loadCatalogSource, /catalogLoadCount \+= 1/);
  assert.match(loadCatalogSource, /loading\.value = true/);
  assert.match(loadCatalogSource, /Promise\.all\(\[api\('\/api\/scenarios'\), api\('\/api\/environments'\)\]\)/);
  assert.doesNotMatch(loadCatalogSource, /\/api\/(?:apps|modules)/);
  assert.match(loadCatalogSource, /finally\s*\{/);
  assert.match(loadCatalogSource, /catalogLoadCount -= 1/);
  assert.match(loadCatalogSource, /loading\.value = catalogLoadCount > 0/);
});
