import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext } from './helpers/test-context.mjs';
import { buildScenarioDirectoryTree } from '../../web/scenario-tree.mjs';

test('archiving preserves case, dataset and history; restore makes case executable again', async t => {
  const ctx = await createTestContext(t);
  const cookie = await ctx.loginCookie('tester','Tester123!');
  const headers = { cookie, 'content-type':'application/json' };
  const data = await ctx.uploadCustomerDataset(cookie);
  const run = await ctx.createRun(cookie,'SCN-005',data.id).catch(async()=>{
    const catalog=await (await ctx.fetch('/api/scenarios',{headers})).json();
    return ctx.createRun(cookie,catalog.scenarios.find(s=>s.key==='sample-form-submit').id,data.id);
  });
  await ctx.waitForRun(run.runId);
  const before=ctx.app.locals.database.raw.prepare('SELECT count(*) AS n FROM runs').get().n;
  const response=await ctx.fetch('/api/scenarios/sample-form-submit',{method:'PUT',headers,body:JSON.stringify({archived:true})});
  assert.equal(response.status,200,await response.clone().text());
  assert.equal((await response.json()).archived,true);
  const catalog=await (await ctx.fetch('/api/scenarios',{headers})).json();
  assert.equal(catalog.scenarios.some(s=>s.key==='sample-form-submit'),false);
  const archived=catalog.archivedScenarios.find(s=>s.key==='sample-form-submit');
  assert.ok(archived);
  assert.equal(ctx.app.locals.database.raw.prepare('SELECT count(*) AS n FROM runs').get().n,before);
  assert.ok(ctx.app.locals.database.getDatasetById(data.id));
  const blocked=await ctx.fetch('/api/runs',{method:'POST',headers,body:JSON.stringify({scenarioId:archived.id,datasetId:data.id,environment:'test'})});
  assert.equal(blocked.status,409);
  const plan=await ctx.fetch('/api/test-plans',{method:'POST',headers,body:JSON.stringify({name:'archived',environment:'test',items:[{scenarioId:archived.id}]})});
  assert.equal(plan.status,400);
  const restore=await ctx.fetch('/api/scenarios/sample-form-submit',{method:'PUT',headers,body:JSON.stringify({archived:false})});
  assert.equal((await restore.json()).archived,false);
});

test('invalid archive states do not change the case',async t=>{
  const ctx=await createTestContext(t,{desktopMode:true});
  const response=await ctx.fetch('/api/scenarios/sample-open-page',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({archived:'false'})});
  assert.equal(response.status,400);
  assert.equal(ctx.app.locals.database.getScenarioByKey('sample-open-page').archived_at,'');
});

test('configured sibling order survives API storage and retains ancestors',async t=>{
  const ctx=await createTestContext(t,{desktopMode:true});
  const names=['厂部管理','库别设定','储位管理','工作中心','部门信息'];
  const paths=names.map(name=>`基础设定 / 仓库建模 / ${name}`);
  const response=await ctx.fetch('/api/settings/scenario-directories',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({paths:[...paths,paths[0]]})});
  assert.equal(response.status,200);
  const catalog=await (await ctx.fetch('/api/scenarios')).json();
  assert.deepEqual(catalog.directoryOrder,paths);
  const cases=paths.toReversed().map((module,i)=>({id:String(i),module}));
  const tree=buildScenarioDirectoryTree(cases,catalog.directoryOrder);
  assert.equal(tree[0].label,'基础设定');
  assert.equal(tree[0].children[0].label,'仓库建模');
  assert.deepEqual(tree[0].children[0].children.map(n=>n.label),names);
  assert.equal(tree[0].scenarioCount,5);
});
