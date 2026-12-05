import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, mkdtemp, open, readdir, readFile, realpath, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { crc32 } from 'node:zlib';
import archiver from 'archiver';
import yauzl from 'yauzl';
import {
  PROJECT_ASSET_DIRECTORIES,
  ProjectRegistryError,
  assertProjectLayout,
  projectLayout,
  readProjectManifest
} from './project-registry.mjs';
import { ZipArchiveError, createZipBuffer } from './zip-archive.mjs';

export const PROJECT_ARCHIVE_KIND = 'autotest-studio-project';
export const PROJECT_ARCHIVE_VERSION = 1;
export { ZipArchiveError };

const SKIPPED_ASSET = 'tmp';
const EXPORT_TEMP_PREFIX = '.autotest-export-';
const OPTIONAL_CONTENT = Object.freeze(['history', 'reports', 'recordings']);
const EXECUTION_TABLES = Object.freeze(['run_artifacts', 'test_plan_run_items', 'test_plan_runs', 'runs']);

export function normalizeProjectExportContents(contents) {
  // Existing backup callers that do not pass a selection still get a full project.
  if (contents === undefined) return { history: true, reports: true, recordings: true };
  if (!contents || typeof contents !== 'object' || Array.isArray(contents)
    || Object.keys(contents).some((name) => !OPTIONAL_CONTENT.includes(name))
    || OPTIONAL_CONTENT.some((name) => ![undefined, true, false].includes(contents[name]))) {
    throw new ProjectRegistryError('INVALID_EXPORT_CONTENTS', '项目导出内容选项无效');
  }
  return {
    history: contents.history === true || contents.reports === true,
    reports: contents.reports === true,
    recordings: contents.recordings === true
  };
}

function posixJoin(...parts) {
  return parts.filter(Boolean).join('/');
}

function sqliteLiteralPath(filePath) {
  return path.resolve(filePath).replaceAll('\\', '/').replaceAll("'", "''");
}

export function archiveFileName(projectName, clock = () => new Date()) {
  const stamp = clock().toISOString().slice(0, 10).replaceAll('-', '');
  const safe = String(projectName || 'project')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'project';
  return `${safe}-${stamp}.zip`;
}

async function listFiles(rootPath, contents) {
  const files = [];
  async function walk(directory) {
    let entries = [];
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory() && entry.name.startsWith(EXPORT_TEMP_PREFIX)) continue;
      if (shouldSkipRelative(relativePosix(rootPath, fullPath), contents)) continue;
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        files.push(fullPath);
      }
    }
  }
  await walk(rootPath);
  return files;
}

function relativePosix(rootPath, filePath) {
  return path.relative(rootPath, filePath).split(path.sep).join('/');
}

function shouldSkipRelative(relativePath, contents) {
  const [top] = relativePath.toLowerCase().split('/');
  if (top === SKIPPED_ASSET || (top === 'recordings' && !contents.recordings)
    || ((top === 'reports' || top === 'runs') && !contents.reports)) return true;
  if (relativePath.endsWith('.sqlite-wal') || relativePath.endsWith('.sqlite-shm')) return true;
  if (/\/project\.sqlite\.\d+\.[a-f0-9-]+\.export\.sqlite$/i.test(relativePath)) return true;
  if (relativePath.endsWith('/archive.json') || relativePath === 'archive.json') return true;
  return false;
}

export async function snapshotSqliteFile(sourcePath, destinationPath) {
  await mkdir(path.dirname(destinationPath), { recursive: true });
  if (existsSync(destinationPath)) await rm(destinationPath, { force: true });
  const db = new DatabaseSync(sourcePath);
  try {
    db.exec(`VACUUM INTO '${sqliteLiteralPath(destinationPath)}'`);
  } finally {
    db.close();
  }
  const details = await stat(destinationPath);
  if (!details.isFile() || details.size < 0) {
    throw new ProjectRegistryError('INVALID_PROJECT_LAYOUT', `无法导出项目数据库：${sourcePath}`);
  }
}

function filterExecutionSnapshot(snapshotPath, contents) {
  if (contents.reports) return;
  const db = new DatabaseSync(snapshotPath);
  try {
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(({ name }) => name));
    // Drop physical copies of omitted rows as well as their visible references.
    db.exec('PRAGMA secure_delete = ON; BEGIN');
    if (!contents.history) {
      for (const name of EXECUTION_TABLES) {
        if (tables.has(name)) db.exec(`DELETE FROM ${name}`);
      }
    } else {
      if (tables.has('run_artifacts')) db.exec('DELETE FROM run_artifacts');
      for (const name of ['runs', 'test_plan_runs']) {
        if (tables.has(name) && db.prepare(`PRAGMA table_info(${name})`).all().some(({ name: column }) => column === 'report_path')) {
          db.exec(`UPDATE ${name} SET report_path = NULL WHERE report_path IS NOT NULL`);
        }
      }
    }
    db.exec('COMMIT; VACUUM');
  } finally {
    db.close();
  }
}

