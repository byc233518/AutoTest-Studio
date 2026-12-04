<template>
  <el-dialog v-model="visible" :title="t('runs.exportReport')" width="min(460px, 94vw)" append-to-body>
    <div class="report-run">
      <strong>{{ run?.scenarioName || run?.scenarioId }}</strong>
      <span class="muted">{{ run?.runId }}</span>
    </div>
    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" />
    <el-form v-loading="loading" label-position="top" class="report-options" @submit.prevent="download">
      <el-form-item :label="t('runs.reportTemplate')" for="run-report-template">
        <el-select id="run-report-template" v-model="templateId" :disabled="loading || exporting" @change="useTemplateFormat">
          <el-option v-for="item in templates" :key="item.id" :label="item.name" :value="item.id" />
        </el-select>
      </el-form-item>
      <el-form-item :label="t('runs.reportFormat')" for="run-report-format">
        <el-select id="run-report-format" v-model="format" :disabled="loading || exporting">
          <el-option v-for="item in formatOptions" :key="item.value" :label="item.label" :value="item.value" />
        </el-select>
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="visible = false">{{ t('common.cancel') }}</el-button>
      <el-button v-if="!loading && !templates.length" @click="loadTemplates">{{ t('common.refresh') }}</el-button>
      <el-button type="primary" :icon="Download" :loading="exporting" :disabled="loading || !templateId || !format" @click="download">
        {{ t('common.download') }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { ref } from 'vue';
import { Download } from '@element-plus/icons-vue';
import { api } from '../api';
import { useI18n } from '../i18n';

const { t } = useI18n();
const visible = ref(false);
const run = ref(null);
const templates = ref([]);
const formatOptions = ref([]);
const templateId = ref('');
const format = ref('');
const loading = ref(false);
const exporting = ref(false);
const error = ref('');

function useTemplateFormat() {
  format.value = templates.value.find((item) => item.id === templateId.value)?.outputFormat || '';
}

async function loadTemplates() {
  if (loading.value) return;
  loading.value = true;
  error.value = '';
  try {
    const setting = await api('/api/settings/report-templates');
    templates.value = setting.templates;
    formatOptions.value = setting.formatOptions;
    templateId.value = setting.activeTemplateId;
    useTemplateFormat();
  } catch (cause) {
    error.value = cause.message || t('reportTemplates.loadFailed');
  } finally {
    loading.value = false;
  }
}

function open(item) {
  if (exporting.value) return;
  run.value = item;
  templates.value = [];
  formatOptions.value = [];
  templateId.value = '';
  format.value = '';
  visible.value = true;
  void loadTemplates();
}

async function download() {
  if (!run.value || loading.value || exporting.value || !templateId.value || !format.value) return;
  exporting.value = true;
  error.value = '';
  try {
    const query = new URLSearchParams({ templateId: templateId.value, format: format.value });
    const response = await fetch(`/api/runs/${encodeURIComponent(run.value.runId)}/report?${query}`, { credentials: 'include' });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new Error(body?.message || t('runs.exportReportFailed'));
    }
    const filename = response.headers.get('content-disposition')?.match(/filename="([^"]+)"/i)?.[1];
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = filename || `${run.value.runId}-report`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    visible.value = false;
  } catch (cause) {
    error.value = cause instanceof TypeError ? t('runs.exportReportFailed') : cause.message || t('runs.exportReportFailed');
  } finally {
    exporting.value = false;
  }
}

defineExpose({ open });
</script>

<style scoped>
.report-run { display: grid; gap: 4px; margin-bottom: 16px; overflow-wrap: anywhere; }
.report-options { margin-top: 12px; }
.report-options .el-select { width: 100%; }
</style>
