<template>
  <div class="page">
    <el-card>
      <template #header>
        <div class="card-header">
          <div>
            <h2>{{ t('runs.title') }}</h2>
            <span class="muted">{{ t('runs.subtitle') }}</span>
          </div>
          <div class="runs-toolbar-actions">
            <el-button v-if="hasOlderRuns" :icon="ArrowDown" :loading="loadingOlder" @click="loadOlderRuns">{{ t('runs.loadOlder') }}</el-button>
            <el-button type="danger" plain :disabled="!selectedRuns.length" :loading="cleaning" @click="cleanupRuns">{{ t('runs.cleanup') }}</el-button>
            <el-button :icon="Refresh" @click="store.loadRuns">{{ t('common.refresh') }}</el-button>
          </div>
        </div>
      </template>

      <div class="runs-filter-bar">
        <el-input v-model="filters.keyword" :prefix-icon="Search" :placeholder="t('runs.searchPlaceholder')" clearable />
        <el-select v-model="filters.status" :aria-label="t('runs.statusAria')" :placeholder="t('runs.allStatuses')" clearable>
          <el-option v-for="item in statusOptions" :key="item.value" :label="item.label" :value="item.value" />
        </el-select>
        <el-select v-model="filters.scenarioId" :aria-label="t('runs.scenarioAria')" :placeholder="t('runs.allScenarios')" clearable filterable>
          <el-option v-for="item in store.scenarios" :key="item.id" :label="item.name" :value="item.id" />
        </el-select>
        <el-date-picker
          v-model="filters.dateRange"
          type="daterange"
          value-format="YYYY-MM-DD"
          :range-separator="t('runs.rangeSeparator')"
          :start-placeholder="t('runs.startDate')"
          :end-placeholder="t('runs.endDate')"
          unlink-panels
        />
        <el-button class="reset-filters" :icon="RefreshLeft" @click="resetFilters">{{ t('common.reset') }}</el-button>
      </div>

      <el-table :data="filteredRuns" height="calc(100vh - 285px)" :empty-text="t('runs.empty')" @selection-change="selectedRuns = $event">
        <el-table-column type="selection" width="48" :selectable="isCompleted" />
        <el-table-column prop="runId" :label="t('runs.colRunId')" min-width="210" />
        <el-table-column :label="t('runs.colScenario')" min-width="190">
          <template #default="{ row }">{{ scenarioName(row) }}</template>
        </el-table-column>
        <el-table-column :label="t('runs.colStatus')" width="105">
          <template #default="{ row }"><el-tag :type="statusType(row.status)">{{ statusLabel(row.status) }}</el-tag></template>
        </el-table-column>
        <el-table-column prop="environment" :label="t('runs.colEnvironment')" width="100" />
        <el-table-column :label="t('runs.colLocation')" width="105">
          <template #default="{ row }">{{ store.desktopMode ? t('runs.locationThisPc') : row.executionLocation === 'local' ? t('runs.locationLocal') : t('runs.locationServer') }}</template>
        </el-table-column>
        <el-table-column :label="t('runs.colMode')" width="100">
          <template #default="{ row }">{{ row.executionMode === 'ui' ? t('runs.modeUi') : row.executionMode }}</template>
        </el-table-column>
        <el-table-column prop="startedAt" :label="t('runs.colStartedAt')" min-width="180" />
        <el-table-column :label="t('runs.colResult')" min-width="180">
          <template #default="{ row }"><span class="result-summary">{{ t('runs.resultSummary', { passed: row.businessSummary?.passedRows || 0, failed: row.businessSummary?.failedRows || 0 }) }}</span></template>
        </el-table-column>
        <el-table-column :label="t('runs.colActions')" width="190" fixed="right">
          <template #default="{ row }">
            <el-button type="primary" link @click="detailRef.open(row)">{{ t('runs.viewDetail') }}</el-button>
            <el-button
              type="primary"
              link
              :icon="Download"
              :disabled="['queued', 'running'].includes(row.status)"
              @click="reportRef.open(row)"
            >{{ t('runs.exportReport') }}</el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-card>
    <RunDetailDrawer ref="detailRef" />
    <RunReportDialog ref="reportRef" />
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { ArrowDown, Download, Refresh, RefreshLeft, Search } from '@element-plus/icons-vue';
import { api } from '../api';
import { createRunFilters, filterRuns } from '../run-filters.mjs';
import { usePlatformStore } from '../stores/platform';
import { useI18n } from '../i18n';
import RunDetailDrawer from '../components/RunDetailDrawer.vue';
import RunReportDialog from '../components/RunReportDialog.vue';
import '../run-filters.css';