async function withProjectEntries(rootPath, {
  clock = () => new Date(),
  snapshotSqlite = snapshotSqliteFile,
  contents: selection,
  outputPath
}, consume) {
  const contents = normalizeProjectExportContents(selection);
  const { layout, manifest } = await assertProjectLayout(await realpath(rootPath));
  const metadataName = path.basename(layout.metadataDirectory);
  const sqliteRelative = posixJoin(metadataName, 'project.sqlite');
  const archiveRelative = posixJoin(metadataName, 'archive.json');
  const snapshotPath = path.join(layout.temporaryDirectory, `${randomUUID()}.export.sqlite`);
  const entries = [];
  try {
    await snapshotSqlite(layout.databaseFile, snapshotPath);
    filterExecutionSnapshot(snapshotPath, contents);
    entries.push({ name: sqliteRelative, filePath: snapshotPath });
    const archiveDocument = {
      kind: PROJECT_ARCHIVE_KIND,
      version: PROJECT_ARCHIVE_VERSION,
      contents,
      exportedAt: clock().toISOString(),
      project: {
        id: manifest.id,
        name: manifest.name,
        description: manifest.description
      }
    };
    entries.push({
      name: archiveRelative,
      data: Buffer.from(`${JSON.stringify(archiveDocument, null, 2)}\n`, 'utf8')
    });

    const pathKey = (value) => process.platform === 'win32' ? value?.toLowerCase() : value;
    for (const filePath of await listFiles(layout.root, contents)) {
      const relativePath = relativePosix(layout.root, filePath);
      if (pathKey(relativePath) === pathKey(sqliteRelative)) continue;
      if (pathKey(filePath) === pathKey(outputPath)) continue;
      entries.push({ name: relativePath, filePath });
    }
    return await consume(entries, clock());
  } finally {
    await rm(snapshotPath, { force: true }).catch(() => {});
  }
}

export async function packProjectArchive(rootPath, options = {}) {
  return withProjectEntries(rootPath, options, async (entries, modifiedAt) => {
    const buffered = [];
    for (const { name, data, filePath } of entries) {
      buffered.push({ name, data: data ?? await readFile(filePath) });
    }
    return createZipBuffer(buffered, { modifiedAt });
  });
}

export async function writeProjectArchive(rootPath, outputPath, options = {}) {
  const filePath = path.resolve(outputPath);
  const directory = path.dirname(filePath);
  await mkdir(directory, { recursive: true });
  const canonicalOutput = path.join(await realpath(directory), path.basename(filePath));
  return withProjectEntries(rootPath, { ...options, outputPath: canonicalOutput }, async (entries, date) => {
    const temporaryDirectory = await mkdtemp(path.join(directory, EXPORT_TEMP_PREFIX));
    const temporaryPath = path.join(temporaryDirectory, 'project.zip');
    try {
      const archive = archiver('zip', { zlib: { level: 1 } });
      const total = entries.length;
      let completed = 0;
      const report = () => options.onProgress?.({ total, completed, bytes: archive.pointer() });
      archive.on('entry', () => { completed += 1; });
      // A missing input is an error for a backup, even when Archiver treats it as a warning.
      archive.on('warning', (error) => archive.destroy(error));
      const writing = pipeline(archive, createWriteStream(temporaryPath, { flags: 'wx' }));
      const progressTimer = options.onProgress && setInterval(() => {
        try {
          report();
        } catch (error) {
          archive.destroy(error);
        }
      }, 250);
      try {
        report();
        for (const entry of entries) {
          const metadata = { name: entry.name, date, store: /\.(?:zip|webm|mp4|png|jpe?g|gz)$/i.test(entry.name) };
          if (entry.filePath) archive.file(entry.filePath, metadata);
          else archive.append(entry.data, metadata);
        }
        await Promise.all([archive.finalize(), writing]);
      } catch (error) {
        archive.abort();
        archive.destroy();
        await writing.catch(() => {});
        throw error;
      } finally {
        clearInterval(progressTimer);
      }
      report();
      await rename(temporaryPath, filePath);
      return { filePath, bytes: archive.pointer() };
    } finally {
      await rm(temporaryPath, { force: true }).catch(() => {});
      await rmdir(temporaryDirectory).catch(() => {});
    }
  });
}

function findProjectRootFromEntries(names) {
  const manifestNames = names.filter((name) => /(?:^|\/)\.(?:autotest-studio|jmom)\/project\.json$/.test(name));
  if (manifestNames.length !== 1) {
    throw new ZipArchiveError('INVALID_PROJECT_ARCHIVE', '项目包中必须包含且仅包含一份项目清单');
  }
  const manifestName = manifestNames[0];
  const index = manifestName.lastIndexOf('/');
  const metadataDir = index === -1 ? '' : manifestName.slice(0, index);
  const prefix = metadataDir.includes('/') ? `${metadataDir.slice(0, metadataDir.lastIndexOf('/'))}/` : '';
  return prefix;
}

