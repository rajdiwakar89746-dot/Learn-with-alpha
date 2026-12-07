import "jsr:@supabase/functions-js/edge-runtime.d.ts";
const json=(x:unknown,s=200)=>new Response(JSON.stringify(x),{status:s,headers:{"Content-Type":"application/json"}});
const esc=(s:string)=>s.replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]||c));
const fmt=(v:number)=>Number(v).toLocaleString("en-US",{maximumFractionDigits:10});
async function getJson(url:string):Promise<any>{const r=await fetch(url,{headers:{Accept:"application/json","User-Agent":"Mozilla/5.0 AlphaScanner"},signal:AbortSignal.timeout(15000)});if(!r.ok)throw new Error("Market data HTTP "+r.status);return await r.json()}
async function send(bot:string,chat:string,message:string):Promise<number>{const r=await fetch("https://api.telegram.org/bot"+bot+"/sendMessage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:chat,text:message,parse_mode:"HTML",disable_web_page_preview:true}),signal:AbortSignal.timeout(15000)});const d:any=await r.json().catch(()=>({}));if(!r.ok||!d.ok)throw new Error(d.description||"Telegram send failed");return Number(d.result?.message_id||0)}
async function candles(row:any,start:number):Promise<Array<{t:number,closeTime:number,h:number,l:number}>>{
 const symbol=String(row.symbol).replaceAll("/","").toUpperCase();
 if(row.market==="crypto"){
  const bases=["https://data-api.binance.vision","https://api1.binance.com","https://api2.binance.com"];
  let last:any;for(const base of bases){try{const a=await getJson(base+"/api/v3/klines?symbol="+encodeURIComponent(symbol)+"&interval=5m&startTime="+start+"&limit=200");return (a||[]).map((x:any)=>({t:Number(x[0]),closeTime:Number(x[6]),h:Number(x[2]),l:Number(x[3])})).filter((x:any)=>x.closeTime>=start&&x.closeTime<Date.now()).sort((a:any,b:any)=>a.t-b.t)}catch(e){last=e}}
  throw last||new Error("Binance unavailable");
 }
 const d=await getJson("https://biquote.io/api/"+encodeURIComponent(symbol)+"/ohlc?interval=5m&limit=200");
 return (Array.isArray(d?.bars)?d.bars:[]).filter((x:any)=>x.isOpen!==true).map((x:any)=>({t:Date.parse(x.openTime),closeTime:Date.parse(x.openTime)+300000-1,h:Number(x.high),l:Number(x.low)})).filter((x:any)=>Number.isFinite(x.t)&&x.closeTime>=start&&x.closeTime<Date.now()).sort((a:any,b:any)=>a.t-b.t);
}
Deno.serve(async(req:Request)=>{
 if(req.method!=="POST")return json({ok:false,error:"POST required"},405);
 const url=(Deno.env.get("SUPABASE_URL")||"").replace(/\/$/,""),service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"",bot=Deno.env.get("BOT_TOKEN")||"",channel=Deno.env.get("PRIVATE_CHANNEL_ID")||"",secret=req.headers.get("x-monitor-key")||"",testKey=Deno.env.get("ALPHA_SCANNER_TEST_KEY")||"";
 if(!url||!service||!secret)return json({ok:false,error:"Required configuration missing"},503);
 const h={apikey:service,Authorization:"Bearer "+service,"Content-Type":"application/json"};
 if(testKey){if(secret.length!==testKey.length||![...secret].every((c,i)=>c===testKey[i]))return json({ok:false,error:"Unauthorized"},401);}
 else{if(!bot||!channel)return json({ok:false,error:"Telegram configuration missing"},503);const auth=await fetch(url+"/rest/v1/rpc/alpha_monitor_secret_matches",{method:"POST",headers:h,body:JSON.stringify({candidate:secret}),signal:AbortSignal.timeout(10000)});if(!auth.ok||await auth.json()!==true)return json({ok:false,error:"Unauthorized"},401);}
 let personal="";if(bot&&channel){const chatRes=await fetch(url+"/rest/v1/rpc/alpha_get_report_chat_id",{method:"POST",headers:h,body:"{}",signal:AbortSignal.timeout(10000)});personal=chatRes.ok?String(await chatRes.json()||""):"";}
 const loaded=await fetch(url+"/rest/v1/alpha_market_scan_candidates?select=id,market,symbol,direction,entry_timeframe,signal_time,entry,stop_loss,target_1,target_2,status,target_1_hit_at,last_checked_at&status=in.(posted,target_1_hit)&order=id.asc",{headers:h,signal:AbortSignal.timeout(15000)});
 if(!loaded.ok)throw new Error("Candidate query failed HTTP "+loaded.status);
 const rows=await loaded.json();let checked=0,updates=0,errors=0;const samples:string[]=[];
 for(const row of rows){try{
  const start=Math.max(Number(row.signal_time)+1,row.last_checked_at?Date.parse(row.last_checked_at)+1:0);
  const bars=await candles(row,start);const isLong=row.direction==="LONG",sl=Number(row.stop_loss),t1=Number(row.target_1),t2=row.target_2==null?null:Number(row.target_2);let t1Hit=Boolean(row.target_1_hit_at),currentStatus=String(row.status);
  for(const bar of bars){
   const stopHit=isLong?bar.l<=sl:bar.h>=sl,firstHit=isLong?bar.h>=t1:bar.l<=t1,secondHit=t2!==null&&(isLong?bar.h>=t2:bar.l<=t2);
   if(stopHit){
    const prior=currentStatus;const claim=await fetch(url+"/rest/v1/alpha_market_scan_candidates?id=eq."+row.id+"&status=eq."+prior,{method:"PATCH",headers:{...h,Prefer:"return=representation"},body:JSON.stringify({status:"updating_sl"})});
    if(!claim.ok||!(await claim.json()).length)break;
    const msg="🛑 <b>LEARN WITH ALPHA · STOP LOSS HIT</b>\n\n<b>"+esc(row.symbol)+"</b> · "+(isLong?"🟢 LONG / BUY":"🔴 SHORT / SELL")+"\n<b>Entry:</b> "+fmt(Number(row.entry))+"\n<b>Stop Loss:</b> "+fmt(sl)+"\n<b>TP1:</b> "+fmt(t1)+"\n<b>TP2:</b> "+(t2===null?"Not confirmed":fmt(t2))+"\n\n<b>Status:</b> Stop Loss reached";
    try{await send(bot,channel,msg)}catch(e){await fetch(url+"/rest/v1/alpha_market_scan_candidates?id=eq."+row.id,{method:"PATCH",headers:h,body:JSON.stringify({status:prior})});throw e}let pErr:string|null=null;try{if(!personal)throw new Error("Personal chat not configured");await send(bot,personal,msg)}catch(e){pErr=String(e)}
    const patch=await fetch(url+"/rest/v1/alpha_market_scan_candidates?id=eq."+row.id,{method:"PATCH",headers:h,body:JSON.stringify({status:"stop_loss_hit",stop_loss_hit_at:new Date(bar.closeTime).toISOString(),last_checked_at:new Date(bar.closeTime).toISOString(),personal_telegram_error:pErr})});if(!patch.ok)throw new Error("Stop-loss state save failed");updates++;break;
   }
   if(!t1Hit&&firstHit){
    const claim=await fetch(url+"/rest/v1/alpha_market_scan_candidates?id=eq."+row.id+"&status=eq.posted",{method:"PATCH",headers:{...h,Prefer:"return=representation"},body:JSON.stringify({status:"updating_t1"})});
    if(!claim.ok||!(await claim.json()).length)break;
    const msg="🎯 <b>LEARN WITH ALPHA · TARGET 1 HIT</b>\n\n<b>"+esc(row.symbol)+"</b> · "+(isLong?"🟢 LONG / BUY":"🔴 SHORT / SELL")+"\n<b>Entry:</b> "+fmt(Number(row.entry))+"\n<b>Target 1:</b> "+fmt(t1)+"\n<b>Stop Loss:</b> "+fmt(sl)+"\n\n<b>Status:</b> Target 1 reached";
    try{await send(bot,channel,msg)}catch(e){await fetch(url+"/rest/v1/alpha_market_scan_candidates?id=eq."+row.id,{method:"PATCH",headers:h,body:JSON.stringify({status:"posted"})});throw e}let pErr:string|null=null;try{if(!personal)throw new Error("Personal chat not configured");await send(bot,personal,msg)}catch(e){pErr=String(e)}
    const patch=await fetch(url+"/rest/v1/alpha_market_scan_candidates?id=eq."+row.id,{method:"PATCH",headers:h,body:JSON.stringify({status:"target_1_hit",target_1_hit_at:new Date(bar.closeTime).toISOString(),last_checked_at:new Date(bar.closeTime).toISOString(),personal_telegram_error:pErr})});if(!patch.ok)throw new Error("Target-1 state save failed");t1Hit=true;currentStatus="target_1_hit";updates++;
   }
   if(t1Hit&&secondHit){
    const prior=currentStatus;const claim=await fetch(url+"/rest/v1/alpha_market_scan_candidates?id=eq."+row.id+"&status=eq."+prior,{method:"PATCH",headers:{...h,Prefer:"return=representation"},body:JSON.stringify({status:"updating_t2"})});
    if(!claim.ok||!(await claim.json()).length)break;
    const msg="🏆 <b>LEARN WITH ALPHA · TARGET 2 HIT</b>\n\n<b>"+esc(row.symbol)+"</b> · "+(isLong?"🟢 LONG / BUY":"🔴 SHORT / SELL")+"\n<b>Entry:</b> "+fmt(Number(row.entry))+"\n<b>Target 1:</b> "+fmt(t1)+"\n<b>Target 2:</b> "+fmt(t2 as number)+"\n\n<b>Status:</b> Target 2 reached";
    try{await send(bot,channel,msg)}catch(e){await fetch(url+"/rest/v1/alpha_market_scan_candidates?id=eq."+row.id,{method:"PATCH",headers:h,body:JSON.stringify({status:prior})});throw e}let pErr:string|null=null;try{if(!personal)throw new Error("Personal chat not configured");await send(bot,personal,msg)}catch(e){pErr=String(e)}
    const patch=await fetch(url+"/rest/v1/alpha_market_scan_candidates?id=eq."+row.id,{method:"PATCH",headers:h,body:JSON.stringify({status:"target_2_hit",target_2_hit_at:new Date(bar.closeTime).toISOString(),last_checked_at:new Date(bar.closeTime).toISOString(),personal_telegram_error:pErr})});if(!patch.ok)throw new Error("Target-2 state save failed");updates++;break;
   }
   const keep=await fetch(url+"/rest/v1/alpha_market_scan_candidates?id=eq."+row.id,{method:"PATCH",headers:h,body:JSON.stringify({last_checked_at:new Date(bar.closeTime).toISOString()})});if(!keep.ok)throw new Error("Monitor cursor update failed");
  }
  checked++;
 }catch(e){errors++;if(samples.length<8)samples.push(row.symbol+": "+String(e));console.error("alpha-global-target-monitor",row.symbol,String(e))}}
 return json({ok:errors===0,checked,updates,errors,errorSamples:samples,personalChatConfigured:Boolean(personal)});
});