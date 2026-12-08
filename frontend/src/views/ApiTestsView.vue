<template>
  <div class="api-page">
    <el-card class="api-workspace" shadow="never">
      <template #header>
        <div class="api-header">
          <div><h2>{{ t('apiTests.title') }}</h2><span class="muted">{{ t('apiTests.subtitle') }}</span></div>
          <div class="api-actions">
            <el-button :icon="Plus" @click="newRequest">{{ t('apiTests.newRequest') }}</el-button>
            <el-button type="primary" :icon="DocumentChecked" :loading="saving" @click="saveRequest">{{ t('common.save') }}</el-button>
            <el-button type="success" :icon="Promotion" :loading="sending" :disabled="!form.url" @click="sendRequest">{{ t('apiTests.send') }}</el-button>
          </div>
        </div>
      </template>

      <div class="api-layout">
        <aside class="api-sidebar">
          <div class="api-sidebar-title"><strong>{{ t('apiTests.directory') }}</strong><el-button text :icon="Plus" @click="newRequest" /></div>
          <el-input v-model="keyword" clearable :placeholder="t('apiTests.search')" />
          <div v-if="!filteredTests.length" class="api-empty">{{ t('apiTests.empty') }}</div>
          <div v-for="group in groups" :key="group.folder" class="api-group">
            <div class="api-folder">{{ group.folder || t('apiTests.uncategorized') }}</div>
            <button v-for="item in group.items" :key="item.id" class="api-item" :class="{ active: item.id === selectedId }" @click="selectRequest(item)">
              <span class="method" :class="`method-${item.method.toLowerCase()}`">{{ item.method }}</span>
              <span class="api-item-name">{{ item.name }}</span>
            </button>
          </div>
        </aside>

        <main class="api-editor">
          <div class="request-line">
            <el-input v-model="form.name" class="request-name" :placeholder="t('apiTests.namePlaceholder')" />
            <el-select v-model="form.method" class="method-select">
              <el-option v-for="method in methods" :key="method" :label="method" :value="method" />
            </el-select>
            <el-input v-model="form.url" class="url-input" :placeholder="t('apiTests.urlPlaceholder')" @keyup.enter="sendRequest" />
            <el-button type="success" :loading="sending" @click="sendRequest">{{ t('apiTests.send') }}</el-button>
          </div>
          <div class="request-meta">
            <el-input v-model="form.folder" :placeholder="t('apiTests.folderPlaceholder')" />
            <el-select v-model="authType" :placeholder="t('apiTests.auth')" clearable>
              <el-option label="None" value="none" /><el-option label="Bearer Token" value="bearer" /><el-option label="Basic Auth" value="basic" />
            </el-select>
          </div>
          <el-tabs v-model="activeTab" class="request-tabs">
            <el-tab-pane :label="t('apiTests.query')" name="query"><ApiKeyValueEditor v-model="form.query" /></el-tab-pane>
            <el-tab-pane :label="t('apiTests.headers')" name="headers"><ApiKeyValueEditor v-model="form.headers" /></el-tab-pane>
            <el-tab-pane :label="t('apiTests.body')" name="body">
              <div class="body-toolbar"><el-select v-model="form.bodyType" style="width: 150px"><el-option label="JSON" value="json" /><el-option label="Text" value="text" /><el-option label="Form" value="form" /></el-select></div>
              <el-input v-model="form.body" type="textarea" :rows="12" class="body-editor" spellcheck="false" />
            </el-tab-pane>
            <el-tab-pane :label="t('apiTests.assertions')" name="assertions"><ApiAssertionEditor v-model="form.assertions" /></el-tab-pane>
          </el-tabs>
          <div class="editor-footer">
            <el-button type="danger" plain :disabled="!selectedId" @click="deleteRequest">{{ t('common.delete') }}</el-button>
            <span class="muted">{{ t('apiTests.variableHint') }}</span>
          </div>
        </main>

        <section class="api-response">
          <div class="response-title"><strong>{{ t('apiTests.response') }}</strong><span v-if="response" :class="response.status < 400 ? 'success-text' : 'error-text'">{{ response.status }} {{ response.statusText }}</span></div>
          <div v-if="response" class="response-meta"><span>{{ response.duration }} ms</span><span>{{ t('apiTests.responseHeaders') }} {{ Object.keys(response.headers || {}).length }}</span></div>
          <el-tabs v-if="response" v-model="responseTab">
            <el-tab-pane :label="t('apiTests.responseBody')" name="body"><pre class="response-body">{{ formattedResponse }}</pre></el-tab-pane>
            <el-tab-pane :label="t('apiTests.responseHeaders')" name="headers"><pre class="response-body">{{ JSON.stringify(response.headers, null, 2) }}</pre></el-tab-pane>
            <el-tab-pane :label="t('apiTests.assertionResults')" name="assertions"><div v-for="(item, index) in response.assertions" :key="index" class="assertion-result"><el-tag :type="item.passed ? 'success' : 'danger'">{{ item.passed ? 'PASS' : 'FAIL' }}</el-tag><span>{{ item.type }} {{ item.path }} = {{ item.expected }}</span></div><el-empty v-if="!response.assertions?.length" :description="t('apiTests.noAssertions')" /></el-tab-pane>
          </el-tabs>
          <el-empty v-else :description="t('apiTests.responseEmpty')" />
        </section>
      </div>
    </el-card>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { DocumentChecked, Plus, Promotion } from '@element-plus/icons-vue';
