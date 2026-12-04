import {readFile,readdir,writeFile}from'node:fs/promises';
import path from'node:path';
import {DatabaseSync}from'node:sqlite';
import {chromium}from'playwright';
import {environmentExecutionContext}from'../../server/platform/environment-context.mjs';
import ui from'./runtime.cjs';
const root=path.resolve('projects/JMOM');
const sources=process.argv.slice(2);
if(!sources.length)throw new Error('必须指定本次执行 results.json；不允许按宽泛前缀清理');
const owned=new Map();
const walk=s=>s.flatMap(x=>[...(x.specs||[]),...walk(x.suites||[])]);
for(const source of sources){
  const result=JSON.parse(await readFile(source,'utf8'));
  for(const spec of walk(result.suites))for(const t of spec.tests)for(const r of t.results)for(const attachment of r.attachments||[]){
    if(attachment.name!=='业务核验与清理记录'||!attachment.body)continue;
    const evidence=JSON.parse(Buffer.from(attachment.body,'base64'));
    for(const record of evidence.cleanup||[])if(record.status==='failed')owned.set(record.kind+':'+record.code,record);
  }
}
const db=new DatabaseSync(path.join(root,'.autotest-studio/project.sqlite'),{readOnly:true});const env=db.prepare("SELECT * FROM environments WHERE key='test'").get();db.close();
const creds=environmentExecutionContext(env);Object.assign(process.env,{AUTOTEST_BASE_URL:env.base_url,AUTOTEST_USERNAME:creds.username,AUTOTEST_PASSWORD:creds.password});
const browser=await chromium.launch({channel:'chrome'});const page=await browser.newPage({viewport:{width:1600,height:1100}});const results=[];
try{await ui.login(page);for(const record of owned.values()){try{await ui.removeRecord(page,record.kind,record.code,{optional:true});results.push({...record,status:'cleared-and-queried',message:''});}catch(error){results.push({...record,status:'failed',message:error.message});}console.log(JSON.stringify(results.at(-1)));}}
finally{await browser.close();await writeFile(path.join(root,'tmp/pilot-cleanup-'+Date.now()+'.json'),JSON.stringify(results,null,2));}
if(results.some(r=>r.status==='failed'))process.exitCode=1;
