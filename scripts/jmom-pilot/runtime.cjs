/* This runtime is embedded into each imported case so project exports stay portable. */
const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const ExcelJS = require('exceljs');
const readXlsxFile = require('read-excel-file/node').default || require('read-excel-file/node');

const PAGES = {
  bu: { name: '厂部管理', entity: 'ImsBu', codePlaceholder: '请输入厂部编码', required: ['Code','Name'] },
  sic: { name: '库别设定', entity: 'ImsSic', codePlaceholder: '请输入库位编码', required: ['BuId','Code','Name'] },
  locator: { name: '储位管理', entity: 'ImsLocator', codePlaceholder: '请输入储位码', required: ['Code','Name','Comp','Wh','Pa','Sa','Floor','Region','Shelf','Side','Capacity','LocType'] },
  workcenter: { name: '工作中心', entity: 'ImsWorkcenter', codePlaceholder: '请输入编码', required: ['Code','Name'] },
  dept: { name: '部门信息', entity: 'ImsDept', codePlaceholder: '请输入编码', required: ['Code','Name'] }
};
const rx = value => new RegExp(`^${String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
const buttons = (scope, text) => {
  const pattern = text instanceof RegExp ? text : rx(text);
  return scope.locator('button:visible').filter({ hasText: new RegExp(pattern.source.replace(/^\^/,'^\\s*').replace(/\$$/,'\\s*$'),pattern.flags) });
};
const dialog = page => page.locator('.el-dialog:visible, .el-drawer:visible').last();
const field = (scope, key) => scope.locator('.el-form-item').filter({ has: scope.page().locator(`label[for="${key}"]`) }).first();

async function login(page) {
  const base = process.env.AUTOTEST_BASE_URL;
  if (!base || !process.env.AUTOTEST_USERNAME || !process.env.AUTOTEST_PASSWORD) throw new Error('受阻：请在项目全局变量配置 AUTOTEST_USERNAME / AUTOTEST_PASSWORD，并选择 JMOM 环境');
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  const username = page.getByPlaceholder('用户名', { exact: true });
  await username.waitFor();
  await username.fill(process.env.AUTOTEST_USERNAME);
  await page.getByPlaceholder('密码', { exact: true }).fill(process.env.AUTOTEST_PASSWORD);
  await page.getByRole('button', { name: /^登\s*录/ }).click();
  await page.waitForFunction(() => document.querySelector('#app')?.__vue__?.$store?.state?.d2admin?.menu?.header?.length > 2);
}

async function idle(page) {
  await page.locator('.el-loading-mask:visible').first().waitFor({ state: 'hidden', timeout: 20000 });
}

async function openPage(page, kind) {
  const navigation=await page.goto(`${process.env.AUTOTEST_BASE_URL.replace(/\/$/,'')}/#/${PAGES[kind].entity}/Index`, { waitUntil: 'domcontentloaded' });
  if(!navigation)await page.reload({waitUntil:'domcontentloaded'});
  await buttons(page, '新增').last().waitFor({ timeout: 25000 });
  await page.waitForFunction(() => [...document.querySelectorAll('thead th')].filter(n => n.getBoundingClientRect().width).length >= 5);
  await idle(page);
}

function rows(page) { return page.locator('.vxe-table--main-wrapper:visible').first().locator('.vxe-body--row'); }
function ownRows(page, code) { return rows(page).filter({ has: page.locator('.vxe-cell', { hasText: rx(code) }) }); }
async function rowButton(page, row, text) {
  const id=await row.first().getAttribute('rowid');
  if(!id)throw new Error('无法确定业务行标识');
  return buttons(page.locator(`.vxe-body--row[rowid="${id}"]`),text).last();
}

async function query(page, kind, code) {
  await page.locator(`input[placeholder="${PAGES[kind].codePlaceholder}"]:visible`).first().fill(code);
  const response = page.waitForResponse(r => r.request().method() === 'POST' && r.url().toLowerCase().includes(PAGES[kind].entity.toLowerCase()) && /page|list/i.test(r.url()), { timeout: 12000 }).catch(()=>null);
  await buttons(page, '搜索').first().click();
  await response;
  await idle(page);
  return ownRows(page, code);
}