import { api } from '../api';
import { useI18n } from '../i18n';
import ApiKeyValueEditor from '../components/ApiKeyValueEditor.vue';
import ApiAssertionEditor from '../components/ApiAssertionEditor.vue';

const props = defineProps({});
const { t } = useI18n();
const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const tests = ref([]), selectedId = ref(''), keyword = ref(''), saving = ref(false), sending = ref(false), response = ref(null);
const activeTab = ref('query'), responseTab = ref('body');
const form = reactive(blankRequest());
const authType = ref('none');

function blankRequest() { return { id: '', name: '', folder: '', method: 'GET', url: '', query: [{ key: '', value: '', enabled: true }], headers: [{ key: '', value: '', enabled: true }], bodyType: 'json', body: '', auth: {}, assertions: [] }; }
const filteredTests = computed(() => tests.value.filter((item) => !keyword.value || `${item.name} ${item.url}`.toLowerCase().includes(keyword.value.toLowerCase())));
const groups = computed(() => Object.values(filteredTests.value.reduce((map, item) => { const folder = item.folder || ''; (map[folder] ||= { folder, items: [] }).items.push(item); return map; }, {})));
const formattedResponse = computed(() => response.value?.json ? JSON.stringify(response.value.json, null, 2) : response.value?.body || '');

onMounted(loadTests);
async function loadTests() {
  const payload = await api('/api/interface-tests');
  tests.value = payload.interfaceTests || [];
  if (tests.value.length) selectRequest(tests.value[0]);
}
function selectRequest(item) { Object.assign(form, JSON.parse(JSON.stringify(item))); selectedId.value = item.id; authType.value = item.auth?.type || 'none'; response.value = null; }
function newRequest() { Object.assign(form, blankRequest()); selectedId.value = ''; authType.value = 'none'; response.value = null; }
async function saveRequest() {
  saving.value = true;
  try {
    form.auth = authType.value === 'none' ? {} : { ...form.auth, type: authType.value };
    const saved = await api(selectedId.value ? `/api/interface-tests/${encodeURIComponent(selectedId.value)}` : '/api/interface-tests', { method: selectedId.value ? 'PUT' : 'POST', body: JSON.stringify(form) });
    const index = tests.value.findIndex((item) => item.id === saved.id);
    if (index < 0) tests.value.unshift(saved); else tests.value[index] = saved;
    selectRequest(saved); ElMessage.success(t('apiTests.saved'));
  } catch (error) { ElMessage.error(error.message); } finally { saving.value = false; }
}
async function deleteRequest() {
  try { await ElMessageBox.confirm(t('apiTests.deleteConfirm'), t('apiTests.deleteTitle'), { type: 'warning' }); await api(`/api/interface-tests/${encodeURIComponent(selectedId.value)}`, { method: 'DELETE' }); tests.value = tests.value.filter((item) => item.id !== selectedId.value); newRequest(); ElMessage.success(t('apiTests.deleted')); } catch (error) { if (error !== 'cancel' && error !== 'close') ElMessage.error(error.message); }
}
async function sendRequest() {
  if (!selectedId.value) await saveRequest();
  if (!selectedId.value) return;
  sending.value = true;
  try { form.auth = authType.value === 'none' ? {} : { ...form.auth, type: authType.value }; response.value = await api(`/api/interface-tests/${encodeURIComponent(selectedId.value)}/send`, { method: 'POST', body: JSON.stringify({ ...form }) }); responseTab.value = 'body'; } catch (error) { ElMessage.error(error.message); } finally { sending.value = false; }
}
</script>

