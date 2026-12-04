import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer } from '../../server/index.mjs';
import { readProjectManifest, projectLayout } from '../../desktop/project-registry.mjs';

export async function projectService(rootPath=path.resolve('projects/JMOM')) {
  const layout=projectLayout(rootPath);
  const manifest=await readProjectManifest(rootPath);
  // Desktop service startup reconciles unfinished tasks from a previous process.
  const readOnly = new DatabaseSync(layout.databaseFile, { readOnly: true });
  try {
    readOnly.exec('PRAGMA busy_timeout = 5000');
    for (const table of ['test_plan_runs', 'runs']) {
      if (readOnly.prepare(`SELECT id FROM ${table} WHERE status IN ('queued', 'running') LIMIT 1`).get()) {
        throw new Error('JMOM 有未结束的执行；请先检查其进程及数据清理情况');
      }
    }
  } finally { readOnly.close(); }
  const service=await startServer({host:'127.0.0.1',port:0,appOptions:{desktopMode:true,runMode:'playwright',silent:true,
    llmFetch: async () => { throw new Error('JMOM 试点报告仅在本地生成，不发送业务结果'); },
    project:{name:manifest.name,description:manifest.description},workspaceRoot:path.resolve('.'),dataDir:rootPath,
    databasePath:layout.databaseFile,uploadsDir:layout.dataDirectory,reportsDir:layout.reportsDirectory,
    recordingsDir:layout.recordingsDirectory,recordingScriptsDir:layout.casesDirectory,scriptsDir:layout.casesDirectory,temporaryDir:layout.temporaryDirectory}});
  const request=async(route,body,method=body===undefined?'GET':'POST')=>{
    const response=await fetch(service.origin+route,{method,...(body===undefined?{}:body instanceof FormData?{body}:{headers:{'content-type':'application/json'},body:JSON.stringify(body)})});
    const value=await response.json();
    if(!response.ok)throw new Error(`${method} ${route}: ${response.status} ${value.message||JSON.stringify(value)}`);
    return value;
  };
  return {...service,request,rootPath,layout};
}
