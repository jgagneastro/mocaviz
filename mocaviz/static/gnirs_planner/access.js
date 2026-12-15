'use strict';
// Browser authentication stays inside the same-origin team path.
const GNIRSAccess=(()=>{
  const headers={'Content-Type':'application/json'};
  const prefix=location.pathname.replace(/\/gnirs-planner\/?$/,'');
  const selections=new Map();
  async function api(path,options={}){
    const requestUrl=new URL(path,location.origin);
    const operation=requestUrl.pathname.replace('/api/','');
    if(!/^[a-z-]+$/.test(operation))throw Error('Unsupported planner operation.');
    const body={...Object.fromEntries(requestUrl.searchParams),...(options.body?JSON.parse(options.body):{})};
    if(body.id){
      if(!selections.has(body.id))throw Error('Selection expired. Change a filter to recalculate.');
      body.filters=selections.get(body.id);
    }
    if(options.method==='POST'&&operation.startsWith('regenerate'))body.action='start';
    const response=await fetch(prefix+'/api/gnirs/'+operation,{
      method:'POST',headers,body:JSON.stringify(body),cache:'no-store',credentials:'same-origin',referrerPolicy:'no-referrer',
    });
    if(response.ok&&operation==='selection'&&!body.id){
      const result=await response.clone().json();selections.set(result.id,body.filters||{});
      while(selections.size>12)selections.delete(selections.keys().next().value);
    }
    return response;
  }
  return Object.freeze({fetch:api});
})();
