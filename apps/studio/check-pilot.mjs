import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { openPilot } from '../../scripts/runtime-studio.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
let count = 0, release;
const edit = process.argv.includes('--edit');
const revised = edit ? '夜深了，空站台上只有两盏灯在嗡嗡作响。':'夜里，车站只剩一盏灯。';
const instruction = '用灯管的声音写出空旷感。';
const waiting = new Promise(resolve=>{release=resolve;});
const pilot = await openPilot({
  edit,
  check:()=>({state:'inspected',codex:'chatgpt'}),
  run:async (notify,input)=>{
    count++;
    if(edit) {
      assert(input.includes(instruction));
      assert(!input.includes('末班车还没到'));
    }
    notify({type:'thread.started',thread_id:'not-visible'});
    notify({type:'turn.started'});
    await waiting;
    notify({type:'item.completed',item:{type:'agent_message',text:edit ? JSON.stringify({text:revised}):revised}});
    notify({type:'turn.completed'});
    return 0;
  },
});
const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome',headless:true});
try {
  const page = await browser.newPage({viewport:{width:1366,height:850}});
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(9000);
  await page.goto(pilot.url+'/studio/');
  if(edit) {
    await page.waitForSelector('#sendPilot:disabled');
    const select = async () => {
      await page.locator('#prose p').filter({hasText:'夜里，车站只剩两盏灯。'}).evaluate(p=>{
        const r = new Range();
        r.selectNodeContents(p.firstChild);
        const s = getSelection();s.removeAllRanges();s.addRange(r);
      });
      await page.click('#annotate.ready');
      assert.equal(await page.isChecked('#authorize'),false);
      await page.check('#authorize');
    };
    await select();
    await page.fill('#noteText','换成冷色调。');
    await page.click('#saveNote');
    await page.waitForSelector('#sendPilot:enabled');
    await select();
    await page.fill('#noteText',instruction);
    await page.click('#saveNote');
    await page.waitForSelector('[aria-label="选择已授权批注"]:visible');
    await page.selectOption('[aria-label="选择已授权批注"]',{label:instruction});
    await page.getByText(instruction,{exact:true}).filter({visible:true}).first().waitFor();
  }
  await page.waitForSelector('#sendPilot:enabled');
  if (process.env.SCREEN_DIR) await page.screenshot({path:join(process.env.SCREEN_DIR,edit?'free-edit.png':'pilot.png')});
  page.once('dialog',d=>d.dismiss());
  await page.click('#sendPilot');
  assert.equal(count,0);
  page.once('dialog',d=>d.accept());
  await page.click('#sendPilot');
  await page.getByText('Codex 已接单',{exact:false}).waitFor();
  const id = await page.textContent('#details small');
  await page.close();
  release();
  const next = await browser.newPage({viewport:{width:390,height:820}});
  next.on('pageerror',e=>errors.push(e.message));
  next.setDefaultTimeout(9000);
  await next.goto(pilot.url+'/studio/');
  await next.getByText('候选已生成',{exact:false}).waitFor();
  assert((await next.textContent('#details small')).startsWith(id));
  assert.equal(count,1);
  await next.getByRole('button',{name:'审阅候选'}).click();
  await next.waitForSelector('#reviewDialog[open]');
  await next.getByText(revised,{exact:true}).first().waitFor();
  assert.deepEqual(errors,[]);
  console.log('OK pilot confirmation, disconnect, same task, mobile review');
} finally {
  release();
  await browser.close();
  await pilot.close();
  await rm(pilot.root,{recursive:true,force:true});
}
