import { existsSync } from 'node:fs';
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { startServer } from '../server/index.mjs';
import { ProjectRegistry, allocateEmptyDirectory, deleteProjectDirectory, projectFolderName, projectLayout, readProjectManifest } from './project-registry.mjs';
import {
  archiveFileName,
  normalizeProjectExportContents,
  rewriteProjectIdentity,
  unpackProjectArchiveFile,
  writeProjectArchive
} from './project-archive.mjs';

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));

export const DESKTOP_CHANNELS = Object.freeze({
  listProjects: 'autotest:projects:list',
  createProject: 'autotest:projects:create',
  suggestProjectRoot: 'autotest:projects:suggest-root',
  registerProject: 'autotest:projects:register',
  selectProject: 'autotest:projects:select',
  currentProject: 'autotest:projects:current',
  removeProject: 'autotest:projects:remove',
  revealProject: 'autotest:projects:reveal',
  chooseProjectDirectory: 'autotest:dialog:choose-project-directory',
  exportProject: 'autotest:projects:export-with-contents',
  revealExportedProject: 'autotest:projects:reveal-export',
  importProject: 'autotest:projects:import',
  openExternal: 'autotest:shell:open-external',
  getTheme: 'autotest:preferences:get-theme',
  setTheme: 'autotest:preferences:set-theme',
  getLocale: 'autotest:preferences:get-locale',
  setLocale: 'autotest:preferences:set-locale'
});

const PROJECT_EXPORT_PROGRESS = 'autotest:projects:export-progress';

export function resolveDesktopPaths(options = {}) {
  const isPackaged = options.isPackaged ?? app.isPackaged;
  const appPath = path.resolve(options.appPath || app.getAppPath());
  const resourcesPath = path.resolve(options.resourcesPath || process.resourcesPath || appPath);
  const developmentRoot = path.resolve(moduleDirectory, '..');
  const packagedRuntimeRoot = path.resolve(resourcesPath, 'app-runtime');
  return {
    appPath,
    resourcesPath,
    workspaceRoot: isPackaged && existsSync(packagedRuntimeRoot)
      ? packagedRuntimeRoot
      : isPackaged
        ? appPath
        : developmentRoot,
    installRoot: isPackaged
      ? path.dirname(path.resolve(options.execPath || process.execPath))
      : developmentRoot,
    preloadPath: path.resolve(moduleDirectory, 'preload.cjs')
  };
}

function publicProject(project, selected = project?.selected) {
  return project ? {
    id: project.id,
    name: project.name,
    description: project.description || '',
    rootPath: project.rootPath,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    lastOpenedAt: project.lastOpenedAt || null,
    selected: Boolean(selected)
  } : null;
}

function validExternalUrl(value) {
  let url;
  try {
    url = new URL(String(value || ''));
  } catch {
    throw new TypeError('外部地址无效');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new TypeError('只允许打开 HTTP 或 HTTPS 地址');
  }
  return url.href;
}

export class DesktopHost {
  constructor(options = {}) {
    this.registryDirectory = path.resolve(options.registryDirectory || path.join(app.getPath('userData'), 'projects'));
    this.preferencesFile = path.resolve(this.registryDirectory, 'preferences.json');
    this.registry = options.registry || new ProjectRegistry(this.registryDirectory);
    this.resources = options.resources || resolveDesktopPaths();
    this.useDevRenderer = !app.isPackaged && process.argv.includes('--dev-renderer');
    this.window = null;
    this.localServer = null;
    this.devRenderer = null;
    this.activeProject = null;
    this.exportingProject = false;
    this.lastExportedProjectPath = null;
    this.switchOperation = Promise.resolve();
    this.disposed = false;
    this.allowClose = false;
    this.closePromptOpen = false;
  }

  async initialize() {
    if (process.platform === 'win32') process.env.PYTHONIOENCODING = 'utf-8';
    this.registerIpcHandlers();
    const initialProject = await this.ensureInitialProject();
    await this.startProjectServer(initialProject);
    this.createWindow();
    await this.loadActiveProject();
  }

  async ensureInitialProject() {
    const selected = await this.registry.getSelectedProject();
    if (selected) return this.registry.selectProject(selected.id);
    const registered = await this.registry.listProjects();
    if (registered.length) return this.registry.selectProject(registered[0].id);

    const defaultRoot = path.resolve(this.registryDirectory, 'default-project');
    if (
      existsSync(path.join(defaultRoot, '.autotest-studio', 'project.json'))
      || existsSync(path.join(defaultRoot, '.jmom', 'project.json'))
    ) {
      const existing = await this.registry.registerProject(defaultRoot);
      return this.registry.selectProject(existing.id);
    }
    const created = await this.registry.createProject({
      name: '默认项目',
      description: '本地自动化测试项目',
      rootPath: defaultRoot
    });
    return this.registry.selectProject(created.id);
  }

