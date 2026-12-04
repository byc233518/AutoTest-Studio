<template>
  <el-dialog
    v-model="visible"
    :title="editing ? t('scenarioForm.editTitle') : t('scenarioForm.createTitle')"
    class="scenario-form-dialog"
    :width="editing ? 'min(760px, 94vw)' : 'min(900px, 94vw)'"
    top="24px"
    :close-on-click-modal="false"
    :close-on-press-escape="!saving"
    :show-close="!saving"
    destroy-on-close
  >
    <el-form ref="formRef" :model="form" :rules="rules" label-position="top" v-loading="saving">
      <el-tabs v-model="tab" :class="{ 'base-only': editing }">
      <el-tab-pane :label="t('scenarioDrawer.tabBase')" name="base">
      <el-form-item :label="t('scenarioForm.directory')" prop="directory">
        <el-tree-select
          v-model="form.directory"
          class="wide"
          :data="directoryTree"
          :props="directoryTreeProps"
          node-key="directory"
          check-strictly
          filterable
          allow-create
          default-first-option
          :placeholder="t('scenarioForm.directoryPlaceholder')"
          :no-data-text="t('scenarioForm.directoryEmpty')"
          clearable
        >
          <template #default="{ data }">
            <span class="directory-option">
              <el-icon aria-hidden="true"><Folder /></el-icon>
              <span>{{ data.label }}</span>
            </span>
          </template>
        </el-tree-select>
        <div class="field-help">{{ t('scenarioForm.directoryHelp') }}</div>
      </el-form-item>

      <div class="config-grid compact-grid">
        <el-form-item :label="t('scenarioForm.name')" prop="name">
          <el-input v-model="form.name" maxlength="80" show-word-limit />
        </el-form-item>
        <el-form-item :label="t('scenarioForm.key')" prop="key">
          <el-input v-model="form.key" :disabled="editing || Boolean(createdScenario)" :placeholder="t('scenarioForm.keyPlaceholder')" />
        </el-form-item>
        <el-form-item :label="t('scenarioForm.priority')" prop="priority">
          <el-select v-model="form.priority" class="wide">
            <el-option v-for="item in ['P0', 'P1', 'P2', 'P3']" :key="item" :label="item" :value="item" />
          </el-select>
        </el-form-item>
        <el-form-item :label="t('scenarioForm.owner')">
          <el-input v-model="form.owner" />
        </el-form-item>
      </div>

      <el-form-item :label="t('scenarioForm.description')">
        <el-input v-model="form.description" type="textarea" :rows="2" />
      </el-form-item>
      </el-tab-pane>

      <el-tab-pane v-if="!editing" :label="t('scenarioDrawer.tabScript')" name="script" lazy>
        <div class="script-fields">
          <el-form-item :label="t('scenarioDrawer.fileName')">
            <el-input v-model="scriptFileName" :placeholder="`${form.key || 'scenario'}.spec.js`" />
          </el-form-item>
          <el-upload :auto-upload="false" :show-file-list="false" accept=".js,.mjs,.cjs" :on-change="loadScriptFile">
            <el-button :icon="Upload">{{ t('scenarioDrawer.chooseScript') }}</el-button>
          </el-upload>
        </div>
        <el-form-item :label="t('scenarioDrawer.scriptSource')">
          <ScriptEditor v-model="scriptSource" :readonly="saving" />
        </el-form-item>
        <el-divider content-position="left">{{ t('scenarioDrawer.recordingSection') }}</el-divider>
        <div class="recording-fields">
          <el-form-item :label="t('scenarioDrawer.recordEnvironment')">
            <el-select v-model="recordEnvironment">
              <el-option v-for="env in store.environments" :key="env.key" :label="env.name" :value="env.key" />
            </el-select>
          </el-form-item>
          <el-button type="primary" plain :icon="VideoCamera" :disabled="!recordEnvironment || saving" @click="save(true)">
            {{ t('scenarioForm.saveAndRecord') }}
          </el-button>
        </div>
      </el-tab-pane>

      <el-tab-pane v-if="!editing" :label="t('scenarioForm.tabData')" name="data">
      <el-form-item :label="t('scenarioForm.dataFields')">
        <div class="wide schema-editor">
          <el-table :data="form.fields" border max-height="250" size="small">
            <el-table-column :label="t('scenarioForm.fieldName')" min-width="180">
              <template #default="{ row }"><el-input v-model="row.name" :placeholder="t('scenarioForm.fieldNamePlaceholder')" /></template>
            </el-table-column>
            <el-table-column :label="t('scenarioForm.required')" width="72" align="center">
              <template #default="{ row }"><el-checkbox v-model="row.required" /></template>
            </el-table-column>
            <el-table-column :label="t('scenarioForm.exampleValue')" min-width="220">
              <template #default="{ row }"><el-input v-model="row.example" :placeholder="t('scenarioForm.examplePlaceholder')" /></template>
            </el-table-column>
            <el-table-column width="64" align="center">
              <template #default="scope">
                <el-button link type="danger" @click="form.fields.splice(scope.$index, 1)">{{ t('common.remove') }}</el-button>
              </template>
            </el-table-column>
          </el-table>
          <el-button class="add-field" :icon="Plus" @click="addField">
            {{ t('scenarioForm.addField') }}
          </el-button>
        </div>
      </el-form-item>
      <div v-if="namedFields.length" class="data-section">
        <div class="data-toolbar">
          <el-input v-model="datasetName" :placeholder="t('scenarioDrawer.datasetName')" :aria-label="t('scenarioDrawer.datasetName')" />
          <el-button :icon="Plus" @click="addDataRow">{{ t('scenarioDrawer.addRow') }}</el-button>
        </div>
        <el-table :data="dataRows" border max-height="270" size="small" :empty-text="t('scenarioForm.dataEmpty')">
          <el-table-column type="index" width="48" />
          <el-table-column v-for="field in namedFields" :key="field.id" :label="`${field.name}${field.required ? ' *' : ''}`" min-width="140">
            <template #default="{ row }"><el-input v-model="row[field.id]" :aria-label="field.name" /></template>
          </el-table-column>
          <el-table-column width="48" align="center" fixed="right">
            <template #default="scope">
              <el-button link type="danger" :icon="Delete" :title="t('scenarioDrawer.deleteRow')" :aria-label="t('scenarioDrawer.deleteRow')" @click="dataRows.splice(scope.$index, 1)" />
            </template>
          </el-table-column>
        </el-table>
      </div>
      </el-tab-pane>
      </el-tabs>
    </el-form>

    <template #footer>
      <el-button :disabled="saving" @click="visible = false">{{ t('common.cancel') }}</el-button>
      <el-button type="primary" :loading="saving" @click="save()">{{ t('common.savePlain') }}</el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { computed, reactive, ref } from 'vue';
