// Print a config entry. No repository file is read or executed on the host.
import { pathToFileURL } from 'node:url';
export function browserCheck(targetId, image, path, device) {
  const widths = { phone: [390, 844], tablet: [820, 1180], desktop: [1440, 900] };
  if (
    !/^[\w-]+$/.test(targetId) ||
    !/^[a-z0-9][a-z0-9/_:.-]*@sha256:[a-f0-9]{64}$/.test(image) ||
    !/^[\w./-]+\.html?$/.test(path) ||
    path.startsWith('/') ||
    path.split('/').some((s) => !s || s === '..') ||
    !Object.hasOwn(widths, device)
  )
    throw Error('Expected target, pinned image, relative HTML file and viewport');
  const [width, height] = widths[device];
  const script = `const {spawn}=require('node:child_process'),fs=require('node:fs');
 const root='/ms-playwright/',dir=fs.readdirSync(root).find(x=>/^chromium-[0-9]+$/.test(x));
 const child=spawn(root+dir+'/chrome-linux64/chrome',['--headless','--single-process','--no-zygote','--num-raster-threads=1','--disable-software-rasterizer','--disable-extensions','--disable-crash-reporter','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--no-first-run','--disable-background-networking','--user-data-dir=/tmp/probe','--remote-debugging-pipe','about:blank'],{stdio:['ignore','ignore','ignore','pipe','pipe']});
 let seq=0,buf='';const queue=new Map();
 child.stdio[4].setEncoding('utf8').on('data',s=>{buf+=s;let i;while((i=buf.indexOf(String.fromCharCode(0)))>=0){
 const msg=JSON.parse(buf.slice(0,i));buf=buf.slice(i+1);if(queue.has(msg.id)){queue.get(msg.id)(msg);queue.delete(msg.id)}}});
 const send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{queue.set(++seq,m=>m.error?reject(Error(m.error.message)):resolve(m.result));child.stdio[3].write(JSON.stringify({id:seq,sessionId,method,params})+String.fromCharCode(0))});
 child.on('exit',()=>{if(queue.size)process.exit(2)});
 const timer=setTimeout(()=>{child.kill();process.exit(2)},16000);
 (async()=>{
 const {targetId}=await send('Target.createTarget',{url:'about:blank'});
 const {sessionId}=await send('Target.attachToTarget',{targetId,flatten:true});
 const run=(m,p)=>send(m,p,sessionId);
 await run('Emulation.setDeviceMetricsOverride',{width:${width},height:${height},mobile:${device !== 'desktop'},deviceScaleFactor:1});
 await run('Page.navigate',{url:'file:///work/${path}'});
 await new Promise(r=>setTimeout(r,1200));
 const {result}=await run('Runtime.evaluate',{expression:'({url:location.href,ready:document.readyState,title:document.title.slice(0,128),width:innerWidth,content:document.documentElement.scrollWidth,missingAlt:document.querySelectorAll("img:not([alt])").length})',returnByValue:true});
 const v=result.value;if(v.url!=='file:///work/${path}'||v.ready!=='complete')throw Error('Page unavailable');
 const shot=await run('Page.captureScreenshot',{format:'jpeg',quality:55,clip:{x:0,y:0,width:${width},height:${height},scale:0.22}});
 console.log(JSON.stringify({viewport:'${device}',...v,jpeg:shot.data.length<14000?shot.data:undefined}));
 process.exitCode=v.content>v.width||v.missingAlt?1:0;
 })().catch(e=>{console.error(e.message);process.exitCode=2}).finally(()=>{clearTimeout(timer);child.kill()})`;
  const command = "node -e '" + script.replaceAll("'", "'\\''") + "'";
  if (command.length > 4000) throw Error('Probe exceeds command budget');
  return {
    id: 'browser-' + targetId + '-' + device,
    targetId,
    name: 'Check ' + path + ' · ' + device,
    image,
    command,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(browserCheck(...process.argv.slice(2)), null, 2));
