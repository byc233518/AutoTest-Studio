import { readFile,writeFile,stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { definitions,pages,schema } from './catalog.mjs';
import { projectService } from './service.mjs';
import { extractScriptDataSchema, resolveScenarioScriptPath } from '../../server/platform/scenario-scripts.mjs';
import { writeProjectArchive, snapshotSqliteFile } from '../../desktop/project-archive.mjs';

const hash=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const ownedMetadata=s=>({name:s.name,module:s.module,description:s.description,priority:s.priority,dataSchema:s.dataSchema});
export async function install(service){
  const {request,rootPath,app}=service;
  if(app.locals.database.raw.prepare("SELECT id FROM runs WHERE status IN ('running','queued') LIMIT 1").get()
    ||app.locals.database.raw.prepare("SELECT id FROM test_plan_runs WHERE status IN ('running','queued') LIMIT 1").get())throw new Error('项目仍有任务正在执行，暂不更新试点脚本');
  const manifestFile=path.join(rootPath,'.autotest-studio/jmom-pilot-import.json');
  const state=JSON.parse(await readFile(manifestFile,'utf8').catch(error=>{if(error.code==='ENOENT')return '{"cases":{}}';throw error;}));
  if(!state.backup){
    state.backup=path.resolve(rootPath,'..','_backups',`JMOM-before-pilot-${new Date().toISOString().replaceAll(':','-')}.zip`);
    await writeProjectArchive(rootPath,state.backup,{snapshotSqlite:snapshotSqliteFile});
    if((await stat(state.backup)).size<1000)throw new Error('项目备份无效');
    await writeFile(manifestFile,JSON.stringify(state,null,2)+'\n');
  }
  const persist=()=>writeFile(manifestFile,JSON.stringify(state,null,2)+'\n');
  const runtime=await readFile(new URL('./runtime.cjs',import.meta.url),'utf8');
  const catalog=await request('/api/scenarios');
  const byKey=new Map([...catalog.scenarios,...catalog.archivedScenarios].map(s=>[s.key,s]));
  const results=[];
  const normalizedSchema=extractScriptDataSchema(`/* @autotest-data-schema ${JSON.stringify(schema)} */`);
  for(const d of definitions){
    let current=byKey.get(d.key);
    const previous=state.cases[d.key];
    const desired={key:d.key,name:d.name,module:d.directory,description:d.description,priority:d.pending?'P3':'P1',dataSchema:normalizedSchema};
    if(current&&!previous){results.push({key:d.key,status:'preserved-unowned'});continue;}
    // Version 1 stored the hash before the script endpoint added normalized field descriptors.
    // Accept only that exact, reproducible server normalization, never arbitrary metadata edits.
    if(current&&previous?.metadataHash===hash(ownedMetadata({...desired,dataSchema:schema}))){
      if(hash(ownedMetadata(current))===hash(ownedMetadata(desired)))previous.metadataHash=hash(ownedMetadata(current));
    }
    if(current&&previous.metadataHash!==hash(ownedMetadata(current))){results.push({key:d.key,status:'preserved-manual-metadata'});continue;}
    // Repair only entries written by the first pilot import under the nested project directory.
    if(current?.scriptEntry?.startsWith('projects/JMOM/cases/')){
      const file=resolveScenarioScriptPath({workspaceRoot:path.resolve('.'),dataDir:rootPath,scriptEntry:current.scriptEntry});
      const content=await readFile(file,'utf8');
      if(previous.scriptHash!==hash(content)){results.push({key:d.key,status:'preserved-manual-script'});continue;}
      const relative=path.relative(rootPath,file).replaceAll('\\','/');
      if(!relative.startsWith('cases/'))throw new Error('脚本路径不属于当前项目');
      current=await request(`/api/scenarios/${d.key}`,{scriptEntry:`platform-data/${relative}`},'PUT');
    }
    const content=`/* @autotest-data-schema ${JSON.stringify(schema)} */\n// JMOM pilot ${d.key}; credentials are injected from project global variables.\n${runtime}\n\ntest(${JSON.stringify(d.name)},async({page},testInfo)=>{\n  test.setTimeout(180000);\n  await runPilot(page,${JSON.stringify(d)},testInfo);\n});\n`;
    if(current?.scriptEntry){
      const currentScript=await request(`/api/scenarios/${d.key}/script`);
      if(previous.scriptHash&&hash(currentScript.content)!==previous.scriptHash){results.push({key:d.key,status:'preserved-manual-script'});continue;}
    }
    if(!current)current=await request('/api/scenarios',desired);
    else if(hash(ownedMetadata(current))!==hash(ownedMetadata(desired)))current=await request(`/api/scenarios/${d.key}`,desired,'PUT');
    state.cases[d.key]={...previous,scenarioId:current.id,metadataHash:hash(ownedMetadata(current))};await persist();
    if(previous?.scriptHash!==hash(content))await request(`/api/scenarios/${d.key}/script`,{fileName:`${d.key}.spec.js`,content},'PUT');
    state.cases[d.key].scriptHash=hash(content);await persist();
    state.cases[d.key].metadataHash=hash(ownedMetadata(await request(`/api/scenarios/${d.key}`)));await persist();
    const datasets=await request(`/api/scenarios/${d.key}/datasets`);
    let datasetId=state.cases[d.key].datasetId;
    if(!datasetId){
      const existing=(datasets.datasets||[]).find(item=>item.name==='JMOM试点默认数据');
      if(existing)datasetId=existing.id;
      else {
        const form=new FormData();form.append('name','JMOM试点默认数据');form.append('makeDefault','true');
        form.append('file',new Blob(['\uFEFFprefix,namePrefix,company,warehouse\r\nATP,自动化试点,ATP,ATP\r\n'],{type:'text/csv'}),'pilot-default.csv');
        datasetId=(await request(`/api/scenarios/${d.key}/datasets`,form)).id;
      }
      state.cases[d.key].datasetId=datasetId;await persist();
    }
    results.push({key:d.key,status:previous?.scriptHash===hash(content)?'unchanged':'installed'});
  }
  for(const key of ['sample-open-page','sample-search','sample-data-driven','sample-form-submit']){
    if(byKey.has(key)&&!byKey.get(key).archived)await request(`/api/scenarios/${key}`,{archived:true},'PUT');
  }
  const pilotPaths=pages.map(p=>`基础设定 / 仓库建模 / ${p.name}`);
  await request('/api/settings/scenario-directories',{paths:[...pilotPaths,...catalog.directoryOrder.filter(p=>!pilotPaths.includes(p))]},'PUT');
  const refreshed=await request('/api/scenarios');
  const selected=definitions.map(d=>refreshed.scenarios.find(s=>s.key===d.key));
  if(selected.some(s=>!s))throw new Error('试点用例缺失或被归档；保留现有人工状态，未重建计划');
  const desiredPlan={name:'JMOM－基础设定试点',description:'范围仅限基础设定 / 仓库建模的厂部管理、库别设定、储位管理、工作中心、部门信息。按厂部→库别→储位→工作中心→部门顺序执行；每条用例自行准备依赖并逆序清理。同步和未明确自定义动作标记待联调。',environment:'test',executionMode:'headless',items:selected.map(s=>({scenarioId:s.id,datasetId:null}))};
  const plans=(await request('/api/test-plans')).testPlans;
  let plan=plans.find(p=>p.id===state.planId)||plans.find(p=>p.name===desiredPlan.name);
  const planFields=p=>({name:p.name,description:p.description,environment:p.environment,executionMode:p.executionMode,items:p.items});
  if(!plan)plan=await request('/api/test-plans',desiredPlan);
  else if(hash(planFields(plan))!==hash(desiredPlan)){
    if(state.planHash!==hash(planFields(plan)))throw new Error('同名计划已被人工修改，未覆盖');
    plan=await request(`/api/test-plans/${plan.id}`,desiredPlan,'PUT');
  }
  state.planId=plan.id;state.planHash=hash(planFields(plan));state.updatedAt=new Date().toISOString();await persist();
  await writeFile(path.join(rootPath,'tmp/jmom-pilot-install-results.json'),JSON.stringify(results,null,2));
  console.log(JSON.stringify({planId:plan.id,total:definitions.length,changes:results.reduce((a,r)=>(a[r.status]=(a[r.status]||0)+1,a),{})}));
  return state;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){const service=await projectService();try{await install(service);}finally{await service.close();}}