async function setField(page, scope, key, value) {
  const item = field(scope, key);
  const input = item.locator('input:visible, textarea:visible').first();
  await input.scrollIntoViewIfNeeded();
  if (await item.locator('.el-select').count()) {
    await input.click();
    const popup = page.locator('.el-select-dropdown:visible').filter({has:page.locator('.el-select-dropdown__list')}).last();
    await popup.waitFor();
    const search = popup.locator('input[placeholder="输入关键字搜索"]');
    if (await search.isVisible()) {
      await search.fill(String(value));
      await buttons(popup, '搜索').click();
      await idle(page);
    }
    const option = popup.locator('.el-select-dropdown__item:visible, .wrapper__body .row:visible').filter({ hasText: String(value) }).first();
    await option.click();
  } else if (await item.locator('.el-cascader').count()) {
    await input.click();
    const node = page.locator('.el-cascader-node:visible').filter({ hasText: String(value) }).first();
    const radio = node.locator('.el-radio');
    if (await radio.isVisible()) await radio.click(); else await node.click();
    await scope.locator('.el-dialog__header').click();
  } else {
    await input.fill(String(value));
    await input.press('Tab');
  }
}

async function openAdd(page) { await buttons(page,'新增').last().click(); await dialog(page).waitFor(); return dialog(page); }

async function save(page) {
  const d = dialog(page);
  await buttons(d, /^确\s*定$/).click();
  await expect(d, '保存后表单应关闭；未关闭请检查界面校验或服务错误').toBeHidden({ timeout: 12000 });
  await idle(page);
}

async function closeDialogs(page) {
  for (let i=0; i<4; i++) {
    const box = page.locator('.el-message-box:visible').last();
    if (await box.isVisible()) { await box.locator('.el-message-box__headerbtn').click(); await expect(box).toBeHidden(); continue; }
    const d = dialog(page);
    if (!await d.isVisible()) break;
    await d.locator('.el-dialog__headerbtn, .el-drawer__close-btn').first().click();
    await expect(d).toBeHidden();
  }
}

async function createRecord(page, kind, record) {
  await openPage(page, kind);
  const d = await openAdd(page);
  for (const [key,value] of Object.entries(record)) await setField(page,d,key,value);
  await save(page);
  const found = await query(page,kind,record.Code);
  await expect(found, `重新查询应只有一条 ${record.Code}`).toHaveCount(1);
  await expect(found).toContainText(record.Name);
}

async function removeRecord(page, kind, code, { cancel=false, optional=false }={}) {
  if (!/^ATP[A-Z0-9_-]+$/i.test(code)) throw new Error('拒绝清理非专用测试编码');
  await closeDialogs(page);
  await openPage(page,kind);
  let found = await query(page,kind,code);
  if (optional && await found.count() === 0) return;
  for (let count=0;count<5 && await found.count();count++) {
    await (await rowButton(page,found,'删除')).click();
    const box = page.locator('.el-message-box:visible');
    await box.waitFor();
    const deletion = cancel ? Promise.resolve() : page.waitForResponse(r=>r.url().toLowerCase().includes(PAGES[kind].entity.toLowerCase()) && /delete|remove/i.test(r.url()),{timeout:5000}).catch(()=>null);
    await buttons(box, cancel ? /^取\s*消$/ : /^确\s*[定认]$/).last().click();
    await deletion;
    await expect(box).toBeHidden();
    found = await query(page,kind,code);
    if (cancel) { await expect(found).toHaveCount(1); return; }
  }
  await expect(found, '删除确认后重新查询应无记录').toHaveCount(0);
}

async function downloadFile(page, action, destination) {
  const context=page.context();
  const observed=new Set([page]);
  let onDownload, onPage, timer;
  const pending=new Promise((resolve,reject)=>{
    onDownload=resolve;
    onPage=p=>{observed.add(p);p.on('download',onDownload);};
    page.on('download',onDownload); context.on('page',onPage);
    timer=setTimeout(()=>reject(new Error('点击后未收到下载文件')),15000);
  });
  // Attach a rejection handler immediately while the UI action is pending.
  const result=pending.then(value=>({value}),error=>({error}));
  try {
    await action();
    const outcome=await result;
    if(outcome.error) throw outcome.error;
    const failure=await outcome.value.failure();
    if(failure) throw new Error(`下载失败: ${failure}`);
    await outcome.value.saveAs(destination);
    return outcome.value.suggestedFilename();
  } finally {
    clearTimeout(timer);context.off('page',onPage);
    for(const p of observed) p.off('download',onDownload);
  }
}

async function transferMenu(page, label) {
  await buttons(page,'导入/导出').click();
  await page.locator('.el-dropdown-menu:visible li').filter({hasText:label}).first().click();
  await dialog(page).waitFor();
  return dialog(page);
}