import { Delete, Folder, Plus, Upload, VideoCamera } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { api } from '../api';
import { buildScenarioDirectoryTree } from '../scenario-menu-tree';
import { usePlatformStore } from '../stores/platform';
import { useI18n } from '../i18n';
import ScriptEditor from './ScriptEditor.vue';

const emit = defineEmits(['saved', 'record']);
const store = usePlatformStore();
const { t } = useI18n();
const visible = ref(false);
const editing = ref(false);
const saving = ref(false);
const formRef = ref();
const sourceScenario = ref(null);
const createdScenario = ref(null);
const tab = ref('base');
const scriptSource = ref('');
const scriptFileName = ref('');
const recordEnvironment = ref('');
const datasetName = ref('');
const dataRows = ref([]);
let nextFieldId = 0;
const form = reactive({
  directory: '',
  name: '',
  key: '',
  priority: 'P2',
  owner: '',
  description: '',
  fields: []
});
const directoryTree = computed(() => buildScenarioDirectoryTree(store.scenarios, store.directoryOrder));
const namedFields = computed(() => form.fields.filter((field) => field.name.trim()));
const directoryTreeProps = { value: 'directory', label: 'directory', children: 'children' };
const rules = computed(() => ({
  directory: [
    { required: true, message: t('scenarioForm.validationDirectory'), trigger: ['change', 'blur'] },
    { validator: validateDirectory, trigger: ['change', 'blur'] }
  ],
  name: [{ required: true, message: t('scenarioForm.validationName'), trigger: 'blur' }],
  key: [
    { required: true, message: t('scenarioForm.validationKey'), trigger: 'blur' },
    { pattern: /^[a-z0-9]+(?:-+[a-z0-9]+)*$/, message: t('scenarioForm.validationKeyPattern'), trigger: 'blur' }
  ],
  priority: [{ required: true, message: t('scenarioForm.validationPriority'), trigger: 'change' }]
}));

