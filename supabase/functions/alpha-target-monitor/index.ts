const BASES=["https://data-api.binance.vision","https://api1.binance.com","https://api2.binance.com","https://api3.binance.com"];
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json"}});
const esc=(s:string)=>s.replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]||c));
const fmt=(v:number)=>Number(v).toLocaleString("en-US",{maximumFractionDigits:10});
async function binance(path:string){let last:unknown;for(const base of BASES){try{const r=await fetch(base+path,{signal:AbortSignal.timeout(12000),headers:{Accept:"application/json"}});if(!r.ok)throw new Error("Binance HTTP "+r.status);return await r.json();}catch(e){last=e;}}throw new Error("Binance unavailable: "+String(last));}
function chartImageUrl(candles:any[],levels:{label:string;value:number}[],title:string){
  const rows=candles.slice(-60),labels=rows.map((c:any)=>new Date(c.t).toLocaleTimeString("en-US",{hour:"2-digit",minute:"2-digit",timeZone:"UTC"}));
  const close=rows.map((c:any)=>Number(c.c));
  const palette=["#facc15","#ef4444","#22c55e","#3b82f6"];
  const datasets:any[]=[{label:"Price",data:close,borderColor:"#38bdf8",borderWidth:2,pointRadius:0,fill:false}];
  levels.forEach((level:any,i:number)=>datasets.push({label:level.label+" "+Number(level.value).toPrecision(8),data:rows.map(()=>Number(level.value)),borderColor:palette[i%palette.length],borderWidth:1,borderDash:[5,4],pointRadius:0,fill:false}));
  const config={type:"line",data:{labels,datasets},options:{plugins:{title:{display:true,text:title,color:"#ffffff",font:{size:18}},legend:{labels:{color:"#ffffff",boxWidth:14}}},scales:{x:{ticks:{color:"#cbd5e1",maxTicksLimit:8},grid:{color:"#334155"}},y:{ticks:{color:"#cbd5e1"},grid:{color:"#334155"}}}}};
  return "https://quickchart.io/chart?width=1000&height=560&backgroundColor=%230b1220&format=png&chart="+encodeURIComponent(JSON.stringify(config));
}
async function tg(token:string,method:string,payload:Record<string,unknown>){const r=await fetch("https://api.telegram.org/bot"+token+"/"+method,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)});const data=await r.json();if(!r.ok||!data.ok)throw new Error(data.description||"Telegram "+method+" failed");return data.result;}
Deno.serve(async(req:Request)=>{
 if(req.method!=="POST")return json({ok:false,error:"POST required"},405);
 return json({ok:true,telegram:"DISABLED",message:"Telegram target notifications are disabled."});
 const supabaseUrl=Deno.env.get("SUPABASE_URL")||"",serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"",botToken=Deno.env.get("BOT_TOKEN")||"",channelId=Deno.env.get("PRIVATE_CHANNEL_ID")||"",monitorKey=req.headers.get("x-monitor-key")||"";
 if(!supabaseUrl||!serviceKey||!botToken||!channelId||!monitorKey)return json({ok:false,error:"Required server configuration missing"},503);
 const base=supabaseUrl.replace(/\/$/,""),commonHeaders={apikey:serviceKey,Authorization:"Bearer "+serviceKey,"Content-Type":"application/json"};
 const authResponse=await fetch(base+"/rest/v1/rpc/alpha_monitor_secret_matches",{method:"POST",headers:commonHeaders,body:JSON.stringify({candidate:monitorKey}),signal:AbortSignal.timeout(10000)});
 if(!authResponse.ok||await authResponse.json()!==true)return json({ok:false,error:"Unauthorized"},401);
 let body:any={};try{body=await req.json();}catch{body={};}
 if(body.health===true){
  const [me,chat,member,rows]=await Promise.all([
   tg(botToken,"getMe",{}),
   tg(botToken,"getChat",{chat_id:channelId}),
   tg(botToken,"getChatMember",{chat_id:channelId,user_id:(await tg(botToken,"getMe",{})).id}),
   fetch(base+"/rest/v1/alpha_telegram_signals?select=id&status=in.(posted,target_1_hit)&strategy_version=eq.alpha_current&telegram_message_id=not.is.null",{headers:commonHeaders,signal:AbortSignal.timeout(10000)})
  ]);
  if(!rows.ok)throw new Error("Database health check failed");
  const active=await rows.json(),isAdmin=member?.status==="administrator"||member?.status==="creator";
  const canPost=member?.status==="creator"||(member?.status==="administrator"&&member?.can_post_messages!==false);
  return json({ok:Boolean(me?.id&&chat?.id&&isAdmin&&canPost),health:{bot:Boolean(me?.id),botUsername:me?.username||null,channel:Boolean(chat?.id),channelTitle:chat?.title||chat?.username||null,botStatus:member?.status||"unknown",botAdmin:isAdmin,canPostMessages:canPost,database:true,activeSignals:active.length}});
 }
 const query=base+"/rest/v1/alpha_telegram_signals?select=id,symbol,direction,timeframe,signal_time,entry,stop_loss,target_1,target_2,telegram_message_id,status,target_1_hit_at,last_checked_at&status=in.(posted,target_1_hit)&strategy_version=eq.alpha_current&telegram_message_id=not.is.null&order=id.asc";
 const loaded=await fetch(query,{headers:commonHeaders,signal:AbortSignal.timeout(15000)});if(!loaded.ok)throw new Error("Could not load active signals: HTTP "+loaded.status);
 const rows=await loaded.json();let checked=0,updates=0,errors=0;const errorSamples:string[]=[];
 for(const row of rows){try{
  const symbol=String(row.symbol).replaceAll("/","").toUpperCase(),lastChecked=row.last_checked_at?Date.parse(row.last_checked_at):Number(row.signal_time),startTime=Math.max(0,(Number.isFinite(lastChecked)?lastChecked:Number(row.signal_time))+1);
  const candles:any[]=await binance("/api/v3/klines?symbol="+encodeURIComponent(symbol)+"&interval=1m&startTime="+startTime+"&limit=1000"),completed=candles.filter(c=>Number(c[6])<Date.now());
  if(!completed.length){checked++;continue;}
  const isLong=row.direction==="LONG",sl=Number(row.stop_loss),t1=Number(row.target_1),t2=row.target_2==null?null:Number(row.target_2);
  let t1Hit=Boolean(row.target_1_hit_at),terminal=false,lastProcessed=startTime-1;
  for(const candle of completed){const high=Number(candle[2]),low=Number(candle[3]),closeTime=Number(candle[6]),stopHit=isLong?low<=sl:high>=sl,firstHit=isLong?high>=t1:low<=t1,secondHit=t2==null?false:(isLong?high>=t2:low<=t2);
   if(stopHit){const message="🛑 <b>LEARN WITH ALPHA · ALPHA CURRENT STRATEGY · STOP LOSS HIT</b>\n\n<b>"+esc(row.symbol)+"</b> · "+(isLong?"🟢 LONG / BUY":"🔴 SHORT / SELL")+"\n<b>Timeframe:</b> "+esc(row.timeframe)+"\n<b>Entry:</b> "+fmt(Number(row.entry))+"\n<b>Stop Loss:</b> "+fmt(sl)+"\n<b>Target 1:</b> "+fmt(t1)+"\n<b>Target 2:</b> "+(t2==null?"Not confirmed":fmt(t2))+"\n\n<b>Status:</b> 🛑 Stop Loss reached\n<i>Checked using completed Binance 1-minute candles.</i>";
    await tg(botToken,"sendPhoto",{chat_id:channelId,photo:chartImageUrl(completed.map((c:any)=>({t:Number(c[0]),c:Number(c[4])})),[{label:"ENTRY",value:Number(row.entry)},{label:"SL",value:sl},{label:"TP1",value:t1},...(t2==null?[]:[{label:"TP2",value:t2}])],String(row.symbol)+" · ALPHA CURRENT STRATEGY"),caption:message,parse_mode:"HTML"});
    const patch=await fetch(base+"/rest/v1/alpha_telegram_signals?id=eq."+row.id,{method:"PATCH",headers:{...commonHeaders,Prefer:"return=minimal"},body:JSON.stringify({status:"stop_loss_hit",stop_loss_hit_at:new Date(closeTime).toISOString(),last_checked_at:new Date(closeTime).toISOString()})});if(!patch.ok)throw new Error("Failed saving stop-loss state");updates++;terminal=true;lastProcessed=closeTime;break;
   }
   if(!t1Hit&&firstHit){const message="🎯 <b>LEARN WITH ALPHA · ALPHA CURRENT STRATEGY · TARGET 1 HIT</b>\n\n<b>"+esc(row.symbol)+"</b> · "+(isLong?"🟢 LONG / BUY":"🔴 SHORT / SELL")+"\n<b>Timeframe:</b> "+esc(row.timeframe)+"\n<b>Entry:</b> "+fmt(Number(row.entry))+"\n<b>Target 1:</b> "+fmt(t1)+"\n<b>Stop Loss:</b> "+fmt(sl)+"\n<b>Target 2:</b> "+(t2==null?"Not confirmed":fmt(t2))+"\n\n<b>Status:</b> 🎯 Target 1 reached\n<i>Checked using completed Binance 1-minute candles. Manage risk responsibly.</i>";
    await tg(botToken,"sendPhoto",{chat_id:channelId,photo:chartImageUrl(completed.map((c:any)=>({t:Number(c[0]),c:Number(c[4])})),[{label:"ENTRY",value:Number(row.entry)},{label:"SL",value:sl},{label:"TP1",value:t1},...(t2==null?[]:[{label:"TP2",value:t2}])],String(row.symbol)+" · ALPHA CURRENT STRATEGY"),caption:message,parse_mode:"HTML"});
    const patch=await fetch(base+"/rest/v1/alpha_telegram_signals?id=eq."+row.id,{method:"PATCH",headers:{...commonHeaders,Prefer:"return=minimal"},body:JSON.stringify({status:"target_1_hit",target_1_hit_at:new Date(closeTime).toISOString(),last_checked_at:new Date(closeTime).toISOString()})});if(!patch.ok)throw new Error("Failed saving target-1 state");t1Hit=true;updates++;
   }
   if(t1Hit&&secondHit){const message="🏆 <b>LEARN WITH ALPHA · ALPHA CURRENT STRATEGY · TARGET 2 HIT</b>\n\n<b>"+esc(row.symbol)+"</b> · "+(isLong?"🟢 LONG / BUY":"🔴 SHORT / SELL")+"\n<b>Timeframe:</b> "+esc(row.timeframe)+"\n<b>Entry:</b> "+fmt(Number(row.entry))+"\n<b>Target 1:</b> "+fmt(t1)+"\n<b>Target 2:</b> "+fmt(t2 as number)+"\n<b>Stop Loss:</b> "+fmt(sl)+"\n\n<b>Status:</b> 🏆 Target 2 reached\n<i>Checked using completed Binance 1-minute candles.</i>";
    await tg(botToken,"sendPhoto",{chat_id:channelId,photo:chartImageUrl(completed.map((c:any)=>({t:Number(c[0]),c:Number(c[4])})),[{label:"ENTRY",value:Number(row.entry)},{label:"SL",value:sl},{label:"TP1",value:t1},...(t2==null?[]:[{label:"TP2",value:t2}])],String(row.symbol)+" · ALPHA CURRENT STRATEGY"),caption:message,parse_mode:"HTML"});
    const patch=await fetch(base+"/rest/v1/alpha_telegram_signals?id=eq."+row.id,{method:"PATCH",headers:{...commonHeaders,Prefer:"return=minimal"},body:JSON.stringify({status:"target_2_hit",target_2_hit_at:new Date(closeTime).toISOString(),last_checked_at:new Date(closeTime).toISOString()})});if(!patch.ok)throw new Error("Failed saving target-2 state");updates++;terminal=true;lastProcessed=closeTime;break;
   }
   lastProcessed=closeTime;
  }
  if(!terminal&&lastProcessed>=startTime){const patch=await fetch(base+"/rest/v1/alpha_telegram_signals?id=eq."+row.id,{method:"PATCH",headers:{...commonHeaders,Prefer:"return=minimal"},body:JSON.stringify({last_checked_at:new Date(lastProcessed).toISOString()})});if(!patch.ok)throw new Error("Failed updating last_checked_at");}
  checked++;
 }catch(e){errors++;if(errorSamples.length<5)errorSamples.push(String(row.symbol)+": "+String(e));console.error("alpha-target-monitor",row.symbol,String(e));}}
 return json({ok:errors===0,checked,updates,errors,errorSamples});
});