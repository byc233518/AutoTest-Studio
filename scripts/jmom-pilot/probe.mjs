import { DatabaseSync } from 'node:sqlite';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { environmentExecutionContext } from '../../server/platform/environment-context.mjs';
import ui from './runtime.cjs';

const root = new URL('../../projects/JMOM/', import.meta.url);
const db = new DatabaseSync(new URL('.autotest-studio/project.sqlite',root), {readOnly:true});
const env = db.prepare("SELECT * FROM environments WHERE key='test'").get(); db.close();
const credentials = environmentExecutionContext(env);
Object.assign(process.env,{AUTOTEST_BASE_URL:env.base_url,AUTOTEST_USERNAME:credentials.username,AUTOTEST_PASSWORD:credentials.password});
const browser=await chromium.launch({channel:'chrome'});
const page=await browser.newPage({viewport:{width:1600,height:1100}});
browser.contexts()[0].on('page',popup=>{popup.on('download',async download=>{console.log(JSON.stringify({popupDownload:download.suggestedFilename()}));await download.saveAs(new URL(`tmp/pilot-inspection/${process.argv[3]||'popup'}-template.xlsx`,root).pathname.replace(/^\/(\w:)/,'$1'));});});
page.setDefaultTimeout(12000);
page.on('response',async response=>{
  if (/\/Ims(Bu|Sic|Locator|Workcenter|Dept)\//i.test(response.url()) || (response.request().method()==='POST' && !/login|token/i.test(response.url()))) console.log(JSON.stringify({request:new URL(response.url()).pathname,method:response.request().method(),status:response.status()}));
  if(/template|download|import/i.test(new URL(response.url()).pathname)) console.log(JSON.stringify({resource:new URL(response.url()).pathname,status:response.status()}));
});
const mode=process.argv[2]||'bu';
try {
  await ui.login(page);
  if(mode==='cleanup') {
    await ui.removeRecord(page,process.argv[3]||'bu',process.argv[4]||'ATPMX79OWMZ',{optional:true});
    console.log('cleanup-verified');
  } else if(mode==='select') {
    await ui.openPage(page,'sic');await ui.openAdd(page);
    await ui.field(ui.dialog(page),'BuId').locator('input').first().click();
    const popup=page.locator('.el-select-dropdown:visible').last();
    await page.waitForTimeout(800);
    console.log(JSON.stringify({popups:await page.locator('.el-select-dropdown:visible').evaluateAll(nodes=>nodes.map(n=>({html:n.outerHTML.slice(0,450),items:n.querySelectorAll('li').length}))),ownedOptions:await page.locator('.el-select-dropdown:visible li').filter({hasText:'ATP'}).allTextContents()}));
  } else if(mode==='investigate') {
    await ui.openPage(page,'bu');
    await ui.query(page,'bu','ATPMX79OWMZ');
    console.log(JSON.stringify(await page.locator('tr:visible').filter({hasText:'ATPMX79OWMZ'}).evaluateAll(nodes=>nodes.map(n=>({html:n.outerHTML,parent:n.parentElement.parentElement.outerHTML.slice(0,500)})))));
  } else if(mode==='dept-parent') {
    const code='ATP'+Date.now().toString(36).toUpperCase();
    try{
      await ui.createRecord(page,'dept',{Code:code,Name:code});
      await ui.openPage(page,'dept');await ui.openAdd(page);
      const f=ui.field(ui.dialog(page),'ParentCode');await f.locator('input').first().click();
      const node=page.locator('.el-cascader-node:visible').filter({hasText:code});
      await node.locator('.el-radio__inner').click();
      await page.waitForTimeout(500);
      console.log(JSON.stringify({text:await f.locator('input').first().inputValue(),vm:await f.locator('.el-cascader').evaluate(el=>({value:el.__vue__?.value,checkedValue:el.__vue__?.checkedValue,inputValue:el.__vue__?.inputValue,emitPath:el.__vue__?.config?.emitPath}))}));
    }finally{await ui.removeRecord(page,'dept',code,{optional:true});}
  } else if(mode==='bulk-model') {
    await ui.openPage(page,'locator');await ui.buttons(page,'批量新增').click();const d=ui.dialog(page);
    for(const key of ['ShelfRange','LvlRange','ColRange']){const inputs=ui.field(d,key).locator('input');await inputs.nth(0).pressSequentially('1');await inputs.nth(0).press('Tab');await inputs.nth(1).pressSequentially('2');await inputs.nth(1).press('Tab');}
    console.log(JSON.stringify(await d.locator('form').evaluate(el=>{const vm=el.__vue__;return {model:vm?.model,components:[...el.querySelectorAll('.jz-input-number-range')].map(n=>({props:n.__vue__?.$props,data:n.__vue__?.$data}))};})));
    await ui.buttons(d,/^确\s*定$/).click();console.log(JSON.stringify({errors:await d.locator('.el-form-item__error').allTextContents()}));
  } else if(mode==='export') {
    await ui.openPage(page,'bu'); await ui.query(page,'bu','ATP_NONEXISTENT');
    await ui.buttons(page,'导入/导出').click();
    await page.locator('.el-dropdown-menu:visible li').filter({hasText:/导出数据/}).click();
    console.log(JSON.stringify({dialogs:await page.locator('.el-dialog:visible').allTextContents()}));
    await writeFile(new URL('tmp/pilot-inspection/export-dialog.json',root),JSON.stringify({html:await ui.dialog(page).innerHTML()},null,2));
    await page.waitForTimeout(1000);
    console.log(JSON.stringify({dialogs:await page.locator('.el-dialog:visible').allTextContents()}));
  } else if(mode==='transfer') {
    for(const kind of ['locator','dept']) {
      await ui.openPage(page,kind);
      await ui.buttons(page,'导入/导出').click();
      const menu=page.locator('.el-dropdown-menu:visible,.el-popover:visible');
      console.log(JSON.stringify({kind,menu:await menu.allTextContents()}));
      const imports=page.locator('.el-dropdown-menu:visible li,.el-popover:visible button').filter({hasText:/导入数据/}).first();
      await imports.click();
      const d=ui.dialog(page);
      await d.waitFor();
      console.log(JSON.stringify({kind,dialog:await d.innerText()}));
      console.log(JSON.stringify({kind,inputs:await d.locator('input').evaluateAll(nodes=>nodes.map(n=>({placeholder:n.placeholder,value:n.value,type:n.type})))}));
      console.log(JSON.stringify({kind,methods:await d.evaluate(el=>{let vm=el.__vue__;const result=[];for(let i=0;vm&&i<5;i++,vm=vm.$parent){result.push(Object.fromEntries(Object.entries(vm.$options.methods||{}).filter(([k])=>/template|download|import/i.test(k)).map(([k,v])=>[k,String(v)])));}return result;})}));
      const download=page.waitForEvent('download',{timeout:5000}).catch(()=>null);
      await ui.buttons(d,'下载模板').click();
      const file=await download;
      if(file) {await file.saveAs(new URL(`tmp/pilot-inspection/${kind}-template.xlsx`,root).pathname.replace(/^\/(\w:)/,'$1')); console.log(JSON.stringify({template:kind,fileName:file.suggestedFilename()}));}
      else console.log(JSON.stringify({template:kind,messages:await page.locator('.el-message:visible,.el-message-box:visible').allTextContents()}));
      console.log(JSON.stringify({pages:page.context().pages().map(p=>p.url().split('?')[0])}));
      await writeFile(new URL(`tmp/pilot-inspection/${kind}-import.json`,root),JSON.stringify({text:await d.innerText(),html:await d.innerHTML()},null,2));
      await ui.closeDialogs(page);
    }
  } else {
    const code='ATP'+Date.now().toString(36).toUpperCase();
    const record={Code:code,Name:code+'测试'};
    console.log(JSON.stringify({mode,code}));
    try {
      await ui.createRecord(page,mode,record);
      console.log('created-and-queried');
      const row=await ui.query(page,mode,code);
      await ui.buttons(row,'编辑').last().click();
      await ui.setField(page,ui.dialog(page),'Name',code+'修改');
      await ui.save(page);
      console.log(JSON.stringify({afterEdit:await (await ui.query(page,mode,code)).innerText()}));
      await ui.removeRecord(page,mode,code,{cancel:true});
      console.log('delete-cancelled-and-queried');
    } finally { await ui.removeRecord(page,mode,code,{optional:true}); }
  }
} catch(error) {
  await mkdir(new URL('tmp/pilot-inspection/',root),{recursive:true});
  await page.screenshot({path:new URL('tmp/pilot-inspection/probe-error.png',root).pathname.replace(/^\/(\w:)/,'$1')});
  console.log(JSON.stringify({error:error.message,dialogs:await page.locator('.el-dialog:visible,.el-message-box:visible,.el-message:visible').allTextContents()}));
  throw error;
} finally {await browser.close();}
