<template>
  <el-dialog v-model="visible" width="min(920px, 94vw)" destroy-on-close>
    <template #header>
      <div>
        <h2>{{ t('runDialog.title') }}</h2>
        <span class="muted">{{ scenario?.name }} · {{ requiresDataset ? t('runDialog.subtitleWithData') : t('runDialog.subtitle') }}</span>
      </div>
    </template>
      <el-steps :active="requiresDataset ? step : Math.min(step, 1)" finish-status="success" simple>
      <el-step :title="t('runDialog.stepConfig')" />
      <el-step v-if="requiresDataset" :title="t('runDialog.stepData')" />
      <el-step :title="t('runDialog.stepConfirm')" />
    </el-steps>
    <div class="dialog-body" v-loading="loading">
      <template v-if="step === 0">
        <el-form label-position="top" class="config-grid">
          <el-form-item :label="t('runDialog.executionEnvironment')">
            <el-select :model-value="form.environment" :placeholder="t('app.noEnvironment')" disabled>
              <el-option v-for="env in store.environments" :key="env.key" :label="env.name" :value="env.key" />
            </el-select>
          </el-form-item>
          <el-form-item :label="t('runDialog.executionMode')">
            <el-radio-group v-model="form.executionMode">
              <el-radio-button value="ui">{{ t('executionMode.ui') }}</el-radio-button>
              <el-radio-button value="headed">{{ t('executionMode.headedFull') }}</el-radio-button>
              <el-radio-button value="headless">{{ t('executionMode.headlessFull') }}</el-radio-button>
            </el-radio-group>
          </el-form-item>
          <el-form-item :label="t('runDialog.startDelayLabel')">
            <el-input-number v-model="form.startDelaySeconds" :min="0" :max="3600" :precision="0" :value-on-clear="0" />
          </el-form-item>
        </el-form>
        <div class="preflight">
          <div
            v-for="check in preflight.checks"
            :key="check.type"
            :class="['check', check.ready ? 'ok' : 'warn']"
          >
            <el-icon><CircleCheck v-if="check.ready" /><Warning v-else /></el-icon>
            <div>
              <strong>{{ check.label }}</strong>
              <span>{{ check.ready ? t('runDialog.ready') : check.action }}</span>
            </div>
          </div>
        </div>
        <el-alert
          v-if="blockingChecks.length"
          :title="t('runDialog.fixFirst', { actions: blockingChecks.map((item) => item.action).join(t('common.listSeparator')) })"
          type="warning"
          show-icon
          :closable="false"
        />
      </template>
      <template v-else-if="step === 1 && requiresDataset">
        <section class="run-data-section" :aria-label="t('runDialog.stepData')">
          <div class="data-toolbar">
            <el-select
              v-if="datasets.length"
              :model-value="form.datasetId"
              :disabled="loading"
              :placeholder="t('scenarioDrawer.loadSavedData')"
              @change="loadDataset"
            >
              <el-option
                v-for="item in datasets"
                :key="item.id"
                :label="formatDatasetLabel(item)"
                :value="item.id"
              />
            </el-select>
            <el-button :icon="Refresh" :disabled="loading || !defaultDataset" @click="loadDataset(defaultDataset.id)">{{ t('scenarioDrawer.chooseDefaultData') }}</el-button>
            <el-upload ref="uploadRef" :disabled="loading" :auto-upload="false" :show-file-list="false" accept=".json,.csv,.xlsx" :on-change="previewDataFile">
              <el-button :icon="Upload" :disabled="loading">{{ t('scenarioDrawer.importData') }}</el-button>
            </el-upload>
            <el-button
              tag="a"
              :href="`/api/scenarios/${encodeURIComponent(scenario.key)}/template.xlsx`"
              download
              :icon="Download"
            >{{ t('scenarioDrawer.downloadTemplate') }}</el-button>
          </div>
          <div class="data-toolbar">
            <el-input
              :model-value="form.dataName"
              :disabled="loading"
              :placeholder="t('scenarioDrawer.datasetName')"
              :aria-label="t('scenarioDrawer.datasetName')"
              @update:model-value="renameData"
            />
            <el-button :icon="Plus" :disabled="loading" @click="addRow">{{ t('scenarioDrawer.addRow') }}</el-button>
            <el-button :disabled="loading" @click="generate(false)">{{ t('runDialog.generateSample') }}</el-button>
            <el-button :disabled="loading" @click="generate(true)">{{ t('scenarioDrawer.aiGenerate') }}</el-button>
          </div>
          <TestDataTable :rows="rows" :columns="columns" :required="required" :disabled="loading" @edit="editCell" @remove="removeRow" @paste="pasteRows" />
          <el-text type="info" class="data-count">{{ t('common.rowsCount', { count: rows.length }) }}</el-text>
        </section>
      </template>
      <template v-else>
        <el-descriptions :column="2" border>
          <el-descriptions-item :label="t('runDialog.scenario')">{{ scenario.name }}</el-descriptions-item>
          <el-descriptions-item :label="t('common.environment')">{{ environmentName }}</el-descriptions-item>
          <el-descriptions-item :label="t('runDialog.executionLocation')">{{ t('runDialog.localMachine') }}</el-descriptions-item>
          <el-descriptions-item :label="t('common.mode')">{{ modeLabel }}</el-descriptions-item>
          <el-descriptions-item :label="t('runDialog.startDelay')">
            {{ form.startDelaySeconds ? t('runDialog.startDelayDuration', { seconds: form.startDelaySeconds }) : t('runDialog.startImmediately') }}
          </el-descriptions-item>
          <el-descriptions-item :label="t('runDialog.stepData')">{{ requiresDataset ? dataLabel : t('runDialog.noTestData') }}</el-descriptions-item>
        </el-descriptions>
        <el-alert
          :title="t('runDialog.afterRunHint')"
          type="info"
          show-icon
          :closable="false"
        />
      </template>
    </div>
    <template #footer>
      <el-button :disabled="loading" @click="visible = false">{{ t('common.cancel') }}</el-button>
      <el-button v-if="step" :disabled="loading" @click="back">{{ t('common.back') }}</el-button>
      <el-button v-if="step < confirmStep" type="primary" :disabled="loading || !form.environment || (step === 0 && blockingChecks.length > 0)" @click="next">{{ t('common.next') }}</el-button>
      <el-button v-else type="primary" :disabled="!form.environment" :loading="loading" @click="run">{{ t('runDialog.startRun') }}</el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { CircleCheck, Download, Plus, Refresh, Upload, Warning } from '@element-plus/icons-vue';
