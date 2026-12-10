import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import puppeteer from 'puppeteer-core';

/** Open the real frontend with the disposable owner session. Never use an existing browser profile. */
export async function verifyBrowserOrganize(base:string,cookies:string,projectId:string,executablePath:string) {
  assert.equal(new URL(base).hostname,'127.0.0.1');
  const root=fileURLToPath(new URL('../../../../../apps/frontend/',import.meta.url));
  const server=await createServer({root,logLevel:'error',define:{'import.meta.env.VITE_API_BASE_URL':JSON.stringify('/')},
    server:{host:'127.0.0.1',port:0,open:false,proxy:{'/api':{target:base,ws:true,
      configure(proxy){proxy.on('proxyReq',request=>request.setHeader('origin',base));}}}}});
  try {
    await server.listen();
    const address=server.httpServer!.address();
    assert(address && typeof address!=='string');
    const origin='http://127.0.0.1:'+address.port;
    const browser=await puppeteer.launch({executablePath,headless:true});
    try {
      await browser.setCookie(...cookies.split('; ').map(pair=>{
        const index=pair.indexOf('=');return {name:pair.slice(0,index),value:pair.slice(index+1),domain:'127.0.0.1',path:'/'};
      }));
      const page=await browser.newPage();
      await page.evaluateOnNewDocument('window._env_ = '+JSON.stringify({VITE_API_BASE_URL:origin,VITE_API_BASE_PATH:'/api/v1'}));
      await page.goto(origin+'/#settings/memory',{waitUntil:'domcontentloaded'});
      const selector='select[aria-label="Memory scope"]';
      await page.waitForSelector(selector,{timeout:90000});
      await page.waitForSelector(selector+' option[value="'+projectId+'"]');
      console.info('Chrome opened Memory settings and loaded project choices.');
      for (const [id,name] of [['','Personal'],[projectId,'Calendar fixture']]) {
        await page.select(selector,id);
        const button=await page.waitForSelector('button::-p-text(Organize now)',{visible:true});
        assert(button);
        const [response]=await Promise.all([
          page.waitForResponse(r=>r.url()===origin+'/api/v1/memories/organize' && r.request().method()==='POST'),
          button.click(),
        ]);
        assert.equal(response.status(),202);
        assert.deepEqual(JSON.parse(response.request().postData()!),{projectId:id || null});
        assert.deepEqual(await response.json(),{queued:0});
        await page.waitForFunction("Array.from(document.querySelectorAll('[role=status]')).some(node=>node.textContent?.includes("+JSON.stringify(name+' ·')+"))");
      }
      if (process.env.GAIA_MEMORY_WEB_SCREENSHOT) await (await import('node:fs/promises')).writeFile(process.env.GAIA_MEMORY_WEB_SCREENSHOT,await page.screenshot());
      console.info('Chrome rendered the normal web app and confirmed both scope payloads, HTTP 202 receipts and visible results.');
    } finally {await browser.close();}
  } finally {await server.close();}
}