function normalizeDirectory(value) {
  return String(value || '')
    .split('/')
    .map((item) => item.trim())
    .filter(Boolean)
    .join(' / ');
}

function validateDirectory(_rule, value, callback) {
  const parts = String(value || '').split('/').map((item) => item.trim());
  if (parts.some((item) => !item || item === '.' || item === '..')) callback(new Error(t('scenarioForm.invalidDirectoryParts')));
  else callback();
}

function open(item = null, initialDirectory = '') {
  sourceScenario.value = item;
  editing.value = Boolean(item);
  createdScenario.value = null;
  tab.value = 'base';
  scriptSource.value = '';
  scriptFileName.value = '';
  recordEnvironment.value = store.activeEnvironmentKey;
  datasetName.value = '';
  dataRows.value = [];
  nextFieldId = 0;
  Object.assign(form, {
    directory: item?.directory || item?.module || initialDirectory,
    name: item?.name || '',
    key: item?.key || '',
    priority: item?.priority || 'P2',
    owner: item?.owner || store.user?.displayName || '',
    description: item?.description || '',
    fields: (item?.dataSchema?.columns || []).map((name) => ({
      id: nextFieldId++,
      name,
      required: (item.dataSchema.required || []).includes(name),
      example: item.dataSchema.example?.[name] ?? ''
    }))
  });
  visible.value = true;
}

function addField() {
  form.fields.push({ id: nextFieldId++, name: '', required: false, example: '' });
}

function addDataRow() {
  dataRows.value.push(Object.fromEntries(namedFields.value.map((field) => [field.id, field.example])));
}

async function loadScriptFile(file) {
  try {
    scriptSource.value = await file.raw.text();
    scriptFileName.value = file.name;
  } catch (error) {
    ElMessage.error(error.message);
  }
}

