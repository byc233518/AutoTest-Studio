import { defineStore } from 'pinia';
import { ref, computed, watch } from 'vue';
import { api } from '../api';

export const usePlatformStore = defineStore('platform', () => {
  const user = ref(null), project = ref(null), scenarios = ref([]), environments = ref([]), runs = ref([]), llm = ref(null), runnerMode = ref('playwright'), desktopMode = ref(false);
  const loading = ref(false);
  const archivedScenarios = ref([]);
  const directoryOrder = ref([]);
  const selectedEnvironmentId = ref('');
  let catalogLoadCount = 0;
  const readyScenarios = computed(() => scenarios.value.filter(item => item.readiness?.ready));
  const environmentIdentity = (environment) => environment.id || environment.key;
  const selectedEnvironment = computed(() =>
    environments.value.find((item) => environmentIdentity(item) === selectedEnvironmentId.value)
  );
  const activeEnvironment = computed(() =>
    selectedEnvironment.value
    || environments.value.find((item) => item.isDefault)
    || environments.value[0]
  );
  const activeEnvironmentKey = computed(() => activeEnvironment.value?.key || '');

  watch(environments, (items) => {
    if (!items.some((item) => environmentIdentity(item) === selectedEnvironmentId.value)) {
      selectedEnvironmentId.value = '';
    }
  });

  function selectEnvironment(key) {
    const environment = environments.value.find((item) => item.key === key);
    if (environment) selectedEnvironmentId.value = environmentIdentity(environment);
  }
  async function loadHealth() {
    const health = await api('/api/health');
    runnerMode.value = health.runMode || 'playwright';
    desktopMode.value = Boolean(health.desktopMode);
    return health;
  }
  async function bootstrap() { await loadHealth(); user.value = await api('/api/me'); await Promise.all([loadCatalog(), loadRuns()]); }
  async function login(credentials) { await loadHealth(); user.value = await api('/api/auth/login', { method:'POST', body:JSON.stringify(credentials) }); await Promise.all([loadCatalog(), loadRuns()]); }
  async function logout() {
    await api('/api/auth/logout', { method:'POST', body:'{}' });
    selectedEnvironmentId.value = '';
    user.value = null;
  }
  async function loadCatalog() {
    catalogLoadCount += 1;
    loading.value = true;
    try {
      const [catalog, envData] = await Promise.all([api('/api/scenarios'), api('/api/environments')]);
      project.value = catalog.project;
      scenarios.value = catalog.scenarios;
      archivedScenarios.value = catalog.archivedScenarios || [];
      directoryOrder.value = catalog.directoryOrder || [];
      environments.value = envData.environments;
    } finally {
      catalogLoadCount -= 1;
      loading.value = catalogLoadCount > 0;
    }
  }
  async function loadRuns() { runs.value = await api('/api/runs'); }
  function mergeScenario(next) {
    if (!next?.key && !next?.id) return false;
    const index = scenarios.value.findIndex((item) => item.id === next.id || item.key === next.key);
    if (index < 0) return false;
    scenarios.value[index] = { ...scenarios.value[index], ...next };
    return true;
  }
  return { user,project,scenarios,archivedScenarios,directoryOrder,environments,runs,llm,runnerMode,desktopMode,loading,readyScenarios,activeEnvironment,activeEnvironmentKey,selectEnvironment,bootstrap,login,logout,loadCatalog,loadRuns,mergeScenario };
});
