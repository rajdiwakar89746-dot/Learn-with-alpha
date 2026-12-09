import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { formatAlphaTelegramSignal } from "./telegram-format.ts";
const VERSION="alpha_current";
const BINANCE=["https://data-api.binance.vision","https://api1.binance.com","https://api2.binance.com"];
const sleep=(n:number)=>new Promise(r=>setTimeout(r,n));
const json=(x:unknown,s=200)=>new Response(JSON.stringify(x),{status:s,headers:{"Content-Type":"application/json"}});
type Bar={t:number,o:number,h:number,l:number,c:number,v?:number};
type Sym={symbol:string,market:"CRYPTO"|"FOREX"|"GOLD",rank:number,activity:number,activityBasis:string,pointSize:number,yahoo?:string};
const num=(v:any)=>{const n=Number(v);return Number.isFinite(n)?n:NaN};
async function getJson(url:string):Promise<any>{let err:any;for(let i=0;i<3;i++){try{const r=await fetch(url,{headers:{Accept:"application/json","User-Agent":"Mozilla/5.0 AlphaScanner"},signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error("HTTP "+r.status);return await r.json()}catch(e){err=e;await sleep(400*(i+1))}}throw err}
async function bn(path:string){let err:any;for(const base of BINANCE){try{return await getJson(base+path)}catch(e){err=e}}throw err}
async function cryptoUniverse():Promise<Sym[]>{const [info,tickers]=await Promise.all([bn("/api/v3/exchangeInfo"),bn("/api/v3/ticker/24hr")]);const tm=new Map((Array.isArray(tickers)?tickers:[]).map((x:any)=>[x.symbol,x]));const stableBases=new Set(["USDT","USDC","FDUSD","TUSD","USDP","DAI","BUSD","USDE","PYUSD","EUR","EURI","USDS","USD1","RLUSD","USTC","UST","AEUR","USDD","FRAX","LUSD","GUSD","XAUT","PAXG"]);const nonCryptoBases=new Set(["NVDAB","TSLA","AAPL","GOOGL","AMZN","MSFT","META","COIN","MSTR","SPY","QQQ"]);return (info.symbols||[]).filter((s:any)=>s.status==="TRADING"&&s.quoteAsset==="USDT"&&s.isSpotTradingAllowed===true&&/^[A-Z0-9]+USDT$/.test(s.symbol)&&!stableBases.has(s.baseAsset)&&!nonCryptoBases.has(s.baseAsset)&&!/(UP|DOWN|BULL|BEAR)USDT$/.test(s.symbol)).map((s:any)=>{const t:any=tm.get(s.symbol),f=s.filters?.find((x:any)=>x.filterType==="PRICE_FILTER"),p=num(f?.tickSize);return {symbol:s.symbol,market:"CRYPTO" as const,activity:num(t?.quoteVolume)||0,activityBasis:"Binance 24h quoteVolume USDT; stablecoins excluded",pointSize:Number.isFinite(p)&&p>0?p:0.01}}).filter((x:any)=>x.activity>0).sort((a:any,b:any)=>b.activity-a.activity).slice(0,50).map((x:any,i:number)=>({...x,rank:i+1}))}
async function forexUniverse():Promise<Sym[]>{
 const required=["EURUSD","USDJPY","GBPUSD","USDCAD","AUDUSD","USDCHF","USDCNH","NZDUSD","EURJPY","GBPJPY"];
 const d=await getJson("https://biquote.io/api/active");
 const items=Array.isArray(d)?d:(Array.isArray(d?.data)?d.data:(Array.isArray(d?.symbols)?d.symbols:[]));
 const active=new Set(items.map((x:any)=>String(x.name||"").toUpperCase()));
 const missing=required.filter(x=>!active.has(x));
 if(missing.length)throw Error("Major Forex feed missing symbols: "+missing.join(", "));
 return required.map((symbol,i)=>({symbol,market:"FOREX" as const,rank:i+1,activity:0,activityBasis:"Selected major FX pair; BiQuote tick-volume proxy only, not centralized traded volume",pointSize:symbol.endsWith("JPY")?0.001:0.00001}));
}
async function goldUniverse():Promise<Sym[]>{
 const d=await getJson("https://biquote.io/api/symbols?type=Commodity&quotedWithinDays=7");
 const items=Array.isArray(d)?d:(Array.isArray(d?.items)?d.items:(Array.isArray(d?.data)?d.data:(Array.isArray(d?.symbols)?d.symbols:[])));
 const gold=items.map((x:any)=>({symbol:String(x.name||x.symbol||"").toUpperCase(),description:String(x.description||x.displayName||"").toLowerCase()}))
  .filter((x:any)=>x.symbol&&(/^(XAU[A-Z0-9]*)$/.test(x.symbol)||x.description.includes("gold")))
  .map((x:any)=>x.symbol).filter((x:string,i:number,a:string[])=>a.indexOf(x)===i).sort();
 if(!gold.length)throw Error("No gold instruments have quoted within the last 7 days");
 return gold.map((symbol:string,i:number)=>({symbol,market:"GOLD" as const,rank:i+1,activity:0,activityBasis:"BiQuote gold instrument; broker quote/tick data, not centralized futures volume",pointSize:0.01}));
}
function aggregateDaily(a:Bar[],kind:"week"|"month"):Bar[]{const groups=new Map<string,Bar>();for(const b of a){const d=new Date(b.t);let key:string;if(kind==="month")key=d.getUTCFullYear()+"-"+d.getUTCMonth();else{const monday=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()-((d.getUTCDay()+6)%7)));key=monday.toISOString().slice(0,10)}const g=groups.get(key);if(!g)groups.set(key,{...b});else{g.h=Math.max(g.h,b.h);g.l=Math.min(g.l,b.l);g.c=b.c;g.v=(g.v||0)+(b.v||0)}}return [...groups.values()].sort((x,y)=>x.t-y.t)}
async function biquoteBars(symbol:string,interval:string,limit:number):Promise<Bar[]>{const d=await getJson("https://biquote.io/api/"+encodeURIComponent(symbol)+"/ohlc?interval="+interval+"&limit="+limit);return (Array.isArray(d?.bars)?d.bars:[]).filter((b:any)=>b.isOpen!==true).map((b:any)=>({t:Date.parse(b.openTime),o:num(b.open),h:num(b.high),l:num(b.low),c:num(b.close),v:num(b.tickVolume)||0})).filter((b:Bar)=>Number.isFinite(b.t)&&[b.o,b.h,b.l,b.c].every(Number.isFinite)).sort((x:Bar,y:Bar)=>x.t-y.t)}
async function binanceBars(symbol:string,interval:string,limit:number):Promise<Bar[]>{const a=await bn("/api/v3/klines?symbol="+symbol+"&interval="+interval+"&limit="+limit);return a.map((x:any)=>({t:+x[0],closeTime:+x[6],o:num(x[1]),h:num(x[2]),l:num(x[3]),c:num(x[4])})).filter((x:any)=>x.closeTime<Date.now()&&[x.o,x.h,x.l,x.c].every(Number.isFinite)).map(({closeTime,...x}:any)=>x)}
async function loadBars(s:Sym){if(s.market==="CRYPTO"){const [m,w,d,h1,h4,m15,m5]=await Promise.all([binanceBars(s.symbol,"1M",120),binanceBars(s.symbol,"1w",160),binanceBars(s.symbol,"1d",180),binanceBars(s.symbol,"1h",220),binanceBars(s.symbol,"4h",220),binanceBars(s.symbol,"15m",220),binanceBars(s.symbol,"5m",220)]);return {m,w,d,h1,h4,m15,m5}}const [d,h1,h4,m15,m5]=await Promise.all([biquoteBars(s.symbol,"1d",1000),biquoteBars(s.symbol,"1h",1000),biquoteBars(s.symbol,"4h",1000),biquoteBars(s.symbol,"15m",1000),biquoteBars(s.symbol,"5m",1000)]);return {m:aggregateDaily(d,"month"),w:aggregateDaily(d,"week"),d,h1,h4,m15,m5}}
function piv(a:Bar[],k:"low"|"high"){const z:any[]=[];for(let i=2;i<a.length-2;i++){let ok=true;for(let j=i-2;j<=i+2;j++){if(i===j)continue;if(k==="low"&&a[j].l<=a[i].l)ok=false;if(k==="high"&&a[j].h>=a[i].h)ok=false}if(ok)z.push({i,price:k==="low"?a[i].l:a[i].h})}return z}
function dir(a:Bar[]){const h=piv(a,"high").slice(-2),l=piv(a,"low").slice(-2);if(h.length<2||l.length<2)return "neutral";if(h[1].price>h[0].price&&l[1].price>l[0].price)return "up";if(h[1].price<h[0].price&&l[1].price<l[0].price)return "down";return "neutral"}
function rayAt(r:any,t:number){return r&&r.dt?r.p1+(r.p2-r.p1)*(t-r.t1)/r.dt:NaN}
function rayRet(a:Bar[],rays:any[],s:"long"|"short",n:number,tol:number){if(!Array.isArray(rays)||!rays.length)return false;return rays.some(r=>a.slice(-n).some(c=>{if(c.t<=r.t2)return false;const p=rayAt(r,c.t);return s==="long"?c.l<=p+tol&&c.c>=p-tol:c.h>=p-tol&&c.c<=p+tol}))}
function rayChain(m:Bar[],w:Bar[],d:Bar[],s:"long"|"short"){
 const k=s==="long"?"low":"high",pt=(a:Bar[],p:any)=>({t:a[p.i].t,price:p.price});
 const connect=(a:Bar[])=>{const ps=piv(a,k),lines:any[]=[];for(let i=1;i<ps.length;i++){const x=pt(a,ps[i-1]),y=pt(a,ps[i]);if(y.t>x.t)lines.push({t1:x.t,t2:y.t,p1:x.price,p2:y.price,dt:y.t-x.t})}return lines};
 const monthly=connect(m),weekly=connect(w),daily=connect(d);return monthly.length&&weekly.length&&daily.length?{monthly,weekly,daily}:null
}
function wick(a:Bar[],k:"low"|"high",near:number,point:number){const tail=a.slice(-36),tol=Math.max(point,near*.003),v=tail.map(c=>({p:k==="low"?c.l:c.h}));let best:any=null;v.forEach(x=>{const g=v.filter(y=>Math.abs(y.p-x.p)<=tol);if(g.length>=2&&(!best||g.length>best.length))best=g});return best?{price:best.reduce((n:number,x:any)=>n+x.p,0)/best.length,count:best.length}:null}
function ema(a:Bar[]){if(a.length<200)return {value:null,price:a.at(-1)?.c??null,position:"INSUFFICIENT_DATA",bias:"UNKNOWN"};const c=a.slice(-200).map(x=>x.c);let v=c[0];for(let i=1;i<c.length;i++)v=c[i]*(2/201)+v*(1-2/201);const p=a.at(-1)!.c,pos=p>v?"ABOVE":p<v?"BELOW":"AT";return {value:v,price:p,position:pos,bias:pos==="ABOVE"?"BULLISH":pos==="BELOW"?"BEARISH":"NEUTRAL"}}
function structure(a:Bar[]){const hs=piv(a,"high"),ls=piv(a,"low");if(!hs.length||!ls.length)return {side:null,label:"No BOS/CHoCH"};const ev:any[]=[];for(let i=Math.max(1,a.length-24);i<a.length;i++){const h=hs.filter(p=>p.i<i).at(-1),l=ls.filter(p=>p.i<i).at(-1);if(h&&a[i-1].c<=h.price&&a[i].c>h.price)ev.push({side:"LONG",label:dir(a.slice(0,i))==="down"?"Bullish CHoCH":"Bullish BOS",i});if(l&&a[i-1].c>=l.price&&a[i].c<l.price)ev.push({side:"SHORT",label:dir(a.slice(0,i))==="up"?"Bearish CHoCH":"Bearish BOS",i})}ev.sort((x,y)=>y.i-x.i);return ev[0]||{side:null,label:"No recent BOS/CHoCH"}}
function pattern(a:Bar[]){const c=a.at(-1)!,p=a.slice(-3),r=Math.max(c.h-c.l,1e-12),b=Math.abs(c.c-c.o),u=c.h-Math.max(c.o,c.c),l=Math.min(c.o,c.c)-c.l;if(b/r<=.1)return "Doji";if(l>=Math.max(b*2,r*.35)&&u<=Math.max(b*.8,r*.12))return c.c>=c.o?"Hammer":"Hanging Man";if(p.length===3&&p.every((x,i)=>x.c>x.o&&(i===0||x.c>p[i-1].c)))return "Three Soldiers";return "No named pattern"}
function evaluate(s:Sym,b:{m:Bar[];w:Bar[];d:Bar[];h1:Bar[];h4:Bar[];m15:Bar[];m5:Bar[]}){const {m,w,d,h1,h4,m15,m5}=b,p=s.pointSize,rayTol=300*p,gapLimit=500*p,md=dir(m),wd=dir(w),dd=dir(d),h1d=dir(h1),side=h1d==="up"?"long":h1d==="down"?"short":null,block:string[]=[];const chains={bull:rayChain(m,w,d,"long"),bear:rayChain(m,w,d,"short")},chain=side?chains[side==="long"?"bull":"bear"]:null,r=chain||{monthly:[],weekly:[],daily:[]};if(!side)block.push("1H direction neutral");if(!chain)block.push("Monthly-Weekly-Daily Ray chain missing");const mt=rayRet(m,r.monthly,side||"long",3,rayTol),wt=rayRet(w,r.weekly,side||"long",4,rayTol),dt=rayRet(d,r.daily,side||"long",6,rayTol);if(!dt)block.push("Daily Ray retest missing");if(!mt&&!wt)block.push("Monthly/Weekly Ray confluence missing");const last=m15.at(-1)!,activeDailyRay=r.daily.filter((x:any)=>x.t2<=last.t).sort((a:any,b:any)=>b.t2-a.t2)[0]||null,line=activeDailyRay?rayAt(activeDailyRay,last.t):NaN,gap=Math.abs(last.c-line);if(!Number.isFinite(line)||gap>gapLimit)block.push("Daily Ray gap above 500 points");const zone=side?wick(m15,side==="long"?"low":"high",line,p):null;if(!zone||zone.count<2)block.push("15M liquidity wick cluster missing");if(zone&&Math.abs(zone.price-line)>rayTol)block.push("Liquidity cluster beyond 300 points");if(zone&&line>0&&Math.abs(zone.price-line)/line>0.012)block.push("Liquidity cluster beyond 1.2% from Daily Ray");const q=m15.slice(-3),conf=side==="long"?q.filter(c=>c.c>c.o).length>=2&&q[2].c>q[0].o:side==="short"?q.filter(c=>c.c<c.o).length>=2&&q[2].c<q[0].o:false;if(!conf)block.push("15M 2-of-3 candle confirmation missing");const c5=m5.at(-1)!,c15=m15.at(-1)!,ok=(c:Bar)=>side==="long"?c.c>c.o:side==="short"?c.c<c.o:false,tf=ok(c5)?"5M":ok(c15)?"15M":null,ec=tf==="5M"?c5:tf==="15M"?c15:null;if(!ec)block.push("5M/15M entry confirmation missing");const eb=tf==="5M"?m5:m15,hi=piv(eb,"high"),lo=piv(eb,"low"),em={"5M":ema(m5),"15M":ema(m15),"1H":ema(h1),"4H":ema(h4)};if(Object.values(em).some(x=>x.value===null))block.push("EMA200 unavailable on 5M/15M/1H/4H");else if(Object.values(em).some(x=>side==="long"?x.bias!=="BULLISH":x.bias!=="BEARISH"))block.push("EMA200 directional filter failed on 5M/15M/1H/4H");const st=structure(m15);if(st.side!==String(side||"").toUpperCase())block.push("15M BOS/CHoCH missing");const candlePattern=pattern(m15);const patternOk=side==="long"?(candlePattern==="Hammer"||candlePattern==="Three Soldiers"):side==="short"?candlePattern==="Hanging Man":false;if(!patternOk)block.push("15M candlestick confirmation missing: LONG requires Hammer or Three Soldiers; SHORT requires Hanging Man");if(block.length)return {status:"WAIT",reason:block,md,wd,dd,h1d,ema:em,pattern:pattern(m15)};const stop=side==="long"?Math.min(zone!.price,...lo.slice(-2).map(x=>x.price))-line*.001:Math.max(zone!.price,...hi.slice(-2).map(x=>x.price))+line*.001,entry=ec!.c,risk=Math.abs(entry-stop);if(!risk||(side==="long"&&stop>=entry)||(side==="short"&&stop<=entry))return {status:"WAIT",reason:["Invalid SL"],md,wd,dd,h1d,ema:em};const sign=side==="long"?1:-1,t1=entry+sign*2*risk,t2raw=entry+sign*5*risk,opp=side==="long"?hi.filter(x=>x.price>entry).map(x=>x.price):lo.filter(x=>x.price<entry).map(x=>x.price),next=side==="long"?(opp.length?Math.min(...opp):Infinity):(opp.length?Math.max(...opp):-Infinity),t2ok=side==="long"?next>=t2raw:next<=t2raw;return {status:side==="long"?"LONG":"SHORT",entry,stop,t1,t2:t2ok?t2raw:null,md,wd,dd,h1d,ema:em,entryTF:tf,setupTF:"15M",structure:st.label,pattern:pattern(m15),rayCount:[mt,wt,dt].filter(Boolean).length,gapPoints:gap,signalTime:ec!.t+(tf==="15M"?15:5)*60000-1}}
function constantTimeEqual(a:string,b:string):boolean{if(a.length!==b.length)return false;let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0}
async function sendTelegram(bot:string,chat:string,message:string):Promise<number>{
 const response=await fetch("https://api.telegram.org/bot"+bot+"/sendMessage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:chat,text:message,parse_mode:"HTML",disable_web_page_preview:true}),signal:AbortSignal.timeout(15000)});
 const result:any=await response.json().catch(()=>({}));
 if(!response.ok||!result.ok)throw new Error(result.description||"Telegram send failed");
 return Number(result.result?.message_id||0);
}
Deno.serve(async(req:Request)=>{
 if(req.method!=="POST")return json({ok:false,error:"POST required"},405);
 const url=(Deno.env.get("SUPABASE_URL")||"").replace(/\/$/,""),key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
 if(!url||!key)return json({ok:false,error:"Supabase configuration missing"},503);
 const h={apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json"},scanKey=req.headers.get("x-scan-key")||"";
 if(!scanKey)return json({ok:false,error:"Unauthorized"},401);
 const testKey=Deno.env.get("ALPHA_SCANNER_TEST_KEY")||"";
 if(testKey){if(!constantTimeEqual(scanKey,testKey))return json({ok:false,error:"Unauthorized"},401);}
 else{
  const auth=await fetch(url+"/rest/v1/rpc/alpha_monitor_secret_matches",{method:"POST",headers:h,body:JSON.stringify({candidate:scanKey}),signal:AbortSignal.timeout(10000)});
  if(!auth.ok||await auth.json()!==true)return json({ok:false,error:"Unauthorized"},401);
 }
 const bot=Deno.env.get("BOT_TOKEN")||"",channel=Deno.env.get("PRIVATE_CHANNEL_ID")||"";
 let personalChat="";
 if(bot&&channel){
  const chat=await fetch(url+"/rest/v1/rpc/alpha_get_report_chat_id",{method:"POST",headers:h,body:"{}",signal:AbortSignal.timeout(10000)});
  if(chat.ok)personalChat=String(await chat.json()||"");
 }
 const started=Date.now();
 try{
  const p:any=await req.json().catch(()=>({})),market=String(p.market||"all").toLowerCase();
  if(!["all","crypto","forex","gold"].includes(market))return json({ok:false,error:"market must be all, crypto, forex or gold"},400);
  const universe:Sym[]=[];
  if(market==="all"||market==="crypto")universe.push(...await cryptoUniverse());
  if(market==="all"||market==="forex")universe.push(...await forexUniverse());
  if(market==="all"||market==="gold")universe.push(...await goldUniverse());
  const summaries:any[]=[];
  for(const mk of (market==="all"?["CRYPTO","FOREX","GOLD"]:[market.toUpperCase()])){
   const list=universe.filter(x=>x.market===mk);
   if(mk==="GOLD"?list.length<1:mk==="CRYPTO"?list.length!==50:list.length!==10)throw Error(mk+" universe size invalid; received "+list.length);
   let cursor=0,scanned=0,errors=0,skipped=0,sentChannel=0,sentPersonal=0;
   const setups:any[]=[],samples:string[]=[];
   async function worker(){
    while(cursor<list.length){
     const symbol=list[cursor++];
     try{
      const b=await loadBars(symbol),min={m:12,w:30,d:50,h1:50,h4:50,m15:50,m5:200};
      if(Object.entries(min).some(([k,v])=>(b as any)[k].length<v)){skipped++;scanned++;continue}
      const result=evaluate(symbol,b);
      if(result.status==="LONG"||result.status==="SHORT")setups.push({...result,symbol:symbol.symbol,market:symbol.market,rank:symbol.rank,activity:symbol.activity,activityBasis:symbol.activityBasis,pointSize:symbol.pointSize});
     }catch(e){errors++;if(samples.length<8)samples.push(symbol.symbol+": "+String(e))}
     scanned++;await sleep(100);
    }
   }
   await Promise.all(Array.from({length:mk==="FOREX"?2:3},worker));
   const selected=list.map(x=>({symbol:x.symbol,rank:x.rank,activity:x.activity,activityBasis:x.activityBasis,pointSize:x.pointSize}));
   const provider=mk==="CRYPTO"?"Binance Spot 24h quoteVolume":mk==="FOREX"?"BiQuote major FX symbols with 15M tickVolume proxy":"BiQuote gold instruments with quotes in the last 7 days";
   const ins=await fetch(url+"/rest/v1/alpha_market_scan_runs",{method:"POST",headers:{...h,Prefer:"return=representation"},body:JSON.stringify({market:mk.toLowerCase(),provider,universe_size:list.length,selected_symbols:selected,scanned,setups:setups.length,errors,skipped,strategy_version:VERSION,notes:{ranking:mk==="CRYPTO"?"Top 10 tradable Binance Spot USDT pairs by 24h quoteVolume; stablecoins excluded":mk==="FOREX"?"Fixed list of 10 major FX pairs; broker tick-volume is not centralized FX traded volume":"XAUUSD gold CFD feed",error_samples:samples}})});
   if(!ins.ok)throw Error("Scan run save failed "+ins.status+" "+(await ins.text()).slice(0,300));
   const run=(await ins.json())?.[0]?.id;if(!run)throw Error("Missing scan run id");
   for(const x of setups){
    const message=formatAlphaTelegramSignal({market:x.market,symbol:x.symbol,direction:x.status as "LONG"|"SHORT",entry:x.entry,stop:x.stop,target1:x.t1,target2:x.t2,entryTf:x.entryTF as "5M"|"15M",setupTf:"15M",structure:x.structure,pattern:x.pattern,rayCount:x.rayCount,ema15:x.ema["15M"].bias,ema1h:x.ema["1H"].bias,ema4h:x.ema["4H"].bias,signalTime:x.signalTime,rank:x.rank},x.pointSize);
    const saved=await fetch(url+"/rest/v1/alpha_market_scan_candidates?on_conflict=market,symbol,direction,entry_timeframe,signal_time",{method:"POST",headers:{...h,Prefer:"resolution=ignore-duplicates,return=minimal"},body:JSON.stringify({market:x.market.toLowerCase(),symbol:x.symbol,direction:x.status,entry_timeframe:x.entryTF,signal_time:x.signalTime,entry:x.entry,stop_loss:x.stop,target_1:x.t1,target_2:x.t2,status:"ready_for_telegram",strategy_version:VERSION,scan_run_id:run,details:{...x,telegramMessage:message}})});
    if(!saved.ok)throw Error("Candidate save failed "+x.symbol+" HTTP "+saved.status);
    const q=url+"/rest/v1/alpha_market_scan_candidates?market=eq."+x.market.toLowerCase()+"&symbol=eq."+encodeURIComponent(x.symbol)+"&direction=eq."+x.status+"&entry_timeframe=eq."+x.entryTF+"&signal_time=eq."+x.signalTime+"&select=id,status,details,telegram_message_id,personal_telegram_sent_at";
    const got=await fetch(q,{headers:h});if(!got.ok)throw Error("Candidate lookup failed "+x.symbol);
    const row=(await got.json())?.[0];if(!row)continue;
    if(row.status==="posted"&&bot&&personalChat&&!row.personal_telegram_sent_at){
     try{const pid=await sendTelegram(bot,personalChat,message);await fetch(url+"/rest/v1/alpha_market_scan_candidates?id=eq."+row.id,{method:"PATCH",headers:{...h,Prefer:"return=minimal"},body:JSON.stringify({personal_telegram_message_id:pid,personal_telegram_sent_at:new Date().toISOString(),personal_telegram_error:null})});sentPersonal++;}
     catch(e){await fetch(url+"/rest/v1/alpha_market_scan_candidates?id=eq."+row.id,{method:"PATCH",headers:h,body:JSON.stringify({personal_telegram_error:String(e)})});}
     continue;
    }
    if(row.status!=="ready_for_telegram"||!bot||!channel)continue;
    const claim=await fetch(url+"/rest/v1/alpha_market_scan_candidates?id=eq."+row.id+"&status=eq.ready_for_telegram",{method:"PATCH",headers:{...h,Prefer:"return=representation"},body:JSON.stringify({status:"sending"})});
    if(!claim.ok)throw Error("Candidate claim failed "+x.symbol);
    if(!(await claim.json()).length)continue;
    try{
     const channelId=await sendTelegram(bot,channel,message);sentChannel++;
     let personalId:number|null=null,personalAt:string|null=null,personalError:string|null=null;
     if(personalChat){try{personalId=await sendTelegram(bot,personalChat,message);personalAt=new Date().toISOString();sentPersonal++;}catch(e){personalError=String(e)}}
     else personalError="Personal Telegram chat is not configured";
     const patch=await fetch(url+"/rest/v1/alpha_market_scan_candidates?id=eq."+row.id,{method:"PATCH",headers:{...h,Prefer:"return=minimal"},body:JSON.stringify({status:"posted",telegram_message_id:channelId,telegram_sent_at:new Date().toISOString(),personal_telegram_message_id:personalId,personal_telegram_sent_at:personalAt,personal_telegram_error:personalError,telegram_error:null})});
     if(!patch.ok)throw Error("Signal sent but database status update failed");
    }catch(e){await fetch(url+"/rest/v1/alpha_market_scan_candidates?id=eq."+row.id,{method:"PATCH",headers:h,body:JSON.stringify({status:"ready_for_telegram",telegram_error:String(e)})});throw e}
    await sleep(500);
   }
   summaries.push({market:mk,available:list.length,scanned,setups:setups.length,sentChannel,sentPersonal,errors,skipped,topSymbols:selected,runId:run,errorSamples:samples});
  }
  const out={ok:summaries.every(x=>x.errors===0),version:VERSION,telegram:bot&&channel?"ENABLED":"DISABLED — Telegram credentials not configured",personalTelegram:personalChat?"CONFIGURED":"NOT CONFIGURED",markets:summaries,durationMs:Date.now()-started};
  console.log("alpha-global-market-scanner",JSON.stringify(out));return json(out,out.ok?200:207);
 }catch(e){console.error(String(e));return json({ok:false,error:String(e),durationMs:Date.now()-started},500)}
});