  async startProjectServer(project) {
    const layout = projectLayout(project.rootPath);
    const manifest = await readProjectManifest(project.rootPath);
    this.localServer = await startServer({
      host: '127.0.0.1',
      port: 0,
      appOptions: {
        desktopMode: true,
        project: {
          name: manifest.name,
          description: manifest.description
        },
        workspaceRoot: this.resources.workspaceRoot,
        dataDir: layout.root,
        databasePath: layout.databaseFile,
        uploadsDir: layout.dataDirectory,
        reportsDir: layout.reportsDirectory,
        recordingsDir: layout.recordingsDirectory,
        recordingScriptsDir: layout.casesDirectory,
        scriptsDir: layout.casesDirectory,
        temporaryDir: layout.temporaryDirectory
      }
    });
    if (this.useDevRenderer) {
      const { startDevRenderer } = await import('./dev-renderer.mjs');
      this.devRenderer = await startDevRenderer(this.resources.workspaceRoot, this.localServer.origin);
      console.info(`AutoTest Studio dev renderer: ${this.devRenderer.origin}`);
    }
    this.activeProject = { ...project, name: manifest.name };
    return this.localServer;
  }

  async stopProjectServer() {
    const { localServer, devRenderer } = this;
    this.localServer = null;
    this.devRenderer = null;
    try {
      await devRenderer?.close();
    } finally {
      await localServer?.close();
    }
  }

  get rendererOrigin() {
    return this.devRenderer?.origin ?? this.localServer?.origin;
  }

