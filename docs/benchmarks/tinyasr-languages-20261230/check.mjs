import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('../../../', import.meta.url));
const [source, fixtures, out] = process.argv.slice(2);
if (!source || !fixtures || !out) throw new Error('Usage: node check.mjs PINNED_TINYASR_CHECKOUT WAV_FIXTURES_DIR OUTPUT_DIR');
fs.mkdirSync(out, { recursive: true });
const server=spawn(process.execPath,[root+'/__TEST__/static-server.mjs'],{env:{...process.env,PORT:'4225'},stdio:'ignore'});let browser;
try{
 await new Promise(r=>setTimeout(r,700));browser=await chromium.launch();const context=await browser.newContext({serviceWorkers:'block'});
 await context.route('https://raw.githubusercontent.com/dkaraush/tinyasr/**',r=>r.fulfill({path:source+'/'+new URL(r.request().url()).pathname.split('/').slice(4).join('/'),headers:{'Access-Control-Allow-Origin':'*'}}));
 const page=await context.newPage();await page.addInitScript(()=>{const Native=Worker;window.Worker=class extends Native{constructor(url,opts){super(url,opts);if(String(url).includes('tinyasr.worker')||opts?.name==='tinyasr'){window.__worker=this;this.addEventListener('message',({data})=>{if(data.type==='result')window.__result=data.output;if(data.type==='error')window.__error=data;});}}};});
 await page.goto('http://localhost:4225');await page.waitForSelector('#hypertranscript [data-m]');await page.evaluate(()=>document.getElementById('setting-experimental').click());
 const records=[];
 for(const code of ['it','es','it','en','fr','de','fr','it']){
 const file=`${fixtures}/${code}.wav`;
 await page.selectOption('#tinyasr-language',code,{force:true});await page.setInputFiles('#tinyasr-file',file);
 await page.evaluate(()=>{window.__result=null;window.__error=null;document.getElementById('transcribe-modal').checked=true;document.getElementById('tinyasr-submit-btn').click();});
 await page.waitForFunction(()=>window.__result||window.__error,null,{timeout:120000});const result=await page.evaluate(()=>({output:window.__result,error:window.__error}));assert.equal(result.error,null);assert.ok(result.output.words.length>10);assert.equal(result.output.language,code);
 await page.waitForSelector('#hypertranscript span[data-m]');const language=await page.evaluate(()=>HyperaudioSave.getProjectLanguage());assert.equal(language,code);
 records.push({code,...result});console.log('SPEECH',code,result.output.words.map(w=>w.text).join(' '));fs.writeFileSync(out+'/speech.json',JSON.stringify(records,null,2));
 }
 // Verify that every catalog decoder accepts its code with the real WASM/model.
 // Silence validates loading/API compatibility only, never recognition quality.
 await page.evaluate(()=>window.__worker.terminate());
 const catalog=await page.evaluate(()=>HyperaudioTinyASR.models.slice().sort((a,b)=>a.file.localeCompare(b.file)));
 await page.evaluate(()=>{
 const cfg=HyperaudioTinyASR;window.__catalogWorker=new Worker('/js/tinyasr.worker.js');window.__catalogWorker.onmessage=async({data})=>{
 if(data.type==='result'||data.type==='error')window.__catalogResult=data;
 if(data.type==='download')try{const bytes=await(await fetch(data.url)).arrayBuffer();window.__catalogWorker.postMessage({type:'DOWNLOAD_RESPONSE',id:data.id,bytes,fromCache:false},[bytes]);}catch(e){window.__catalogWorker.postMessage({type:'DOWNLOAD_RESPONSE',id:data.id,error:e.message});}
 };});
 const results=[];
 for(const [i,m] of catalog.entries()){
 await page.evaluate(({m,i})=>{window.__catalogResult=null;window.__catalogWorker.postMessage({type:'INFERENCE_REQUEST',runId:i+1,config:HyperaudioTinyASR,language:m.value,audio:new Float32Array(16000)});},{m,i});
 await page.waitForFunction(()=>window.__catalogResult,null,{timeout:120000});const result=await page.evaluate(()=>window.__catalogResult);assert.equal(result.type,'result',JSON.stringify(result));assert.equal(result.output.language,m.languageTag||m.value);results.push({code:m.value,file:m.file,language:result.output.language,words:result.output.words.length});console.log('CATALOG',i+1,m.value);fs.writeFileSync(out+'/catalog.json',JSON.stringify(results,null,2));
 }
 assert.equal(results.length,94);
 console.log('PASS: 8 speech runs, 94 catalog configurations');
}finally{await browser?.close();server.kill();}
