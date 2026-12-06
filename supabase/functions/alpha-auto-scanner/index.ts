const BASES=["https://data-api.binance.vision","https://api1.binance.com","https://api2.binance.com","https://api3.binance.com","https://api4.binance.com"];
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function getJson(path:string){
 let last:any;
 for(const base of BASES){try{const r=await fetch(base+path,{headers:{Accept:"application/json"},signal:AbortSignal.timeout(12000)});if(!r.ok)throw new Error("HTTP "+r.status);return await r.json();}catch(e){last=e;}}
 throw new Error("Binance endpoints failed: "+String(last));
}
type C={t:number;o:number;h:number;l:number;c:number;v:number};
async function getCandles(symbol:string,interval:string,limit:number):Promise<C[]>{
 const rows:any=await getJson("/api/v3/klines?symbol="+encodeURIComponent(symbol)+"&interval="+interval+"&limit="+limit);
 if(!Array.isArray(rows))throw new Error("Invalid klines "+symbol);
 const a=rows.map((x:any)=>({t:+x[0],closeTime:+x[6],o:+x[1],h:+x[2],l:+x[3],c:+x[4],v:+x[5]})).filter((x:any)=>x.t>0&&x.closeTime<Date.now()&&[x.o,x.h,x.l,x.c,x.v].every(Number.isFinite)).map(({closeTime,...x}:any)=>x as C);
 const min=interval==="1M"?7:interval==="1w"?30:50;
 if(a.length<min)throw new Error("Insufficient candles "+symbol+" "+interval);
 return a;
}
function piv(a:C[],t:"low"|"high"){const o:any[]=[];for(let i=2;i<a.length-2;i++){let ok=true;for(let j=i-2;j<=i+2;j++){if(i===j)continue;if(t==="low"&&a[j].l<=a[i].l)ok=false;if(t==="high"&&a[j].h>=a[i].h)ok=false;}if(ok)o.push({i,price:t==="low"?a[i].l:a[i].h});}return o;}
function dir(a:C[]){const h=piv(a,"high").slice(-2),l=piv(a,"low").slice(-2);if(h.length<2||l.length<2)return"neutral";if(h[1].price>h[0].price&&l[1].price>l[0].price)return"up";if(h[1].price<h[0].price&&l[1].price<l[0].price)return"down";return"neutral";}
function wick(a:C[],side:"low"|"high",near:number){const tail=a.slice(-36),tol=near*.003,v=tail.map((c,i)=>({i:a.length-tail.length+i,p:side==="low"?c.l:c.h}));let best:any=null;v.forEach(x=>{const g=v.filter(y=>Math.abs(y.p-x.p)<=tol);if(g.length>=2&&(!best||g.length>best.length))best=g;});return best?{price:best.reduce((s:number,x:any)=>s+x.p,0)/best.length,count:best.length}:null;}
function evaluate(m:C[],w:C[],h:C[],tf:string){
 const md=dir(m),wd=dir(w),hd=dir(h),n=h.length,last=h[n-1],recent=h.slice(-6),hi=piv(h,"high"),lo=piv(h,"low");
 const long=hd==="up"&&(wd==="up"||wd==="neutral")&&md!=="down",short=hd==="down"&&(wd==="down"||wd==="neutral")&&md!=="up";
 let side:string|null=null,stop:number|null=null;
 if(long){const p=lo.slice(-2);if(p.length===2&&p[1].price>p[0].price){const line=p[0].price+(p[1].price-p[0].price)*(n-1-p[0].i)/(p[1].i-p[0].i),z=wick(h,"low",line),gap=Math.abs(last.c-line)/Math.max(Math.abs(line),1e-12)*100,touch=recent.some(c=>c.l<=line*1.01&&c.c>=line),b=recent.slice(-3),confirm=b.filter(c=>c.c>c.o).length>=2&&last.c>b[0].o;if(z&&z.count>=2&&Math.abs(z.price-line)/line<=.012&&touch&&confirm&&last.c>line&&gap<=1.2){side="LONG";stop=Math.min(p[1].price,z.price)-line*.001;}}}
 else if(short){const p=hi.slice(-2);if(p.length===2&&p[1].price<p[0].price){const line=p[0].price+(p[1].price-p[0].price)*(n-1-p[0].i)/(p[1].i-p[0].i),z=wick(h,"high",line),gap=Math.abs(last.c-line)/Math.max(Math.abs(line),1e-12)*100,touch=recent.some(c=>c.h>=line*.99&&c.c<=line),b=recent.slice(-3),confirm=b.filter(c=>c.c<c.o).length>=2&&last.c<b[0].o;if(z&&z.count>=2&&Math.abs(z.price-line)/line<=.012&&touch&&confirm&&last.c<line&&gap<=1.2){side="SHORT";stop=Math.max(p[1].price,z.price)+line*.001;}}}
 if(!side||!stop||!Number.isFinite(stop))return null;
 const entry=last.c,risk=Math.abs(entry-stop);if(!risk||(side==="LONG"&&stop>=entry)||(side==="SHORT"&&stop<=entry))return null;
 const sign=side==="LONG"?1:-1,t1=entry+sign*2*risk,t2raw=entry+sign*5*risk,opp=side==="LONG"?hi.filter(p=>p.price>entry).map(p=>p.price):lo.filter(p=>p.price<entry).map(p=>p.price),next=side==="LONG"?(opp.length?Math.min(...opp):Infinity):(opp.length?Math.max(...opp):-Infinity),t2ok=side==="LONG"?next>=t2raw:next<=t2raw;
 return{status:side,entryTF:tf,signalTime:last.t,e:entry,stop,t1,t2:t2ok?t2raw:null};
}