  createWindow() {
    this.window = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 1100,
      minHeight: 700,
      show: false,
      backgroundColor: '#f4f6f8',
      autoHideMenuBar: true,
      webPreferences: {
        preload: this.resources.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    });
    this.window.once('ready-to-show', () => this.window?.show());
    this.window.on('close', (event) => {
      if (this.allowClose) return;
      event.preventDefault();
      void this.confirmClose();
    });
    this.window.on('closed', () => {
      this.window = null;
    });
    this.window.webContents.setWindowOpenHandler(({ url }) => {
      try {
        void shell.openExternal(validExternalUrl(url));
      } catch {
        // 非 HTTP(S) 导航直接拒绝。
      }
      return { action: 'deny' };
    });
    this.window.webContents.on('will-navigate', (event, url) => {
      try {
        if (new URL(url).origin === this.rendererOrigin) return;
      } catch {
        // 无效导航由下面统一阻止。
      }
      event.preventDefault();
    });
  }

  async confirmClose() {
    if (this.closePromptOpen || !this.window || this.window.isDestroyed()) return;
    this.closePromptOpen = true;
    try {
      if (this.exportingProject) {
        await dialog.showMessageBox(this.window, {
          type: 'info',
          message: '正在导出项目，请等待导出完成后退出。'
        });
        return;
      }
      const detail = await this.describeActiveWork();
      const { response } = await dialog.showMessageBox(this.window, {
        type: 'question',
        buttons: ['取消', '退出'],
        defaultId: 0,
        cancelId: 0,
        title: '退出确认',
        message: '确定要退出 AutoTest Studio 吗？',
        detail: detail || '退出后正在进行的本地执行与录制会中断。'
      });
      if (response !== 1 || !this.window || this.window.isDestroyed()) return;
      this.allowClose = true;
      this.window.close();
    } finally {
      this.closePromptOpen = false;
    }
  }

  async describeActiveWork() {
    try {
      const database = this.localServer?.app?.locals?.database;
      if (!database?.raw) return '';
      const activeRuns = Number(database.raw.prepare(`
        SELECT COUNT(*) AS count FROM runs WHERE status IN ('queued', 'running')
      `).get()?.count || 0);
      const activePlanRuns = Number(database.raw.prepare(`
        SELECT COUNT(*) AS count FROM test_plan_runs WHERE status IN ('queued', 'running')
      `).get()?.count || 0);
      const activeRecordings = await this.localServer.app.locals.getActiveRecordingCount?.() || 0;
      const tasks = [
        activeRuns ? `${activeRuns} 个用例执行` : '',
        activePlanRuns ? `${activePlanRuns} 个测试计划` : '',
        activeRecordings ? `${activeRecordings} 个录制任务` : ''
      ].filter(Boolean);
      return tasks.length ? `当前仍有${tasks.join('、')}未结束，退出将中断这些任务。` : '';
    } catch {
      return '';
    }
  }

  async loadActiveProject() {
    const origin = this.rendererOrigin;
    if (this.window && origin) await this.window.loadURL(origin);
  }

  async assertCanSwitchProjects() {
    const database = this.localServer?.app?.locals?.database;
    if (!database?.listRuns) return;
    const activeRuns = Number(database.raw.prepare(`
      SELECT COUNT(*) AS count FROM runs WHERE status IN ('queued', 'running')
    `).get()?.count || 0);
    const activePlanRuns = Number(database.raw.prepare(`
      SELECT COUNT(*) AS count FROM test_plan_runs WHERE status IN ('queued', 'running')
    `).get()?.count || 0);
    const activeRecordings = await this.localServer.app.locals.getActiveRecordingCount?.() || 0;
    const tasks = [
      activeRuns ? `${activeRuns} 个用例执行` : '',
      activePlanRuns ? `${activePlanRuns} 个测试计划` : '',
      activeRecordings ? `${activeRecordings} 个录制任务` : ''
    ].filter(Boolean);
    if (tasks.length) {
      throw new Error(`当前项目仍有${tasks.join('、')}未结束，暂时不能切换项目`);
    }
  }

  isTrustedSender(event) {
    return Boolean(this.window && !this.window.isDestroyed() && event.sender.id === this.window.webContents.id);
  }

  assertTrustedSender(event) {
    if (!this.isTrustedSender(event)) throw new Error('拒绝未知窗口调用桌面接口');
  }

  handle(channel, listener) {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, ...args) => {
      this.assertTrustedSender(event);
      return listener(...args);
    });
  }

  registerIpcHandlers() {
    this.handle(DESKTOP_CHANNELS.listProjects, async () => {
      const projects = await this.registry.listProjects();
      return projects.map(publicProject);
    });
    this.handle(DESKTOP_CHANNELS.currentProject, async () => publicProject(this.activeProject, true));
    this.handle(DESKTOP_CHANNELS.chooseProjectDirectory, (options) => this.chooseProjectDirectory(options));
    this.handle(DESKTOP_CHANNELS.suggestProjectRoot, async (input = {}) => this.suggestProjectRoot(input));
    this.handle(DESKTOP_CHANNELS.createProject, async (input = {}) => {
      const rootPath = String(input.rootPath || '').trim() || await this.allocateDefaultProjectRoot(input.name);
      const project = await this.registry.createProject({ ...input, rootPath });
      if (input.activate !== false) await this.selectProject(project.id);
      const saved = await this.registry.getProject(project.id);
      return publicProject(saved, this.activeProject?.id === saved?.id);
    });
    this.handle(DESKTOP_CHANNELS.registerProject, async (input = {}) => {
      const requestedRoot = typeof input === 'string' ? input : input.rootPath;
      const rootPath = requestedRoot || await this.chooseProjectDirectory({
        title: '选择已有项目目录',
        buttonLabel: '注册项目'
      });
      if (!rootPath) return null;
      const project = await this.registry.registerProject(rootPath);
      if (typeof input === 'string' || input.activate !== false) await this.selectProject(project.id);
      const saved = await this.registry.getProject(project.id);
      return publicProject(saved, this.activeProject?.id === saved?.id);
    });
    this.handle(DESKTOP_CHANNELS.selectProject, async (projectId) => {
      await this.selectProject(projectId);
      return publicProject(this.activeProject, true);
    });
    this.handle(DESKTOP_CHANNELS.removeProject, (projectId) => this.removeProject(projectId));
    this.handle(DESKTOP_CHANNELS.exportProject, (input) => this.exportActiveProject(input));
    this.handle(DESKTOP_CHANNELS.revealExportedProject, async (filePath) => {
      if (!filePath || filePath !== this.lastExportedProjectPath) throw new Error('找不到本次导出的项目包');
      if (!(await stat(filePath).catch(() => null))?.isFile()) throw new Error('项目包已移动或删除');
      shell.showItemInFolder(filePath);
    });
    this.handle(DESKTOP_CHANNELS.importProject, async (input = {}) => this.importProjectArchive(input));
    this.handle(DESKTOP_CHANNELS.revealProject, async (projectId) => {
      const project = await this.registry.getProject(projectId);
      if (!project) throw new Error(`项目未注册：${projectId}`);
      const errorMessage = await shell.openPath(project.rootPath);
      if (errorMessage) throw new Error(errorMessage);
      return true;
    });
    this.handle(DESKTOP_CHANNELS.openExternal, async (url) => {
      await shell.openExternal(validExternalUrl(url));
      return true;
    });
    this.handle(DESKTOP_CHANNELS.getTheme, async () => {
      const preferences = await this.readPreferences();
      return ['light', 'dark', 'system'].includes(preferences.theme) ? preferences.theme : 'system';
    });
    this.handle(DESKTOP_CHANNELS.setTheme, async (theme) => {
      if (!['light', 'dark', 'system'].includes(theme)) throw new Error('主题设置无效');
      const preferences = await this.readPreferences();
      await this.writePreferences({ ...preferences, theme });
      return theme;
    });
    this.handle(DESKTOP_CHANNELS.getLocale, async () => {
      const preferences = await this.readPreferences();
      return ['zh-CN', 'en-US'].includes(preferences.locale) ? preferences.locale : 'zh-CN';
    });
    this.handle(DESKTOP_CHANNELS.setLocale, async (locale) => {
      if (!['zh-CN', 'en-US'].includes(locale)) throw new Error('语言设置无效');
      const preferences = await this.readPreferences();
      await this.writePreferences({ ...preferences, locale });
      return locale;
    });
  }

  async readPreferences() {
    try {
      return JSON.parse(await readFile(this.preferencesFile, 'utf8'));
    } catch {
      return {};
    }
  }

  async writePreferences(preferences) {
    await mkdir(path.dirname(this.preferencesFile), { recursive: true });
    await writeFile(this.preferencesFile, `${JSON.stringify(preferences, null, 2)}\n`, 'utf8');
  }

  async chooseProjectDirectory(options = {}) {
    const result = await dialog.showOpenDialog(this.window, {
      title: String(options.title || '选择项目目录'),
      buttonLabel: String(options.buttonLabel || '选择'),
      defaultPath: options.defaultPath ? path.resolve(String(options.defaultPath)) : undefined,
      properties: ['openDirectory', 'createDirectory', 'dontAddToRecent']
    });
    return result.canceled ? null : result.filePaths[0] || null;
  }

  async resolveWritableProjectsRoot() {
    const preferred = path.join(this.resources.installRoot, 'projects');
    const fallback = path.join(this.registryDirectory, 'workspaces');
    for (const candidate of [preferred, fallback]) {
      try {
        await mkdir(candidate, { recursive: true });
        const probe = path.join(candidate, `.write-probe-${process.pid}-${Date.now()}`);
        await writeFile(probe, '', { flag: 'wx' });
        await unlink(probe);
        return candidate;
      } catch {
        /* try next location */
      }
    }
    throw new Error('无法在安装目录或用户目录下创建项目文件夹');
  }

  async allocateDefaultProjectRoot(name) {
    return allocateEmptyDirectory(await this.resolveWritableProjectsRoot(), name);
  }

  async suggestProjectRoot(input = {}) {
    const parent = await this.resolveWritableProjectsRoot();
    return {
      parent,
      rootPath: path.join(parent, projectFolderName(input.name || '新项目'))
    };
  }

  async chooseProjectArchive(options = {}) {
    const result = await dialog.showOpenDialog(this.window, {
      title: String(options.title || '选择项目包'),
      buttonLabel: String(options.buttonLabel || '导入'),
      defaultPath: options.defaultPath ? path.resolve(String(options.defaultPath)) : undefined,
      properties: ['openFile', 'dontAddToRecent'],
      filters: [{ name: 'AutoTest Studio 项目包', extensions: ['zip'] }]
    });
    return result.canceled ? null : result.filePaths[0] || null;
  }

  async exportActiveProject({ projectId, contents } = {}) {
    const project = this.activeProject;
    if (!project) throw new Error('当前没有可导出的项目');
    if (projectId && projectId !== project.id) throw new Error('当前项目已切换，请重新选择导出内容');
    if (this.exportingProject) throw new Error('已有项目正在导出');
    const selection = normalizeProjectExportContents(contents);
    this.exportingProject = true;
    try {
      const result = await dialog.showSaveDialog(this.window, {
        title: '导出项目',
        buttonLabel: '导出',
        defaultPath: path.join(app.getPath('downloads'), archiveFileName(project.name)),
        filters: [{ name: 'AutoTest Studio 项目包', extensions: ['zip'] }]
      });
      if (result.canceled || !result.filePath) return null;
      const filePath = result.filePath;
      if (path.extname(filePath).toLowerCase() !== '.zip') throw new Error('请使用 .zip 文件名保存项目包');
      const onProgress = (progress) => {
        const contents = this.window?.webContents;
        if (contents && !contents.isDestroyed()) contents.send(PROJECT_EXPORT_PROGRESS, { ...progress, filePath });
      };
      onProgress({ total: 0, completed: 0, bytes: 0 });
      const saved = await writeProjectArchive(project.rootPath, filePath, { onProgress, contents: selection });
      this.lastExportedProjectPath = saved.filePath;
      return { ...saved, projectId: project.id, name: project.name };
    } finally {
      this.exportingProject = false;
    }
  }

  async importProjectArchive(input = {}) {
    const archivePath = input.archivePath || await this.chooseProjectArchive();
    if (!archivePath) return null;
    const rootPath = input.rootPath || await this.chooseProjectDirectory({
      title: '选择导入后的项目目录',
      buttonLabel: '解压到此目录'
    });
    if (!rootPath) return null;
    await unpackProjectArchiveFile(archivePath, rootPath);
    let project;
    try {
      project = await this.registry.registerProject(rootPath);
    } catch (error) {
      if (error?.code === 'DUPLICATE_PROJECT' && String(error.message).includes('项目 ID')) {
        await rewriteProjectIdentity(rootPath);
        project = await this.registry.registerProject(rootPath);
      } else {
        throw error;
      }
    }
    if (input.activate !== false) await this.selectProject(project.id);
    const saved = await this.registry.getProject(project.id);
    return publicProject(saved, this.activeProject?.id === saved?.id);
  }

  selectProject(projectId) {
    const operation = this.switchOperation.then(async () => {
      if (this.activeProject?.id === projectId && this.localServer) {
        const selected = await this.registry.selectProject(projectId);
        this.activeProject = selected;
        return selected;
      }

      const nextProject = await this.registry.getProject(projectId);
      if (!nextProject) throw new Error(`项目未注册：${projectId}`);
      await this.assertCanSwitchProjects();
      const previousProject = this.activeProject;
      await this.stopProjectServer();
      try {
        await this.startProjectServer(nextProject);
        const selected = await this.registry.selectProject(projectId);
        this.activeProject = selected;
        await this.loadActiveProject();
        return selected;
      } catch (error) {
        await this.stopProjectServer().catch(() => {});
        if (previousProject) {
          await this.startProjectServer(previousProject).catch(() => {});
          await this.loadActiveProject().catch(() => {});
        }
        throw error;
      }
    });
    this.switchOperation = operation.catch(() => {});
    return operation;
  }

  async removeProject(projectId) {
    const input = projectId && typeof projectId === 'object' ? projectId : { projectId };
    const id = input.projectId;
    const deleteFiles = Boolean(input.deleteFiles);
    const projects = await this.registry.listProjects();
    if (this.activeProject?.id === id && projects.length === 1) {
      throw new Error('不能移除当前唯一项目，请先新建或注册另一个项目');
    }
    const wasActive = this.activeProject?.id === id;
    if (wasActive) {
      await this.assertCanSwitchProjects();
      await this.stopProjectServer();
      this.activeProject = null;
    }
    const removed = await this.registry.removeProject(id);
    let filesDeleted = false;
    if (deleteFiles) {
      await deleteProjectDirectory(removed.rootPath);
      filesDeleted = true;
    }
    if (wasActive) {
      const nextProject = (await this.registry.listProjects())[0];
      await this.selectProject(nextProject.id);
    }
    return { ...publicProject(removed), filesDeleted };
  }

  focusWindow() {
    if (!this.window) return;
    if (this.window.isMinimized()) this.window.restore();
    this.window.show();
    this.window.focus();
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.allowClose = true;
    for (const channel of Object.values(DESKTOP_CHANNELS)) ipcMain.removeHandler(channel);
    await this.switchOperation.catch(() => {});
    await this.stopProjectServer();
  }
}

let desktopHost;
let quitInProgress = false;
const ownsSingleInstance = app.requestSingleInstanceLock();

if (!ownsSingleInstance) {
  app.quit();
} else {
  app.on('second-instance', () => desktopHost?.focusWindow());
  app.whenReady()
    .then(async () => {
      desktopHost = new DesktopHost();
      await desktopHost.initialize();
    })
    .catch((error) => {
      dialog.showErrorBox('AutoTest Studio 启动失败', error?.message || String(error));
      if (desktopHost) desktopHost.allowClose = true;
      app.quit();
    });

  app.on('activate', () => desktopHost?.focusWindow());
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (quitInProgress || !desktopHost) return;
    if (!desktopHost.allowClose) {
      event.preventDefault();
      void desktopHost.confirmClose();
      return;
    }
    event.preventDefault();
    quitInProgress = true;
    desktopHost.dispose()
      .catch(() => {})
      .finally(() => app.quit());
  });
}
