import { webkit } from 'playwright';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('../../../', import.meta.url));
const [source, media, out] = process.argv.slice(2);
if (!source || !media || !out) throw new Error('Usage: node run.mjs PINNED_TINYASR_CHECKOUT PREVIEW_MP3 OUTPUT_DIR');
fs.mkdirSync(out, { recursive: true });
const server=spawn(process.execPath,[root+'/__TEST__/static-server.mjs'],{env:{...process.env,PORT:'4221'},stdio:'ignore'});
let browser; const records=[];
try {
 await new Promise(r=>setTimeout(r,700)); browser=await webkit.launch({headless:true});
 const context=await browser.newContext({serviceWorkers:'allow'});
 await context.route('https://raw.githubusercontent.com/dkaraush/tinyasr/**',route=>route.fulfill({path:source+'/'+new URL(route.request().url()).pathname.split('/').slice(4).join('/'),headers:{'Access-Control-Allow-Origin':'*'}}));
 const page=await context.newPage();
 page.on('console',m=>{if(/Parakeet|error/i.test(m.text()))console.log(m.text())});
 await page.addInitScript(()=>{
  const Native=Worker; window.__events=[];
  window.Worker=class extends Native {constructor(url,options){super(url,options);const engine=String(url).includes('parakeet')?'parakeet':String(url).includes('tinyasr')||options?.name==='tinyasr'?'tinyasr':null;if(engine)this.addEventListener('message',({data})=>{window.__events.push({engine,t:performance.now(),...data}); if(data.type==='result')window.__result=data.output;if(data.type==='error')window.__error=data;});}};
 });
 await page.goto('http://localhost:4221');await page.waitForSelector('#hypertranscript [data-m]');
 const reference=await page.locator('#hypertranscript [data-m]:not(.speaker)').evaluateAll(els=>els.map(e=>({text:e.textContent,start:+e.dataset.m/1000,end:(+e.dataset.m + +e.dataset.d)/1000})));
 fs.writeFileSync(out+'/reference.json',JSON.stringify(reference,null,2));
 console.log('REFERENCE',reference.length,reference.at(-1));
 await page.evaluate(()=>document.getElementById('setting-experimental').click());
 for(const engine of ['tinyasr','parakeet']){
  for(let run=0;run<3;run++){
   await page.evaluate(()=>{window.__events=[];window.__result=null;window.__error=null;document.getElementById('tinyasr-language').value='en';});
   await page.setInputFiles(engine==='tinyasr'?'#tinyasr-file':'#parakeet-file-input',media);
   await page.evaluate(engine=>{window.__start=performance.now();document.getElementById('transcribe-modal').checked=true;document.getElementById(engine==='tinyasr'?'tinyasr-submit-btn':'parakeet-form-submit-btn').click();},engine);
   await page.waitForFunction(()=>window.__result||window.__error,null,{timeout:900000});
   const record=await page.evaluate(()=>({output:window.__result,error:window.__error,events:window.__events,totalSeconds:(performance.now()-window.__start)/1000}));
   records.push({engine,run,...record});fs.writeFileSync(out+'/results.json',JSON.stringify({browser:browser.version(),runtime:'Playwright WebKit / CPU / single thread',records},null,2));
   console.log('RESULT',engine,run,JSON.stringify({seconds:record.output?.seconds,total:record.totalSeconds,words:record.output?.words?.length,error:record.error}));
   if(record.error)break;
   await page.waitForSelector('#hypertranscript span[data-m]',{timeout:30000});
  }
 }
}finally{await browser?.close();server.kill();}
