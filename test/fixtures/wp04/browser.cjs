async (page) => {
  const out = '.playwright-mcp';
  const checks=[], network=[], consoleLog=[];
  const assert=(name,value,detail)=>{ checks.push({name,pass:!!value,detail}); if(!value) throw new Error(name+': '+JSON.stringify(detail)); };
  page.on('response',r=>network.push({url:r.url(),status:r.status()}));
  page.on('requestfailed',r=>network.push({url:r.url(),failure:r.failure()}));
  page.on('console',m=>consoleLog.push({type:m.type(),text:m.text()}));
  page.on('pageerror',e=>consoleLog.push({type:'pageerror',text:e.message}));
  const base='http://127.0.0.1:14714';
  const json=async(url)=>{ const r=await page.request.get(base+url);return {status:r.status(),data:await r.json()}; };
  const rows=()=>page.locator('#sessionTable tbody tr[data-session]');
  const ids=()=>rows().evaluateAll(es=>es.map(e=>e.dataset.session));
  const title=async(t)=>{await page.waitForFunction(t=>document.querySelector('#drawerTitle').textContent===t,t);};
  try {
    await page.setViewportSize({width:1440,height:900});
    await page.goto(base+'/#view=sessions');await page.reload();
    await rows().first().waitFor();
    for(const transport of ['HTTP','RPC']) {
      const pages=[];
      for(let p=1;p<=3;p++) {
        const q={range:'7d',page:p,pageSize:30,sort:'updated'};
        const r=await json(transport==='HTTP'?'/api/sessions?'+new URLSearchParams(q):'/fixture/rpc?'+new URLSearchParams({method:'sessions',input:JSON.stringify(q)}));
        assert(transport+' page '+p,r.status===200&&r.data.total===65&&r.data.items.length===(p===3?5:30),{total:r.data.total,count:r.data.items?.length});pages.push(...r.data.items.map(x=>x.id));
      }
      assert(transport+' no omissions/duplicates',new Set(pages).size===65,pages);
      for(const input of [{sort:'body'},{pageSize:101}]) {
        const r=await json(transport==='HTTP'?'/api/sessions?'+new URLSearchParams(input):'/fixture/rpc?'+new URLSearchParams({method:'sessions',input:JSON.stringify(input)}));
        assert(transport+' rejects '+JSON.stringify(input),r.status===400,r);
      }
      const q={query:'low-cost',errorsOnly:true};
      const r=await json(transport==='HTTP'?'/api/sessions?'+new URLSearchParams(q):'/fixture/rpc?'+new URLSearchParams({method:'sessions',input:JSON.stringify(q)}));
      assert(transport+' low-cost failure',r.data.total===1&&r.data.items[0].id==='session-64',r.data);
    }
    const all=[];
    for(let p=1;p<=3;p++) {
      if(p>1){await page.locator('#sessionPagination [data-session-page="'+p+'"]').click();await page.waitForFunction(p=>document.querySelector('#sessionPagination').textContent.includes('第 '+p+' /'),p);}
      const list=await ids(); assert('browser page '+p,list.length===(p===3?5:30),list);all.push(...list);
    }
    assert('browser 65 unique',new Set(all).size===65,all);
    await page.locator('#sessionSearch').fill('low-cost');await page.locator('#sessionSearchBtn').click();await page.locator('#sessionErrors').check();
    await page.waitForFunction(()=>document.querySelector('#sessionPagination').textContent.includes('共 1 条'));
    assert('browser low cost failure',JSON.stringify(await ids())==='["session-64"]',await ids());
    await page.screenshot({path:out+'/search-1440.png'});
    await page.locator('#sessionSearch').fill('');await page.locator('#sessionErrors').uncheck();await page.locator('#sessionSearchBtn').click();
    await page.waitForFunction(()=>document.querySelectorAll('#sessionTable tbody tr').length===30);
    await page.locator('#sessionTable th[data-sort-col="7"]').click();
    const sorted=await ids(); const refreshed=page.waitForResponse(r=>r.url().includes('/api/sessions'));
    await refreshed; // actual automatic 8-second data refresh, no direct render invocation
    await page.waitForFunction(expected=>JSON.stringify([...document.querySelectorAll('#sessionTable tbody tr')].map(e=>e.dataset.session))===expected,JSON.stringify(sorted));
    assert('sort survives automatic refresh',JSON.stringify(sorted)===JSON.stringify(await ids()),await ids());
    await page.locator('#sessionSearch').fill('session-00');await page.locator('#sessionSearchBtn').click();await page.waitForFunction(()=>document.querySelectorAll('#sessionTable tbody tr').length===1);
    await rows().first().focus();await page.keyboard.press('Enter');await title('session 0');
    assert('keyboard opens and focuses close',await page.locator('#drawerClose').evaluate(e=>e===document.activeElement));
    const detail=await json('/api/session/session-00?toolPage=19');
    assert('181 tools / 19 pages / final 1',detail.data.toolCount===181&&detail.data.toolPages===19&&detail.data.tools.length===1,{count:detail.data.toolCount,pages:detail.data.toolPages,last:detail.data.tools.length});
    assert('309 estimated and direct independent',detail.data.pluginTools.filter(x=>x.estimated&&x.source==='metadata').length===309&&detail.data.pluginTools.filter(x=>!x.estimated&&x.source==='direct').length===1);
    const rpcDetail=await json('/fixture/rpc?'+new URLSearchParams({method:'session',input:JSON.stringify({id:'session-00',range:'7d',toolPage:19,pageSize:10})}));
    assert('RPC 181 tools / 19 pages / final 1',rpcDetail.status===200&&rpcDetail.data.toolCount===181&&rpcDetail.data.toolPages===19&&rpcDetail.data.tools.length===1,{count:rpcDetail.data.toolCount,pages:rpcDetail.data.toolPages,last:rpcDetail.data.tools.length});
    assert('RPC metadata independent',rpcDetail.data.pluginTools.filter(x=>x.estimated&&x.source==='metadata').length===309&&rpcDetail.data.pluginTools.filter(x=>!x.estimated&&x.source==='direct').length===1);
    assert('browser direct + estimated labels',await page.locator('#drawerBody').innerText().then(t=>t.includes('估算 · metadata')&&t.includes('直接调用 · direct')));
    await page.screenshot({path:out+'/metadata-1440.png'});
    for(let p=2;p<=31;p++) await page.locator('[data-drawer-page="capabilities:'+p+'"]').click();
    const lastMetadata=await page.locator('[data-drawer-panel="capabilities"]').innerText();
    assert('metadata final page reachable and estimated',lastMetadata.includes('第 31 / 31 页')&&lastMetadata.includes('search_308')&&lastMetadata.includes('估算 · metadata'),lastMetadata);
    await page.screenshot({path:out+'/metadata31-1440.png'});
    await page.locator('[data-drawer-tab="tools"]').click();
    for(let p=2;p<=19;p++) {await page.locator('[data-drawer-page="tools:'+p+'"]').click();await page.waitForFunction(p=>document.querySelector('[data-drawer-panel="tools"]').textContent.includes('第 '+p+' /'),p);}
    assert('browser tool page19',await page.locator('[data-drawer-panel="tools"] .tool-row').count()===1,await page.locator('[data-drawer-panel="tools"]').innerText());
    for(const width of [1440,554,390]) {
      await page.setViewportSize({width,height:900});
      await page.screenshot({path:out+'/tools19-'+width+'.png'});
      const box=await page.locator('#drawer').boundingBox(); assert('drawer fits '+width,box.x>=-1&&box.x+box.width<=width+1,box);
    }
    await page.locator('#drawerClose').focus();await page.keyboard.press('Shift+Tab');
    assert('reverse Tab contained',await page.locator('#drawer').evaluate(e=>e.contains(document.activeElement)));
    await page.keyboard.press('Tab');assert('Tab wraps to close',await page.locator('#drawerClose').evaluate(e=>e===document.activeElement));
    for(let i=0;i<12;i++){await page.keyboard.press('Tab');assert('Tab contained '+i,await page.locator('#drawer').evaluate(e=>e.contains(document.activeElement)));}
    await page.keyboard.press('Escape');assert('Escape restores row trigger',await rows().first().evaluate(e=>e===document.activeElement));
    // Gate A's actual HTTP response (success and failure), then let B render first.
    for(const failure of [false,true]) {
      let release; const gate=new Promise(r=>release=r); let arrived;const started=new Promise(r=>arrived=r);let finish;const done=new Promise(r=>finish=r);
      await page.route('**/api/session/session-00?*',async route=>{const response=await route.fetch();arrived();await gate;if(failure)await route.fulfill({status:500,json:{error:'synthetic delayed A failure'}});else await route.fulfill({response});finish();});
      await rows().first().click();await started;
      // Existing row normal event handler, not calling app internals. B is searched after closing A.
      await page.keyboard.press('Escape');await page.locator('#sessionSearch').fill('session-01');await page.locator('#sessionSearchBtn').click();await page.locator('[data-session="session-01"]').waitFor();await page.locator('[data-session="session-01"]').click();await title('session 1');
      release();await done;await page.unroute('**/api/session/session-00?*');await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      await page.waitForFunction(()=>document.querySelector('#drawerTitle').textContent==='session 1');
      assert('late A '+(failure?'failure':'success')+' leaves B',await page.locator('#drawerSub').innerText().then(t=>t.includes('session-01')));
      await page.keyboard.press('Escape');await page.locator('#sessionSearch').fill('session-00');await page.locator('#sessionSearchBtn').click();await page.locator('[data-session="session-00"]').waitFor();
    }
    await rows().first().click();await title('session 0');await page.reload();await title('session 0');assert('reload deep link restored',page.url().includes('session=session-00'));
    await page.goto(base+'/#view=sessions&session=deleted-fixture');await page.reload();await page.getByText('加载失败：not found',{exact:true}).waitFor();
    await page.screenshot({path:out+'/404-390.png'});assert('404 recoverable drawer',await page.locator('#drawerClose').isVisible());await page.keyboard.press('Escape');
    const recoveryId=await rows().first().getAttribute('data-session');await rows().first().click();await page.waitForFunction(id=>document.querySelector('#drawerSub').textContent.includes(id)&&document.querySelector('#drawerTitle').textContent!=='加载中…',recoveryId);assert('recover after 404',await page.locator('#drawer').isVisible());
    return {checks:checks.length,passed:checks.filter(x=>x.pass).length,out};
  } finally {
    await page.evaluate(result => {window.wp04Evidence=result;}, {checks,network,console:consoleLog});
  }
}
