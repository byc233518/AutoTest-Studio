const searchLabels = ['搜索', '查询'];
const ignoredHeaders = /^(序号|操作|选择|状态|描述|备注|说明|创建人|更新人|ID)$/i;
const writeActions = /^(新增|新建|编辑|修改|删除|保存|复制|上传|导入|初始化|同步|过帐|过账|确认|生成|打印|烧录|报废|提交|审核|关闭|锁定|解锁|冻结|解冻|移除|派工|投产|下发|下达|上料|退料|过站|完结|绑定|解绑|作废|取消收料|业务作业|单据作业|报工)|扣账|领料|重工|补打|标签打印|任务下达|行过帐|行关闭|行作废|补绑|盘点开关|库存调整|下载任务/;
const externalActions = /打印|烧录|数据采集|设备采集|数采|立库|安灯|同步|ESOP/;
const remainingActions = /^(停用|启用|启停|发布|下线|上线|报修|保养|点检|校验|判定|执行|连接|断开|绑定|授权|归档|反审|撤销|复判|校准|转移|强制下线|导出|转交|接收|确认检验|开始检验|结束检验|检验结果录入)/;
const managementSections = new Set(['系统管理', '配置中心', '设备互联']);
const existingMenuId = '666829559291973';
const safeCreateForms = new Set([
  '1706', '648687685660741', '649111348785221', '649394549162053',
  '2004', '2014', '2564', '2565', '2580', '2588',
  '666825120346181', '666826164076613',
  '623993663139909', '658341838254149', '624619877748805', '782202245521477', '782548303761477'
]);
const desktopFlow = /\/DesktopReportWork\/Index/;
const specialLabels = { '1941': ['开始盘点', '盘点结束'] };
const inlineCreate = new Map([
  ['648687685660741', '文件名'],
  ['649111348785221', '标签文件名称'],
  ['649394549162053', '流水范围长度']
]);
const normalized = (text) => text.replace(/\s+/g, ' ').trim();
const inputName = (text) => normalized(text).replace(/^请输入/, '');
const headersOf = (sample) => sample.tables?.flat().filter((header) =>
  header && !ignoredHeaders.test(header) && header.length < 42) || [];

function queryControl(sample) {
  const button = searchLabels.find((label) => sample.queryButtons.includes(label));
  if (!button || desktopFlow.test(sample.route)) return null;
  for (const columns of sample.tables) {
    const field = sample.queryInputs.find((input) =>
      /^请输入\S/.test(input) && /^[^()（）]+$/.test(input) &&
      /编码|编号|代码|单号|工单|料号|流水号|条码|序列号|名称|文件名|存储区|批次|产品|任务ID|组织ID|ID$/.test(input) &&
      columns.includes(inputName(input)));
    if (field) {
      return { button, field, column: inputName(field), tableHeaders: columns.filter(Boolean).slice(0, 5) };
    }
  }
  return null;
}

function markers(sample, name, remaining) {
  const tabs = sample.tab.filter((tab) => tab !== name && tab.length < 35);
  const labels = sample.labels.filter((text) => text && text.length < 32 && !/^(搜索|查询|操作)$/.test(text));
  const inputs = sample.filters.filter((text) =>
    text && text.length < 50 && !/^(请选择|请输入|开始日期|结束日期|选择日期|搜索|文件|序列号)$/.test(text));
  const buttons = sample.queryButtons.filter((text) =>
    text && text.length < 30 && !/^(搜索|查询|返回首页|新增|重置|删除|保存|编辑|导入\/导出)$/.test(text));
  return {
    headers: [...new Set(headersOf(sample))].slice(0, 3),
    inputs: [...new Set(inputs)].slice(0, 5),
    labels: [...new Set([...(specialLabels[sample.id] || []), ...tabs, ...labels])].slice(0, 5),
    buttons: [...new Set(buttons)].slice(0, 4),
    ...(remaining && sample.frames?.length ? { frame: ['iframe'] } : {})
  };
}

