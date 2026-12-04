const {test}=require('@playwright/test');
const {runPilot}=require('./runtime.cjs');
const selections=(process.env.JMOM_PILOT_VERIFY||'bu:create').split(',');
for(const selection of selections){
  const [kind,action]=selection.split(':');
  test(`${kind}:${action}`,async({page},testInfo)=>{
    test.setTimeout(180000);
    await runPilot(page,{kind,action,key:`probe-${kind}-${action}`},testInfo);
  });
}