async function save(startRecording = false) {
  if (saving.value) return;
  if (!await formRef.value.validate().catch(() => false)) {
    tab.value = 'base';
    return;
  }
  const fields = form.fields
    .map((item) => ({ ...item, name: item.name.trim() }))
    .filter((item) => item.name);
  if (new Set(fields.map((item) => item.name)).size !== fields.length) {
    tab.value = 'data';
    ElMessage.warning(t('scenarioForm.duplicateField'));
    return;
  }
  const rows = editing.value ? [] : dataRows.value.map((row) => (
    Object.fromEntries(fields.map((field) => [field.name, row[field.id] ?? '']))
  ));
  for (const [index, row] of rows.entries()) {
    const missing = fields.find((field) => field.required && !String(row[field.name]).trim());
    if (missing) {
      tab.value = 'data';
      ElMessage.warning(t('scenarioDrawer.requiredRowField', { row: index + 1, field: missing.name }));
      return;
    }
  }
  const key = form.key.trim();
  const fileName = scriptFileName.value.trim() || `${key}.spec.js`;
  const withScript = !editing.value && Boolean(scriptSource.value.trim());
  if (withScript && !/\.[cm]?js$/i.test(fileName)) {
    tab.value = 'script';
    ElMessage.warning(t('scenarioForm.invalidScriptFile'));
    return;
  }
  const directory = normalizeDirectory(form.directory);
  const body = {
    appId: sourceScenario.value?.appId || '',
    moduleId: sourceScenario.value?.moduleId || '',
    module: directory,
    directory,
    name: form.name.trim(),
    key,
    priority: form.priority,
    owner: form.owner.trim(),
    description: form.description.trim(),
    ...(!editing.value ? { dataSchema: {
      columns: fields.map((item) => item.name),
      required: fields.filter((item) => item.required).map((item) => item.name),
      example: Object.fromEntries(fields.map((item) => [item.name, item.example]))
    } } : {})
  };
  saving.value = true;
  let saveStep = 'base';
  try {
    const updating = editing.value || Boolean(createdScenario.value);
    let result = await api(updating ? `/api/scenarios/${key}` : '/api/scenarios', {
      method: updating ? 'PUT' : 'POST',
      body: JSON.stringify(body)
    });
    if (!editing.value) createdScenario.value = result;
    if (withScript) {
      saveStep = 'script';
      const script = await api(`/api/scenarios/${key}/script`, {
        method: 'PUT', body: JSON.stringify({ fileName, content: scriptSource.value })
      });
      result = { ...result, scriptEntry: script.scriptEntry, dataSchema: script.dataSchema || result.dataSchema };
      createdScenario.value = result;
    }
    if (rows.length && fields.length) {
      saveStep = 'data';
      const data = new FormData();
      data.append('name', datasetName.value.trim() || `${result.name}${t('common.datasetSuffix')}`);
      data.append('makeDefault', 'true');
      data.append('file', new Blob([JSON.stringify(rows)], { type: 'application/json' }), 'manual.json');
      await api(`/api/scenarios/${key}/datasets`, { method: 'POST', body: data });
    }
    visible.value = false;
    emit('saved', result);
    if (startRecording) emit('record', result, recordEnvironment.value);
    ElMessage.success(editing.value ? t('scenarioForm.updated') : t('scenarioForm.created'));
  } catch (error) {
    tab.value = saveStep;
    if (createdScenario.value) {
      emit('saved', createdScenario.value);
      ElMessage.error(t('scenarioForm.partialSave', { message: error.message }));
    } else ElMessage.error(error.message);
  } finally {
    saving.value = false;
  }
}

defineExpose({ open });
</script>

<style scoped>
.compact-grid { gap: 0 16px; }
.field-help { margin-top: 5px; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.4; }
.directory-option { display: flex; min-width: 0; align-items: center; gap: 7px; }
.directory-option > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.schema-editor { min-width: 0; }
.add-field { margin-top: 8px; }
.base-only :deep(> .el-tabs__header) { display: none; }
.script-fields, .recording-fields { display: flex; align-items: flex-end; gap: 10px; margin-bottom: 16px; }
.script-fields .el-form-item, .recording-fields .el-form-item { width: min(340px, 65%); margin: 0; }
.recording-fields .el-select { width: 100%; }
.data-toolbar { display: flex; gap: 10px; margin-bottom: 8px; }
.data-toolbar .el-input { width: min(340px, 65%); }
:global(.scenario-form-dialog) { display: flex; max-height: calc(100vh - 48px); margin-bottom: 24px; flex-direction: column; overflow: hidden; }
:global(.scenario-form-dialog .el-dialog__header),
:global(.scenario-form-dialog .el-dialog__footer) { flex: 0 0 auto; }
:global(.scenario-form-dialog .el-dialog__body) { min-height: 0; padding-top: 12px; padding-bottom: 8px; flex: 1 1 auto; overflow-y: auto; }
</style>