<style scoped>
.api-workspace { min-height: calc(100vh - 150px); } .api-header,.api-actions,.request-line,.request-meta,.response-title,.response-meta,.editor-footer,.api-sidebar-title { display:flex; align-items:center; gap:10px; } .api-header,.response-title,.api-sidebar-title { justify-content:space-between; } .api-header h2 { margin:0 0 4px; } .api-layout { display:grid; grid-template-columns:220px minmax(420px,1fr) minmax(320px, .8fr); min-height:calc(100vh - 245px); border:1px solid var(--el-border-color-light); } .api-sidebar,.api-editor,.api-response { padding:14px; min-width:0; } .api-sidebar { border-right:1px solid var(--el-border-color-light); background:var(--el-fill-color-lighter); } .api-response { border-left:1px solid var(--el-border-color-light); background:#fbfcfe; } .api-sidebar-title { margin-bottom:12px; } .api-group { margin-top:14px; } .api-folder { color:var(--el-text-color-secondary); font-size:12px; margin:6px 0; } .api-item { width:100%; border:0; background:transparent; padding:8px; display:flex; gap:7px; text-align:left; cursor:pointer; border-radius:4px; } .api-item.active,.api-item:hover { background:var(--el-color-primary-light-9); } .method { font-size:11px; font-weight:700; width:38px; } .method-get { color:#16a34a; }.method-post { color:#2563eb; }.method-put,.method-patch { color:#d97706; }.method-delete { color:#dc2626; } .api-item-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; } .request-line { margin-bottom:12px; }.request-name { max-width:180px; }.method-select { width:110px; }.url-input { flex:1; }.request-meta { margin-bottom:10px; }.request-meta > * { max-width:240px; }.request-tabs { min-height:390px; }.body-toolbar { margin-bottom:10px; }.body-editor :deep(textarea),.response-body { font-family:Consolas,monospace; }.response-body { margin:0; padding:12px; background:#101827; color:#d1e4ff; min-height:320px; max-height:520px; overflow:auto; white-space:pre-wrap; word-break:break-word; }.response-meta { color:var(--el-text-color-secondary); font-size:12px; margin:10px 0; }.assertion-result { display:flex; align-items:center; gap:8px; padding:8px 0; }.success-text { color:var(--el-color-success); }.error-text { color:var(--el-color-danger); }.api-empty { text-align:center; color:var(--el-text-color-secondary); padding:30px 0; }.kv-row,.assert-row { display:flex; gap:8px; margin-bottom:8px; align-items:center; }.kv-row .el-input,.assert-row .el-input { flex:1; }.editor-footer { justify-content:space-between; margin-top:12px; }
@media (max-width: 1200px) { .api-layout { grid-template-columns:190px minmax(380px,1fr); }.api-response { grid-column:1 / -1; border-left:0; border-top:1px solid var(--el-border-color-light); } }
</style>