import { api } from '../api';
import { usePlatformStore } from '../stores/platform';
import { useI18n } from '../i18n';
import TestDataTable from './TestDataTable.vue';

const emit = defineEmits(['started']);
const store = usePlatformStore();
const { t } = useI18n();
const visible = ref(false);
const scenario = ref(null);
const step = ref(0);
const datasets = ref([]);
const defaultDataset = computed(() => datasets.value.find((item) => item.isDefault));
const rows = ref([]);
const preflight = ref({ checks: [] });
const loading = ref(false);
const uploadRef = ref();
const form = ref({
  environment: '',
  executionLocation: 'server',
  executionMode: 'ui',
  startDelaySeconds: 0,
  datasetId: '',
  dataName: ''
});
const columns = computed(() => scenario.value?.dataSchema?.columns || []);
const required = computed(() => new Set(scenario.value?.dataSchema?.required || []));
const requiresDataset = computed(() => Boolean(columns.value.length || required.value.size));
const confirmStep = computed(() => requiresDataset.value ? 2 : 1);
const environmentName = computed(
  () => store.environments.find((item) => item.key === form.value.environment)?.name || form.value.environment
);
const dataName = computed(() => form.value.dataName.trim() || `${scenario.value?.name}${t('common.sampleSuffix')}`);
const dataLabel = computed(() => t('common.datasetRowLabel', { name: dataName.value, count: rows.value.length }));
const modeLabel = computed(() => ({
  ui: t('executionMode.ui'),
  headed: t('executionMode.headedFull'),
  headless: t('executionMode.headlessFull')
})[form.value.executionMode]);
const blockingChecks = computed(() =>
  (preflight.value.checks || []).filter((item) => !item.ready && !['dataset', 'dependencies'].includes(item.type))
);

function formatDatasetLabel(item) {
  const name = item.isDefault ? t('scenarioDrawer.defaultDatasetLabel', { name: item.name }) : item.name;
  return t('common.datasetRowLabel', { name, count: item.rowCount || 0 });
}

