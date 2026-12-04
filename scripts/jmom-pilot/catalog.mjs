export const pages = [
  { kind:'bu', id:1564, name:'厂部管理', entity:'ImsBu' },
  { kind:'sic', id:1600, name:'库别设定', entity:'ImsSic' },
  { kind:'locator', id:1569, name:'储位管理', entity:'ImsLocator' },
  { kind:'workcenter', id:1912, name:'工作中心', entity:'ImsWorkcenter' },
  { kind:'dept', id:1917, name:'部门信息', entity:'ImsDept' }
];
const targets={
  open:['页面打开','打开菜单页面，检查查询栏、新增按钮与列表。','页面和业务列表可正常使用。'],
  query:['按编码查询','准备一条专用记录，输入完整编码并搜索。','列表仅返回该编码，名称与准备数据一致。'],
  empty:['无匹配查询','输入本次唯一标识加 EMPTY 搜索。','列表为空并显示无数据状态。'],
  required:['新增必填校验','打开新增，保持全部可编辑必填字段为空，点击确定。','表单保持打开；每个实际必填字段显示校验消息。'],
  create:['新增并核实保存','填写有效的专用数据，保存，重新按编码查询。','恰好一条记录，编码和名称正确。'],
  duplicate:['重复编码校验','创建一条专用记录，再用相同编码和不同名称新增，重新查询。','重复保存被拒绝并有明确消息；原记录保持，记录数仍为1。'],
  update:['修改并核实保存','创建专用记录，编辑名称并保存；重新查询，再打开编辑。','列表和重新打开的编辑表单都显示修改后的名称。'],
  'delete-cancel':['取消删除','创建专用记录，点击删除，在确认框选择取消，重新查询。','记录仍存在且名称未变化。'],
  delete:['确认删除','创建专用记录，删除并确认，然后按完整编码重新查询。','记录数为0。'],
  export:['导出筛选结果','创建专用记录并按完整编码筛选；导入/导出→导出数据→当前页数据，读取下载的 Excel。','Excel 可打开，包含筛选记录的编码和名称。'],
  company:['默认公司约束','新增专用厂部，查询后重新打开编辑，检查公司。','公司自动填充且不可修改。'],
  relation:['关联信息保存','准备专用父记录，再创建关联子记录；查询子记录后重新打开编辑。','厂部/库别/父级信息在保存后保留。'],
  'bulk-required':['批量新增必填校验','打开批量新增，空表提交。','实际必填字段均提示校验，未生成记录。'],
  bulk:['批量新增两条储位','填写唯一储位前缀，设置货架1、层1、列1至2及位数1，保存后逐条查询。','实际生成2条专用储位，分别可以查询到。'],
  'import-template':['下载导入模板','打开导入数据，确认默认方案，下载模板并读取 Excel。','模板可下载、可读取且含业务编码列。'],
  'import-valid':['导入有效单条数据','从页面下载真实模板，仅填入一条唯一专用数据，上传后按编码查询。','记录确实入库，编码和名称正确。'],
  'import-invalid':['导入缺失名称数据','下载真实模板，填写唯一编码但不填名称，上传后按编码查询。','导入失败并显示错误，该记录未入库。'],
  sync:['同步数据（待联调）','查看同步入口，不调用外部系统。','待明确同步源、影响范围和回退方式后联调。'],
  custom:['自定义按钮（待确认）','查看自定义按钮入口，不触发未确认的动作。','待确认按钮行为与副作用后补充可执行断言。']
};
export const definitions=pages.flatMap(page=>{
  const actions=['open','query','empty','required','create','duplicate','update','delete-cancel','delete','export'];
  actions.push(page.kind==='bu'?'company':'relation');
  if(page.kind==='locator')actions.push('bulk-required','bulk');
  if(['locator','dept'].includes(page.kind))actions.push('import-template','import-valid','import-invalid');
  if(page.kind!=='locator')actions.push('sync');
  if(page.kind==='bu')actions.push('custom');
  return actions.map(action=>{
    const target=targets[action];
    const key=`jmom-${page.id}-${action}`;
    const pending=action==='sync'?'待联调：同步数据可能连接外部系统，尚未确认同步源、覆盖范围及回退办法。':action==='custom'?'待联调：自定义按钮测试示例查看详情的执行范围和副作用尚未确认。':'';
    return {...page,key,action,name:`${page.name}－${target[0]}`,directory:`基础设定 / 仓库建模 / ${page.name}`,pending,
      description:`目标：${target[0]}\n来源：JMOM 菜单 ${page.id}，/${page.entity}/Index。\n步骤：\n1. 使用当前环境及项目全局变量登录。\n2. ${target[1]}\n3. 保存截图或下载文件；按关联逆序清理专用记录，并重新查询确认清理完成。\n预期：${target[2]}\n数据：默认测试数据中的 prefix、namePrefix；脚本附加时间与随机标识，避免重复执行冲突。库别需要的厂部和储位需要的库别由脚本准备，不依赖现有业务数据。${pending?'\n'+pending:''}`};
  });
});
export const schema={columns:['prefix','namePrefix','company','warehouse'],required:['prefix','namePrefix'],example:{prefix:'ATP',namePrefix:'自动化试点',company:'ATP',warehouse:'ATP'}};