export function buildCatalog(menu, inspection, { remaining = false } = {}) {
  const definitions = [];
  const coverage = [];
  for (const item of menu) {
    const directory = item.segments.join(' / ');
    const name = item.segments.at(-1);
    const sample = inspection[item.id];
    const page = { ...item, directory, name };
    const row = { ...page, cases: [], pending: [] };
    coverage.push(row);
    if (item.id === existingMenuId) {
      row.existing = 'jmom-barcode-report-scan-list';
      continue;
    }
    if (!sample || sample.route !== item.route) {
      row.blocked = '缺少该菜单当前路由的现场采集记录';
      continue;
    }
    const add = (action, title, steps, expected, extra = {}) => {
      const key = `jmom-${item.id}-${action}`;
      definitions.push({
        ...page, ...extra, action, key, title: `${name}－${title}`,
        description: `目标：${title}\n来源：JMOM 菜单 ${item.id}，${item.route || '未配置站内路由'}。\n步骤：\n1. 在所选环境登录 JMOM，进入「${directory}」。\n2. ${steps}\n预期：${expected}`
      });
      row.cases.push(key);
    };
    const evidence = sample.blocked ? {} : markers(sample, name, remaining);
    if (sample.blocked || sample.unavailable || (remaining && sample.pageNotFound) || !Object.values(evidence).some((array) => array.length)) {
      row.blocked = sample.unavailable ? '页面提示报表未配置或不可用' :
        remaining && sample.pageNotFound ? '业务区显示 404' :
        sample.blocked ? sample.blocked === '无可用站内业务路由' ? '菜单未配置可用站内业务路由' : '现场导航未能到达可采集页面' :
        '仅出现菜单标签，未采集到可断言的业务组件';
      add('blocked', '页面可用性（受阻）', '记录实际落地内容和现场截图。', row.blocked, { blocked: row.blocked });
      continue;
    }
    const observedControls = [...evidence.headers.map((s) => `列「${s}」`),
      ...evidence.inputs.map((s) => `输入框「${s}」`), ...evidence.labels.map((s) => `「${s}」`),
      ...evidence.buttons.map((s) => `按钮「${s}」`), ...(evidence.frame?.length ? ['报表或看板的嵌入区'] : [])];
    add('open', '页面打开', '等待页面加载结束并检查业务区。', `路由匹配，出现页面采集到的业务组件。检查项包括${observedControls.slice(0, 8).join('、')}。`, { evidence });

    const query = remaining && managementSections.has(item.segments[0]) ? null : queryControl(sample);
    if (query) {
      add('query', '按条件查询', `从「${query.column}」取现有样本，填入「${query.field}」，点击「${query.button}」。将数据列 searchValue 的 AUTO 改为指定值可覆盖样本。`,
        `查询实际完成，结果中包含样本，所有返回记录均符合「${query.column}」条件。没有可用样本时记录受阻。`, { evidence, query });
      add('empty', '无匹配查询', `为「${query.field}」填入本次唯一查询标识，点击「${query.button}」。`,
        '查询实际完成，目标业务主表无记录并显示空态。', { evidence, query });
      if (sample.queryButtons.includes('重置')) {
        add('reset', '重置查询条件', `在「${query.field}」填入唯一标识，点击「重置」。`,
          `该输入恢复到初始状态。`, { evidence, query });
      }
    }
    if (safeCreateForms.has(item.id) && sample.queryButtons.includes('新增')) {
      const inlineField = inlineCreate.get(item.id);
      if (inlineField) {
        add('add-form', '新增表单与取消', '点击「新增」，核对清空表单提示并点击「取消」。',
          `提示关闭，原表单仍可使用，字段「${inlineField}」保持可见。`, { evidence, inlineField });
      } else {
        add('add-form', '新增表单与取消', '点击「新增」，检查出现的业务表单，再关闭或取消。', '新增表单可见，取消后退出编辑。', { evidence });
      }
    }

    if (item.id === '1706') {
      add('required', '新增必填项', '打开新增页，检查「标签类型」和「条码分割符」的必填标识，再返回列表。',
        '两个字段均标记为必填，且可以返回解析列表。', { evidence });
    }
    row.pending = [...new Set(sample.queryButtons.filter((button) =>
      (writeActions.test(button) || remaining && remainingActions.test(button)) && button !== '导入/导出'))];
    if (item.id === '1941') row.pending.unshift('开始盘点', '盘点结束');
    if (sample.queryButtons.includes('导入/导出')) row.pending.push('导入与导出');
    if (!row.pending.length && desktopFlow.test(sample.route)) row.pending.push(name);
    if (row.pending.length) {
      const prerequisites = externalActions.test([name, ...row.pending].join(' ')) ?
        '需要专用测试记录及对应接口、打印服务或现场设备。' : '需要专用测试记录、初始业务状态、结果回查条件及清理方案。';
      add('integration', '业务操作（待联调）', `核对现场入口「${row.pending.join('、')}」及执行前置条件。`, prerequisites,
        { evidence, pending: `待联调：${row.pending.join('、')}。${prerequisites}` });
    }
  }
  return { definitions, coverage };
}

export function datasetFor(action) {
  if (action === 'query') return {
    schema: { columns: ['searchValue'], required: [], example: { searchValue: 'AUTO' } },
    csv: 'searchValue\r\nAUTO\r\n'
  };
  if (['empty', 'reset'].includes(action)) return {
    schema: { columns: ['prefix'], required: [], example: { prefix: 'ATP' } },
    csv: 'prefix\r\nATP\r\n'
  };
  return null;
}