async function telegramApi(token:string,method:string,payload:Record<string,unknown>){
 for(let attempt=0;attempt<4;attempt++){
  const r=await fetch("https://api.telegram.org/bot"+token+"/"+method,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)});
  const data:any=await r.json().catch(()=>({}));
  if(r.ok&&data.ok)return data.result;
  const retryAfter=Number(data.parameters?.retry_after||0);
  if(r.status===429&&retryAfter>0&&attempt<3){await sleep((retryAfter+1)*1000);continue;}
  throw new Error(data.description||("Telegram "+method+" HTTP "+r.status));
 }
 throw new Error("Telegram retry limit reached");
}


function telegramWindowOpen(){
 const parts=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Kolkata",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date());
 const hour=Number(parts.find(p=>p.type==="hour")?.value??"0");
 return hour>=7;
}
function fmtPrice(n:number){return Number(n).toLocaleString("en-US",{maximumFractionDigits:10});}
async function sendTelegramPhoto(token:string,chatId:string,caption:string,chart:any){
 const rendered=await fetch("https://quickchart.io/chart",{method:"POST",headers:{"Content-Type":"application/json",Accept:"image/png"},body:JSON.stringify({chart,width:1200,height:800,devicePixelRatio:2,version:"4",format:"png",backgroundColor:"#0b1220"}),signal:AbortSignal.timeout(25000)});
 if(!rendered.ok)throw new Error("Chart renderer HTTP "+rendered.status);
 const contentType=rendered.headers.get("content-type")||"";
 if(!contentType.includes("image/"))throw new Error("Chart renderer did not return an image: "+contentType);
 const bytes=await rendered.arrayBuffer();
 for(let attempt=0;attempt<4;attempt++){
  const form=new FormData();form.append("chat_id",chatId);form.append("caption",caption);form.append("parse_mode","HTML");form.append("photo",new Blob([bytes],{type:"image/png"}),"alpha-position.png");
  const r=await fetch("https://api.telegram.org/bot"+token+"/sendPhoto",{method:"POST",body:form,signal:AbortSignal.timeout(20000)});
  const data:any=await r.json().catch(()=>({}));
  if(r.ok&&data.ok)return data.result;
  const retryAfter=Number(data.parameters?.retry_after||0);
  if(r.status===429&&retryAfter>0&&attempt<3){await sleep((retryAfter+1)*1000);continue;}
  throw new Error(data.description||("Telegram sendPhoto HTTP "+r.status));
 }
 throw new Error("Telegram sendPhoto retry limit reached");
}
function buildPositionChart(x:any){
 const long=x.status==="LONG",entry=x.entry,stop=x.stop,t1=x.t1,t2=x.t2;
 const levels=[entry,stop,t1,...(t2!==null&&t2!==undefined?[t2]:[])];
 const low=Math.min(...x.chartCandles.map((c:any)=>c.l),...levels),high=Math.max(...x.chartCandles.map((c:any)=>c.h),...levels),pad=Math.max((high-low)*0.06,Math.abs(entry)*0.001);
 const maxVolume=Math.max(1,...x.chartCandles.map((c:any)=>c.v));
 const rr1=(Math.abs(t1-entry)/Math.abs(entry-stop)).toFixed(1);
 const rr2=t2!==null&&t2!==undefined?(Math.abs(t2-entry)/Math.abs(entry-stop)).toFixed(1):null;
 const annotations:any={
  reward:{type:"box",yMin:long?entry:(t2??t1),yMax:long?(t2??t1):entry,backgroundColor:"rgba(34,197,94,0.20)",borderWidth:0},
  risk:{type:"box",yMin:Math.min(entry,stop),yMax:Math.max(entry,stop),backgroundColor:"rgba(239,68,68,0.22)",borderWidth:0},
  entry:{type:"line",yMin:entry,yMax:entry,borderColor:"#facc15",borderWidth:2,borderDash:[7,4],label:{display:true,content:"ENTRY  "+fmtPrice(entry),position:"end",color:"#111827",backgroundColor:"#facc15",font:{weight:"bold"}}},
  stop:{type:"line",yMin:stop,yMax:stop,borderColor:"#ef4444",borderWidth:2,label:{display:true,content:"STOP LOSS  "+fmtPrice(stop),position:"end",color:"#ffffff",backgroundColor:"#dc2626",font:{weight:"bold"}}},
  target1:{type:"line",yMin:t1,yMax:t1,borderColor:"#22c55e",borderWidth:2,borderDash:[6,3],label:{display:true,content:"TARGET 1  "+fmtPrice(t1),position:"end",color:"#ffffff",backgroundColor:"#15803d",font:{weight:"bold"}}}
 };
 if(t2!==null&&t2!==undefined)annotations.target2={type:"line",yMin:t2,yMax:t2,borderColor:"#10b981",borderWidth:2,borderDash:[6,3],label:{display:true,content:"TARGET 2  "+fmtPrice(t2),position:"end",color:"#ffffff",backgroundColor:"#047857",font:{weight:"bold"}}};
 return {type:"candlestick",data:{datasets:[
  {label:x.symbol+" · "+x.entryTF,data:x.chartCandles.map((c:any)=>({x:c.t,o:c.o,h:c.h,l:c.l,c:c.c})),color:{up:"#16a34a",down:"#ef4444",unchanged:"#94a3b8"},borderColor:{up:"#16a34a",down:"#ef4444",unchanged:"#94a3b8"}},
  {type:"bar",label:"Volume",yAxisID:"volume",data:x.chartCandles.map((c:any)=>({x:c.t,y:c.v})),backgroundColor:x.chartCandles.map((c:any)=>c.c>=c.o?"rgba(34,197,94,0.42)":"rgba(239,68,68,0.42)"),borderWidth:0,barPercentage:0.85,categoryPercentage:0.9}
 ]},options:{responsive:false,plugins:{legend:{display:false},title:{display:true,text:[x.symbol+"  |  "+(long?"LONG POSITION · BUY":"SHORT POSITION · SELL")+"  |  "+x.entryTF,"R:R  "+rr1+"  "+(rr2?"·  T2 R:R  "+rr2:"")],color:"#f8fafc",font:{size:21,weight:"bold"},padding:{top:18,bottom:18}},annotation:{annotations}},scales:{x:{type:"timeseries",time:{displayFormats:{minute:"HH:mm",hour:"dd HH:mm",day:"dd MMM"}},ticks:{color:"#94a3b8",maxTicksLimit:8},grid:{color:"rgba(148,163,184,0.10)"}},y:{position:"right",min:low-pad,max:high+pad,ticks:{color:"#f1f5f9"},grid:{color:"rgba(148,163,184,0.12)"}},volume:{position:"left",display:false,min:0,max:maxVolume*5,grid:{display:false}}}}};
}
Deno.serve(async(req:Request)=>{
 if(req.method!=="POST")return Response.json({ok:false,error:"POST required"},{status:405});
 const started=Date.now();
 const rawUrl=Deno.env.get("SUPABASE_URL")||"";const supabaseUrl=rawUrl.endsWith("/")?rawUrl.slice(0,-1):rawUrl;const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"",botToken=Deno.env.get("BOT_TOKEN")||"",channelId=Deno.env.get("PRIVATE_CHANNEL_ID")||"";
 if(!supabaseUrl||!serviceKey||!botToken||!channelId)return Response.json({ok:false,error:"Telegram/database configuration missing"},{status:503});
 const dbHeaders={apikey:serviceKey,Authorization:"Bearer "+serviceKey,"Content-Type":"application/json"};
 try{
  const bot=await telegramApi(botToken,"getMe",{}),chat=await telegramApi(botToken,"getChat",{chat_id:channelId}),member=await telegramApi(botToken,"getChatMember",{chat_id:channelId,user_id:bot.id});
  if(String(bot.username||"").toLowerCase()!=="learnwithalphastrategybot")throw new Error("Unexpected Telegram bot identity");
  if(member?.status!=="administrator"&&member?.status!=="creator")throw new Error("Telegram bot is not an administrator in the configured channel");
  if(member?.status==="administrator"&&member?.can_post_messages===false)throw new Error("Telegram bot cannot post messages in the configured channel");
  let info:any=null,last:any;
  for(const base of BASES){try{const r=await fetch(base+"/api/v3/exchangeInfo",{signal:AbortSignal.timeout(15000)});if(!r.ok)throw new Error("exchangeInfo "+r.status);info=await r.json();if(!Array.isArray(info.symbols))throw new Error("Bad exchangeInfo");break;}catch(e){last=e;}}
  if(!info)throw new Error("Binance exchangeInfo unavailable: "+String(last));
  const pairs=info.symbols.filter((p:any)=>p.status==="TRADING"&&p.quoteAsset==="USDT"&&p.isSpotTradingAllowed===true&&/^[A-Z0-9]+USDT$/.test(p.symbol)&&!/(UP|DOWN|BULL|BEAR)USDT$/.test(p.symbol));
  const payload:any=await req.json().catch(()=>({}));
  const shardCount=Math.max(1,Math.min(4,Number(payload.shards)||4));
  const shard=Math.max(0,Math.min(shardCount-1,Number(payload.shard)||0));
  const workPairs=pairs.filter((_:any,i:number)=>i%shardCount===shard);
  const found:any[]=[],samples:string[]=[];let cursor=0,scanned=0;
  async function worker(){while(true){const i=cursor++;if(i>=workPairs.length)return;const p=workPairs[i];try{
    const [m,w,h4,h1,m15,m5]=await Promise.all([getCandles(p.symbol,"1M",60),getCandles(p.symbol,"1w",80),getCandles(p.symbol,"4h",80),getCandles(p.symbol,"1h",80),getCandles(p.symbol,"15m",80),getCandles(p.symbol,"5m",80)]);
    for(const [tf,h] of [["4H",h4],["1H",h1],["15M",m15],["5M",m5]] as [string,C[]][]){const x=evaluate(m,w,h,tf);if(x)found.push({...x,symbol:p.baseAsset,binanceSymbol:p.symbol,chartCandles:h.slice(-64)});}
   }catch(e){if(samples.length<8)samples.push(p.symbol+": "+String(e));}scanned++;await sleep(90);}}
  await Promise.all(Array.from({length:2},()=>worker()));
  const unique=new Map<string,any>();for(const x of found){const k=x.symbol+"|"+x.status+"|"+Math.round(x.e*100)/100,old=unique.get(k);if(!old||(["4H","1H","15M","5M"].indexOf(x.entryTF)<["4H","1H","15M","5M"].indexOf(old.entryTF)))unique.set(k,x);}
  const selected=[...unique.values()].sort((a,b)=>b.signalTime-a.signalTime).map(x=>({symbol:x.binanceSymbol,status:x.status,entryTF:x.entryTF,signalTime:x.signalTime,entry:x.e,stop:x.stop,t1:x.t1,t2:x.t2,chartCandles:x.chartCandles}));
  const telegramOpen=telegramWindowOpen();
  let quietHoursSkipped=0;
  const timeframeCounts={ "4H":selected.filter(x=>x.entryTF==="4H").length,"1H":selected.filter(x=>x.entryTF==="1H").length,"15M":selected.filter(x=>x.entryTF==="15M").length,"5M":selected.filter(x=>x.entryTF==="5M").length };
  let posted=0,duplicates=0,invalid=0,failed=0;const publishErrors:string[]=[];
  for(const x of selected){
   const key=[x.symbol,x.entryTF,x.status,x.signalTime].join("|");
   try{
    if(!Number.isFinite(x.entry)||!Number.isFinite(x.stop)||!Number.isFinite(x.t1)||!Number.isFinite(x.signalTime)){invalid++;continue;}
    const insertedResponse=await fetch(supabaseUrl+"/rest/v1/alpha_telegram_signals?on_conflict=signal_key",{method:"POST",headers:{...dbHeaders,Prefer:"resolution=ignore-duplicates,return=representation"},body:JSON.stringify({signal_key:key,symbol:x.symbol.replace(/USDT$/,"")+"/USDT",direction:x.status,timeframe:x.entryTF,signal_time:x.signalTime,entry:x.entry,stop_loss:x.stop,target_1:x.t1,target_2:x.t2,status:"posted",telegram_message_type:telegramOpen?"pending":"quiet_hours",last_checked_at:new Date(x.signalTime).toISOString()})});
    if(!insertedResponse.ok)throw new Error("Signal database insert failed: HTTP "+insertedResponse.status);
    const inserted=await insertedResponse.json();if(!inserted.length){duplicates++;continue;}
    if(!telegramOpen){quietHoursSkipped++;continue;}
    const side=x.status==="LONG"?"🟢 LONG / BUY":"🔴 SHORT / SELL";
    const message="⚡ <b>LEARN WITH ALPHA · TRADE SETUP</b>\n\n<b>"+x.symbol.replace(/USDT$/,"")+"/USDT</b> · "+side+"\n<b>Market:</b> Binance Spot\n<b>Timeframe:</b> "+x.entryTF+"\n\n<b>ENTRY</b>  "+fmtPrice(x.entry)+"\n<b>STOP LOSS</b>  "+fmtPrice(x.stop)+"\n<b>TARGET 1 (1:2)</b>  "+fmtPrice(x.t1)+"\n<b>TARGET 2 (1:5)</b>  "+(x.t2==null?"Not confirmed":fmtPrice(x.t2))+"\n\n<b>Setup:</b> Trendline retest + liquidity wick + candle confirmation\n<i>Chart uses completed Binance candles. Risk is not guaranteed.</i>";
    let telegramAccepted=false;
    try{
     let sent:any,messageType="photo";
     try{sent=await sendTelegramPhoto(botToken,channelId,message,buildPositionChart(x));}
     catch(photoError){console.error("Alpha chart image failed:",String(photoError));sent=await telegramApi(botToken,"sendMessage",{chat_id:channelId,text:message,parse_mode:"HTML",disable_web_page_preview:true});messageType="text";}
     telegramAccepted=true;
     const saved=await fetch(supabaseUrl+"/rest/v1/alpha_telegram_signals?id=eq."+inserted[0].id,{method:"PATCH",headers:{...dbHeaders,Prefer:"return=minimal"},body:JSON.stringify({telegram_message_id:sent.message_id,telegram_message_type:messageType})});
     if(!saved.ok)throw new Error("Telegram accepted message but saving message ID failed");
     posted++;
     await sleep(1100);
    }catch(sendError){
     if(!telegramAccepted)await fetch(supabaseUrl+"/rest/v1/alpha_telegram_signals?id=eq."+inserted[0].id,{method:"DELETE",headers:dbHeaders});
     throw sendError;
    }
   }catch(e){failed++;const msg=String(e);if(publishErrors.length<5)publishErrors.push(x.symbol+" "+x.entryTF+": "+msg);console.error("alpha direct Telegram publish failed",x.symbol,x.entryTF,msg);}
  }
  const result={ok:failed===0,scanned,total:pairs.length,shard,shards:shardCount,setups:selected.length,timeframeCounts,posted,quietHoursSkipped,telegramWindowOpen:telegramOpen,duplicates,invalid,failed,scanErrors:samples.length,scanErrorSamples:samples,publishErrors,durationMs:Date.now()-started,telegramChannel:chat.title||chat.username||"configured channel"};
  console.log("alpha-auto-scanner",JSON.stringify(result));return Response.json(result,{status:publishErrors.length?207:200});
 }catch(e){console.error("alpha-auto-scanner failed",String(e));return Response.json({ok:false,error:String(e),durationMs:Date.now()-started},{status:500});}
});