function blank() {
  return Object.fromEntries(columns.value.map((column) => [column, scenario.value?.dataSchema?.example?.[column] || '']));
}
function addRow() {
  form.value.datasetId = '';
  rows.value.push(blank());
}
function removeRow(index) {
  if (rows.value.length === 1) return ElMessage.warning(t('runDialog.keepOneRow'));
  form.value.datasetId = '';
  rows.value.splice(index, 1);
}
function editCell(index, column, value) {
  form.value.datasetId = '';
  rows.value[index][column] = value;
}
function renameData(name) {
  form.value.datasetId = '';
  form.value.dataName = name;
}
function replaceRows(nextRows, name, datasetId = '') {
  rows.value = nextRows;
  form.value.dataName = name;
  form.value.datasetId = datasetId;
}
function pasteRows(nextRows) {
  replaceRows(nextRows, form.value.dataName);
}
function fetchDataset(datasetId) {
  return api(`/api/scenarios/${scenario.value.key}/datasets/${datasetId}`);
}
async function loadDataset(datasetId) {
  if (!datasetId || loading.value) return;
  loading.value = true;
  try {
    const dataset = await fetchDataset(datasetId);
    replaceRows(dataset.rows, dataset.name, dataset.id);
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    loading.value = false;
  }
}
async function open(item) {
  if (loading.value) return;
  const environment = store.activeEnvironmentKey;
  if (!environment) return ElMessage.warning(t('app.noEnvironment'));
  scenario.value = item;
  step.value = 0;
  rows.value = [];
  form.value = {
    environment,
    executionLocation: 'server',
    executionMode: 'ui',
    startDelaySeconds: 0,
    datasetId: '',
    dataName: `${item.name}${t('common.sampleSuffix')}`
  };
  loading.value = true;
  try {
    [datasets.value, preflight.value] = await Promise.all([
      requiresDataset.value ? api(`/api/scenarios/${item.key}/datasets`) : Promise.resolve([]),
      api(`/api/scenarios/${item.key}/preflight?environment=${encodeURIComponent(environment)}`)
    ]);
    datasets.value = datasets.value.filter((item) => item.validationStatus === 'valid');
    if (defaultDataset.value) {
      const dataset = await fetchDataset(defaultDataset.value.id);
      replaceRows(dataset.rows, dataset.name, dataset.id);
    }
    if (environment !== store.activeEnvironmentKey) return ElMessage.warning(t('runDialog.environmentChanged'));
    visible.value = true;
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    loading.value = false;
  }
}
async function previewDataFile(file) {
  if (!file.raw || loading.value) return;
  const body = new FormData();
  body.append('file', file.raw);
  loading.value = true;
  try {
    const result = await api(`/api/scenarios/${scenario.value.key}/datasets/preview`, { method: 'POST', body });
    replaceRows(result.rows, file.name);
    ElMessage.success(t('scenarioDrawer.rowsLoaded', { count: rows.value.length }));
  } catch (error) {
    ElMessage.error(error.data?.errors?.[0] || error.message);
  } finally {
    uploadRef.value?.clearFiles();
    loading.value = false;
  }
}
async function generate(useLlm) {
  if (loading.value) return;
  loading.value = true;
  try {
    const result = await api(`/api/scenarios/${scenario.value.key}/sample-data`, {
      method: 'POST',
      body: JSON.stringify({ count: 3, useLlm })
    });
    replaceRows(result.rows, `${scenario.value.name}${t('common.sampleSuffix')}`);
    ElMessage.success(useLlm ? t('runDialog.aiFilled') : t('runDialog.sampleFilled'));
  } catch (error) {
    ElMessage.error(error.message);
  } finally {
    loading.value = false;
  }
}
function validateData() {
  if (!requiresDataset.value) return;
  if (!rows.value.length) throw new Error(t('runDialog.needOneRow'));
  for (const [index, row] of rows.value.entries()) {
    for (const field of required.value) {
      if (!String(row[field] ?? '').trim()) throw new Error(t('runDialog.requiredRowField', { row: index + 1, field }));
    }
  }
}
function next() {
  try {
    if (step.value === 1) validateData();
    step.value += 1;
  } catch (error) {
    ElMessage.warning(error.message);
  }
}
function back() {
  step.value -= 1;
}
async function createDataset() {
  if (form.value.datasetId) return form.value.datasetId;
  const body = new FormData();
  body.append('name', dataName.value);
  body.append('file', new Blob([JSON.stringify(rows.value)], { type: 'application/json' }), 'run-data.json');
  return (await api(`/api/scenarios/${scenario.value.key}/datasets`, { method: 'POST', body })).id;
}
async function run() {
  const environment = form.value.environment;
  if (!environment || environment !== store.activeEnvironmentKey) {
    return ElMessage.warning(t('runDialog.environmentChanged'));
  }
  loading.value = true;
  try {
    validateData();
    const id = requiresDataset.value ? await createDataset() : '';
    if (environment !== store.activeEnvironmentKey) return ElMessage.warning(t('runDialog.environmentChanged'));
    const result = await api('/api/runs', {
      method: 'POST',
      body: JSON.stringify({
        scenarioId: scenario.value.id,
        ...(id ? { datasetId: id } : {}),
        environment,
        executionLocation: 'server',
        executionMode: form.value.executionMode,
        startDelaySeconds: form.value.startDelaySeconds
      })
    });
    visible.value = false;
    emit('started', result);
    ElMessage.success(t('runDialog.runCreated'));
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(error.message || error);
  } finally {
    loading.value = false;
  }
}
defineExpose({ open });
</script>

<style scoped>
.run-data-section .data-toolbar { flex-wrap: wrap; }
.run-data-section .data-toolbar :deep(.el-button + .el-button) { margin-left: 0; }
.run-data-section .data-toolbar .el-select,
.run-data-section .data-toolbar .el-input { flex: 0 1 240px; min-width: min(180px, 100%); }
.data-count { display: block; margin-top: 10px; text-align: right; }
</style>