const props = defineProps({ scenarioFilter: { type: String, default: '' } });
const store = usePlatformStore();
const { t } = useI18n();
const detailRef = ref();
const reportRef = ref();
const pageSize = 100;
const olderRuns = ref([]);
const loadingOlder = ref(false);
const cleaning = ref(false);
const selectedRuns = ref([]);
const lastPageSize = ref(null);
const hasOlderRuns = computed(() => (lastPageSize.value ?? store.runs.length) === pageSize);
const runs = computed(() => {
  const currentIds = new Set(store.runs.map((item) => item.runId));
  return [...store.runs, ...olderRuns.value.filter((item) => !currentIds.has(item.runId))];
});
const filters = reactive(createRunFilters(props.scenarioFilter));
const statusOptions = computed(() => [
  { label: t('status.queued'), value: 'queued' },
  { label: t('status.running'), value: 'running' },
  { label: t('status.passed'), value: 'passed' },
  { label: t('status.failed'), value: 'failed' },
  { label: t('status.skipped'), value: 'skipped' }
]);
const filteredRuns = computed(() => filterRuns(runs.value, store.scenarios, filters));
let timer;

watch(
  () => props.scenarioFilter,
  (value) => Object.assign(filters, createRunFilters(value)),
  { immediate: true }
);
watch(() => store.runs, (current, previous) => {
  if (lastPageSize.value === null && !loadingOlder.value) return;
  const known = new Set([...current, ...olderRuns.value].map((item) => item.runId));
  olderRuns.value = [...previous.filter((item) => !known.has(item.runId)), ...olderRuns.value];
});
onMounted(() => {
  timer = setInterval(() => {
    if (store.runs.some((run) => ['queued', 'running'].includes(run.status))) store.loadRuns();
  }, 3000);
});
onBeforeUnmount(() => clearInterval(timer));

async function loadOlderRuns() {
  const cursor = runs.value.at(-1)?.runId;
  if (!cursor || loadingOlder.value) return;
  loadingOlder.value = true;
  try {
    const page = await api(`/api/runs?before=${encodeURIComponent(cursor)}&limit=${pageSize}`);
    olderRuns.value = [...olderRuns.value, ...page];
    lastPageSize.value = page.length;
  } catch (error) {
    ElMessage.error(error.message || t('runs.loadOlderFailed'));
  } finally {
    loadingOlder.value = false;
  }
}
async function cleanupRuns() {
  if (!selectedRuns.value.length || cleaning.value) return;
  try {
    await ElMessageBox.confirm(t('runs.cleanupConfirm', { count: selectedRuns.value.length }), t('runs.cleanupTitle'), {
      type: 'warning',
      confirmButtonText: t('common.confirm'),
      cancelButtonText: t('common.cancel')
    });
    cleaning.value = true;
    const result = await api('/api/runs', {
      method: 'DELETE',
      body: JSON.stringify({ runIds: selectedRuns.value.map((run) => run.runId) })
    });
    selectedRuns.value = [];
    olderRuns.value = [];
    lastPageSize.value = null;
    await store.loadRuns();
    ElMessage.success(t('runs.cleanupSuccess', { count: result.deleted }));
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(error.message || t('runs.cleanupFailed'));
  } finally {
    cleaning.value = false;
  }
}

function resetFilters() {
  Object.assign(filters, createRunFilters());
}
function scenarioName(run) {
  return run.scenarioName || store.scenarios.find((scenario) => scenario.id === run.scenarioId)?.name || run.scenarioId;
}
function statusType(status) {
  return ({ passed: 'success', failed: 'danger', running: 'warning', queued: 'info' })[status] || 'info';
}
function statusLabel(status) {
  const key = `status.${status}`;
  const label = t(key);
  return label === key ? status : label;
}
function isCompleted(run) {
  return !['queued', 'running'].includes(run.status);
}
</script>

<style scoped>
.runs-toolbar-actions { display: flex; flex: none; }
</style>