async function importTemplate(page,testInfo) {
  const d=await transferMenu(page,/导入数据/);
  const scheme=d.locator('input[placeholder="请选择导入方案"]');
  await expect(scheme).not.toHaveValue('');
  const target=testInfo.outputPath('import-template.xlsx');
  await downloadFile(page,()=>buttons(d,'下载模板').click(),target);
  const workbook=new ExcelJS.Workbook();await workbook.xlsx.readFile(target);
  expect(workbook.worksheets.length,'下载文件必须是可读取的 Excel 模板').toBeGreaterThan(0);
  await testInfo.attach('导入模板',{path:target,contentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
  return {d,workbook,target};
}

async function runPilot(page,definition,testInfo) {
  const data=process.env.AUTOTEST_DATASET_PATH ? JSON.parse(await fs.readFile(process.env.AUTOTEST_DATASET_PATH,'utf8'))[0] : {};
  const prefix=String(data.prefix||'ATP').toUpperCase();
  if(!/^ATP[A-Z0-9]{0,6}$/.test(prefix)) throw new Error('测试数据 prefix 必须以 ATP 开头，且只包含大写字母数字（最多9字符）');
  const token=`${prefix}${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const kind=definition.kind;
  const tracked=[];
  const evidence={case:definition.key,kind,action:definition.action,token,records:[],cleanup:[]};
  const writes=[];
  page.on('request',request=>{
    if(/\/Ims(Bu|Sic|Locator|Workcenter|Dept)\/(Add|Update|Batch)/i.test(request.url())){
      const body=request.postDataJSON();if(body&&JSON.stringify(body).includes(token))writes.push({path:new URL(request.url()).pathname,body});
    }
  });
  const makeRecord=(suffix='')=>({Code:token+suffix,Name:`${data.namePrefix||'自动化试点'}${token}${suffix}`});
  const add=async(k,r)=>{tracked.push({kind:k,code:r.Code});await createRecord(page,k,r);evidence.records.push({kind:k,...r});return r;};
  const fixture=async(k,suffix='')=>{
    const r=makeRecord(suffix);
    if(k==='sic') {const bu=await add('bu',makeRecord(suffix+'B'));r.BuId=bu.Code;}
    if(k==='locator') Object.assign(r,{Comp:String(data.company||'ATP'),Wh:String(data.warehouse||'ATP'),Pa:'ATP',Sa:'ATP',Floor:'1',Region:'ATP',Shelf:'1',Side:'正面',Capacity:'1',LocType:'普通储位'});
    return r;
  };
  const capture=async(label)=>testInfo.attach(label,{body:await page.screenshot(),contentType:'image/png'});
  let primaryError;
  try {
    await test.step('使用当前项目全局变量登录 JMOM',()=>login(page));
    await test.step(`打开 基础设定 / 仓库建模 / ${PAGES[kind].name}`,()=>openPage(page,kind));
    if(definition.pending) {
      await capture('待联调入口');
      testInfo.annotations.push({type:'待联调',description:definition.pending});
      test.skip(true,definition.pending);
    }
    if(definition.action==='open') {
      await expect(buttons(page,'新增').last()).toBeVisible();
      await expect(page.locator(`input[placeholder="${PAGES[kind].codePlaceholder}"]:visible`).first()).toBeVisible();
      await expect(page.locator('.vxe-table--main-wrapper:visible').first()).toBeVisible();
    } else if(definition.action==='empty') {
      await query(page,kind,token+'EMPTY');
      await expect(rows(page),'无匹配条件应返回空列表').toHaveCount(0);
      await expect(page.locator('.vxe-table--empty-block:visible,.vxe-table--empty-content:visible').first()).toContainText(/暂无|没有/);
    } else if(definition.action==='required' || definition.action==='bulk-required') {
      if(definition.action==='bulk-required') await buttons(page,'批量新增').click(); else await openAdd(page);
      const d=dialog(page);
      await buttons(d,/^确\s*定$/).click();
      const keys=definition.action==='required'?PAGES[kind].required:['Comp','Wh','Pa','Sa','Floor','Region','Side','LocPrefix','SpaceMark','LocType','ShelfRange','ShelfDigit','LvlRange','LvlDigit','ColRange','ColDigit'];
      for(const key of keys) await expect(field(d,key).locator('.el-form-item__error'),`${key} 应显示必填错误`).toBeVisible();
      await expect(d).toBeVisible();
    } else if(definition.action.startsWith('import-')) {
      const {d,workbook}=await importTemplate(page,testInfo);
      if(definition.action!=='import-template') {
        const sheet=workbook.worksheets[0];
        const record=await fixture(kind);
        if(kind==='locator')Object.assign(record,{Side:'A',Locked:'N',LocType:'普通储位',Row:'1',Col:'1',Lvl:'1',Len:'1',Width:'1',Height:'1'});
        const headerMap={编码:'Code',部门编码:'Code',名称:'Name',部门名称:'Name',说明:'Description',储位码:'Code',储位名称:'Name',公司:'Comp',仓库:'Wh',捡料区:'Pa',储存区:'Sa',楼层:'Floor',区域:'Region',货架号:'Shelf',货架面:'Side',AB面:'Side',容量:'Capacity','锁定(Y/N)':'Locked',储位类型:'LocType',行:'Row',层:'Lvl',列:'Col',长:'Len',宽:'Width',高:'Height'};
        let headerRow=0;
        sheet.eachRow((r,i)=>{if(!headerRow&&r.values.some(v=>/^(编码|部门编码|储位码)$/.test(String(v||'').trim())))headerRow=i;});
        if(!headerRow) {testInfo.annotations.push({type:'受阻',description:'模板无法识别编码列，未提交导入'});test.skip(true,'受阻：导入模板缺少可识别编码列，需确认模板映射');}
        const values=[]; const headers=sheet.getRow(headerRow);
        headers.eachCell((cell,i)=>{const key=headerMap[cell.text.trim()];values[i]=key?record[key]||'':'';});
        if(definition.action==='import-invalid') headers.eachCell((cell,i)=>{if(headerMap[cell.text.trim()]==='Name')values[i]='';});
        // Only a single owned record is uploaded; never re-upload template sample rows.
        if(sheet.rowCount>headerRow)sheet.spliceRows(headerRow+1,sheet.rowCount-headerRow);
        sheet.addRow(values);
        const uploadPath=testInfo.outputPath('owned-import.xlsx');await workbook.xlsx.writeFile(uploadPath);
        tracked.push({kind,code:record.Code});
        const imported=page.waitForResponse(r=>/ImportExcel/i.test(r.url())&&r.request().method()==='POST',{timeout:20000}).catch(()=>null);
        await d.locator('input[type="file"]').setInputFiles(uploadPath);
        const importResponse=await imported;
        evidence.importResponse=importResponse?await importResponse.json().catch(()=>({status:importResponse.status()})):null;
        await expect(d).toContainText('owned-import.xlsx');
        await capture('导入结果');
        const result=await d.innerText();evidence.importResult=result;
        await closeDialogs(page);await openPage(page,kind);
        const found=await query(page,kind,record.Code);
        if(definition.action==='import-invalid') {await expect(found,'缺少名称的记录不应导入成功').toHaveCount(0);expect(result+' '+JSON.stringify(evidence.importResponse)).toMatch(/失败|错误|必填|为空|不能为空/);}
        else {await expect(found).toHaveCount(1);await expect(found).toContainText(record.Name);}
      }
    } else if(definition.action==='bulk') {
      const d=dialog(page);await buttons(page,'批量新增').click();await d.waitFor();
      const fields={Comp:'ATP',Wh:'ATP',Pa:'ATP',Sa:'ATP',Floor:'1',Region:'ATP',Side:'正面',LocPrefix:token,SpaceMark:'-',LocType:'普通储位',ShelfDigit:'1',LvlDigit:'1',ColDigit:'1'};
      for(const [key,value] of Object.entries(fields))await setField(page,d,key,value);
      for(const key of ['ShelfRange','LvlRange','ColRange']){
        const inputs=field(d,key).locator('input');await inputs.nth(0).fill('1');await inputs.nth(1).fill(key==='ColRange'?'2':'1');await inputs.nth(1).press('Tab');
      }
      // Register exact deterministic generated codes before submitting.
      for(const col of [1,2])tracked.push({kind,code:`${token}-1-1-${col}`});
      await save(page);await query(page,kind,token);
      const codes=await rows(page).locator('td:nth-child(2) .vxe-cell').allTextContents();
      evidence.bulkCodes=codes;
      // Also remember actual generated codes for safe cleanup if numbering differs.
      for(const code of codes.map(s=>s.trim()).filter(c=>c.startsWith(token)))if(!tracked.some(r=>r.code===code))tracked.push({kind,code});
      expect(codes.filter(c=>c.startsWith(token)),'1×1×2 范围应实际创建两条储位').toHaveLength(2);
      for(const code of codes.filter(c=>c.startsWith(token)))await expect(await query(page,kind,code)).toHaveCount(1);
    } else {
      let record=await fixture(kind);
      if(definition.action==='relation') {
        if(kind==='locator') {const warehouse=await fixture('sic','S');await add('sic',warehouse);record.SicId=warehouse.Code;}
        if(kind==='workcenter'||kind==='dept') {const parent=await add(kind,makeRecord('P'));record.ParentCode=kind==='dept'?parent.Name:parent.Code;}
      }
      await test.step('准备唯一测试记录并重新查询核实',()=>add(kind,record));
      if(['query','create'].includes(definition.action)) {
        const found=await query(page,kind,record.Code);await expect(found).toHaveCount(1);await expect(found).toContainText(record.Name);
      } else if(definition.action==='duplicate') {
        await openAdd(page);for(const [key,value]of Object.entries(record))await setField(page,dialog(page),key,key==='Name'?record.Name+'重复':value);
        const response=page.waitForResponse(r=>r.url().includes(`/${PAGES[kind].entity}/Add`),{timeout:10000}).catch(()=>null);
        await buttons(dialog(page),/^确\s*定$/).click();
        const res=await response;
        const responseBody=res?await res.json().catch(()=>({})):{};
        evidence.duplicateResponse=responseBody;
        const errors=(await page.locator('.el-message:visible,.el-message-box:visible,.el-form-item__error:visible').allTextContents()).join(' ');
        await capture('重复编码校验');
        await closeDialogs(page);const found=await query(page,kind,record.Code);
        await expect(found,'相同编码不得新增第二条记录').toHaveCount(1);await expect(found).toContainText(record.Name);
        expect(errors+' '+JSON.stringify(responseBody),'应返回重复编码的明确校验').toMatch(/重复|存在|唯一/);
      } else if(definition.action==='update'||definition.action==='relation'||definition.action==='company') {
        await (await rowButton(page,await query(page,kind,record.Code),'编辑')).click();
        const d=dialog(page);await d.waitFor();
        if(definition.action==='update') {
          await setField(page,d,'Name',record.Name+'已修改');await save(page);
          const found=await query(page,kind,record.Code);await expect(found).toHaveCount(1);await expect(found).toContainText(record.Name+'已修改');
          await (await rowButton(page,found,'编辑')).click();await expect(field(dialog(page),'Name').locator('input')).toHaveValue(record.Name+'已修改');
        } else {
          const key=kind==='bu'?'OrganizeId':kind==='sic'?'BuId':kind==='locator'?'SicId':'ParentCode';
          const input=field(d,key).locator('input').first();
          if(kind==='bu'){await expect(input).toBeDisabled();await expect(input).not.toHaveValue('');}
          else await expect(input).toHaveValue(new RegExp(String(record[key]).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
        }
      } else if(definition.action==='delete-cancel') {await removeRecord(page,kind,record.Code,{cancel:true});await expect(await query(page,kind,record.Code)).toContainText(record.Name);}
      else if(definition.action==='delete') await removeRecord(page,kind,record.Code);
      else if(definition.action==='export') {
        await query(page,kind,record.Code);const d=await transferMenu(page,/^\s*导出数据\s*$/);
        await setField(page,d,'fileName',record.Code);
        await setField(page,d,'dataRange','当前页数据');
        const target=testInfo.outputPath('owned-export.xlsx');
        await downloadFile(page,()=>buttons(d,'导出').click(),target);
        const values=JSON.stringify(await readXlsxFile(target));
        expect(values,'导出文件应包含当前筛选记录的编码').toContain(record.Code);expect(values).toContain(record.Name);
        await testInfo.attach('筛选结果导出',{path:target,contentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
      }
    }
    await capture('业务结果');
  } catch(error) {
    primaryError=error;
    evidence.uiErrors=await page.locator('.el-form-item__error:visible,.el-message:visible,.el-message-box:visible').allTextContents().catch(()=>[]);
    await capture('异常现场').catch(()=>{});
  } finally {
    for(const owned of [...tracked].reverse()) {
      try {await removeRecord(page,owned.kind,owned.code,{optional:true});evidence.cleanup.push({...owned,status:'cleared-and-queried'});}
      catch(error){evidence.cleanup.push({...owned,status:'failed',message:error.message});if(!primaryError)primaryError=new Error(`清理失败 ${owned.kind}/${owned.code}: ${error.message}`);}
    }
    evidence.writes=writes;
    await testInfo.attach('业务核验与清理记录',{body:Buffer.from(JSON.stringify(evidence,null,2)),contentType:'application/json'});
  }
  if(primaryError)throw primaryError;
}

module.exports = { PAGES, buttons, dialog, field, login, idle, openPage, rows, ownRows, query, setField, openAdd, save, closeDialogs, createRecord, removeRecord, runPilot, downloadFile, importTemplate };
