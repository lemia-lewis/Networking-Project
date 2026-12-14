// Optional local smoke test. Set CHROME_PATH to a Chromium executable.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, cpSync, writeFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';

const dir = mkdtempSync(resolve('test', 'browser-'));
const profile = mkdtempSync(resolve(tmpdir(), 'chat-smoke-'));
cpSync('public', resolve(dir,'public'), { recursive: true });
cpSync('server.js', resolve(dir,'server.js'));
const app = spawn(process.execPath, [resolve(dir,'server.js')], {
  env: { ...process.env, PORT: '0', ROOM_KEY: 'demo' }, windowsHide: true
});
const [line] = await once(app.stdout, 'data');
const port = line.toString().match(/localhost:(\d+)/)[1];
let chrome;
const report = createServer((req,res) => {
  res.end();
  console.log(req.url);
  process.exitCode = req.url === '/pass' ? 0 : 1;
  finish();
});
report.listen(0, '127.0.0.1');
await once(report, 'listening');
writeFileSync(resolve(dir,'public/check.html'), `
<iframe src="/"></iframe><iframe src="/"></iframe><iframe src="/display.html"></iframe>
<script>
onload = async () => {
 const get = (i,id) => frames[i].document.getElementById(id);
 let step = 'join';
 const wait = async fn => {
   for(let i=0;i<180;i++) {
     if(fn()) return;
     await new Promise(r => setTimeout(r,100));
   }
   throw Error(step);
 };
 try {
   for(let i=0;i<3;i++) {
     frames[i].confirm = () => true;
     if(i<2) get(i,'name').value='User'+i;
     get(i,'key').value='demo';
     get(i,'join-form').requestSubmit();
   }
   await wait(()=>get(0,'peers').children.length===2);
   for (const mode of ['rtc','relay']) {
     step = mode+' links';
     const select=get(0,'transport');
     select.value=mode;
     select.onchange();
     await wait(()=>get(1,'transport').value===mode && get(0,'transport').value===mode && !get(0,'text').disabled);
     step = mode+' delivery';
     get(0,'text').value=mode;
     get(0,'send-form').requestSubmit();
     await wait(()=>get(1,'messages').textContent.includes(mode) && get(0,'messages').lastChild.textContent.includes('Display'));
     if(mode==='rtc') {
       step='receipt';
       await wait(()=>!get(2,'got-it').disabled);
       get(2,'got-it').click();
       await wait(()=>get(0,'messages').textContent.includes('Heard'));
     }
   }
   step='pass';
 } catch(e) { step+=' '+e.message+' '+get(0,'status').textContent+' '+get(0,'peers').textContent; }
 fetch('http://127.0.0.1:${report.address().port}/'+encodeURIComponent(step),{mode:'no-cors'});
};
</script>`);
const timer = setTimeout(() => { process.exitCode = 1; finish(); }, 45000);
function finish() {
  clearTimeout(timer);
  report.close();
  chrome.kill();
  app.kill();
  setTimeout(() => {
    for (const path of [dir, profile]) rmSync(path, { recursive:true, force:true, maxRetries:5 });
  }, 1000);
}
chrome = spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ['--headless','--no-first-run','--disable-background-networking','--user-data-dir='+profile,'http://127.0.0.1:'+port+'/check.html'],
  { windowsHide:true, stdio:'ignore' });
chrome.on('error', err => { console.error(err); process.exitCode = 1; finish(); });