function extractionTarget(dest, prefix, name) {
  if (prefix && !name.startsWith(prefix)) {
    throw new ZipArchiveError('INVALID_PROJECT_ARCHIVE', '项目包包含清单目录之外的文件');
  }
  const relativePath = name.slice(prefix.length);
  const parts = relativePath.split('/');
  if (parts[0].toLowerCase() === SKIPPED_ASSET) return null;
  if (parts.some((part) => !part || part === '.' || /[<>:"\\|?*\u0000-\u001f]|[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?: *\.|$)/i.test(part))) {
    throw new ZipArchiveError('INVALID_ZIP_PATH', `项目包路径无效：${name}`);
  }
  const targetPath = path.resolve(dest, ...parts);
  const relative = path.relative(dest, targetPath);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new ZipArchiveError('INVALID_ZIP_PATH', `项目包路径越界：${name}`);
  }
  return targetPath;
}

function verifyEntryCrc(entry) {
  let checksum = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      checksum = crc32(chunk, checksum);
      callback(null, chunk);
    },
    flush(callback) {
      callback(checksum === entry.crc32 ? null : new ZipArchiveError('INVALID_ZIP', `项目包文件校验失败：${entry.fileName}`));
    }
  });
}

async function extractProjectArchive(zip, destinationRoot) {
  const dest = path.resolve(destinationRoot);
  await mkdir(dest, { recursive: true });
  const existing = await readdir(dest);
  if (existing.length) {
    throw new ProjectRegistryError('PROJECT_ROOT_NOT_EMPTY', `导入目录必须为空：${dest}`);
  }

  const entries = [];
  for await (const entry of zip.eachEntry()) {
    if (!entry.fileName.endsWith('/')) entries.push(entry);
  }
  const prefix = findProjectRootFromEntries(entries.map((entry) => entry.fileName));
  const targets = entries.map((entry) => extractionTarget(dest, prefix, entry.fileName));
  const written = [];
  const directories = new Set([dest]);
  async function prepareDirectory(directory) {
    if (directories.has(directory)) return;
    await prepareDirectory(path.dirname(directory));
    try {
      await mkdir(directory);
      directories.add(directory);
    } catch (error) {
      // Windows may see differently cased directory names as the same directory.
      if (error.code !== 'EEXIST' || process.platform !== 'win32'
        || ![...directories].some((owned) => owned.toLowerCase() === directory.toLowerCase())) throw error;
    }
  }
  try {
    for (const [index, entry] of entries.entries()) {
      const targetPath = targets[index];
      if (!targetPath) continue;
      await prepareDirectory(path.dirname(targetPath));
      const output = await open(targetPath, 'wx');
      written.push(targetPath);
      try {
        const input = await zip.openReadStreamPromise(entry);
        await pipeline(input, verifyEntryCrc(entry), output.createWriteStream());
      } finally {
        await output.close();
      }
    }
    for (const directory of PROJECT_ASSET_DIRECTORIES) {
      await prepareDirectory(path.join(dest, directory));
    }
    await assertProjectLayout(dest);
    const archiveMetaPath = path.join(projectLayout(dest).metadataDirectory, 'archive.json');
    if (existsSync(archiveMetaPath)) {
      const archiveMeta = JSON.parse(await readFile(archiveMetaPath, 'utf8'));
      if (archiveMeta.kind !== PROJECT_ARCHIVE_KIND || archiveMeta.version !== PROJECT_ARCHIVE_VERSION) {
        throw new ZipArchiveError('UNSUPPORTED_PROJECT_ARCHIVE', '不支持的项目包版本');
      }
    }
    return {
      rootPath: dest,
      manifest: await readProjectManifest(dest)
    };
  } catch (error) {
    for (const filePath of written) await rm(filePath, { force: true }).catch(() => {});
    for (const directory of [...directories].reverse()) {
      if (directory !== dest) await rmdir(directory).catch(() => {});
    }
    throw error;
  }
}

const ZIP_READ_OPTIONS = { autoClose: false, lazyEntries: true, strictFileNames: true };

async function unpackOpenedArchive(zip, destinationRoot) {
  try {
    return await extractProjectArchive(zip, destinationRoot);
  } finally {
    zip.close();
  }
}

export async function unpackProjectArchive(archiveBuffer, destinationRoot) {
  return unpackOpenedArchive(await yauzl.fromBufferPromise(Buffer.from(archiveBuffer), ZIP_READ_OPTIONS), destinationRoot);
}

export async function unpackProjectArchiveFile(archivePath, destinationRoot) {
  return unpackOpenedArchive(await yauzl.openPromise(archivePath, ZIP_READ_OPTIONS), destinationRoot);
}

export async function rewriteProjectIdentity(rootPath, { id, clock = () => new Date() } = {}) {
  const layout = projectLayout(rootPath);
  const manifest = await readProjectManifest(rootPath);
  const nextId = String(id || randomUUID()).trim();
  if (!nextId) throw new ProjectRegistryError('INVALID_PROJECT', '项目 ID不能为空');
  const next = {
    ...manifest,
    id: nextId,
    updatedAt: clock().toISOString()
  };
  await writeFile(layout.manifestFile, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}

export { PROJECT_ASSET_DIRECTORIES };
