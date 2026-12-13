import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const VERSION = "alpha_current";
const BASES = ["https://data-api.binance.vision", "https://api1.binance.com", "https://api2.binance.com", "https://api3.binance.com"];
const sleep = (ms:number) => new Promise(resolve => setTimeout(resolve, ms));
const json = (body:unknown,status=200) => new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json"}});
async function rateLimitScan(req:Request,base:string,headers:Record<string,string>){
  const forwarded=(req.headers.get("x-forwarded-for")||"").split(",").map(x=>x.trim()).filter(Boolean);
  const ip=forwarded.length?forwarded[forwarded.length-1]:"unknown";
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode("alpha-auto-scanner|"+ip));
  const keyHash=Array.from(new Uint8Array(digest)).map(x=>x.toString(16).padStart(2,"0")).join("");
  const response=await fetch(base+"/rest/v1/rpc/consume_api_rate_limit",{method:"POST",headers,body:JSON.stringify({p_key_hash:keyHash,p_limit:6,p_window_seconds:60}),signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw new Error("Rate-limit service unavailable");
  const row=(await response.json())?.[0];
  if(!row||typeof row.allowed!=="boolean")throw new Error("Invalid rate-limit response");
  return {allowed:row.allowed,retryAfter:Number(row.retry_after_seconds)||60};
}

async function binance(path:string):Promise<any>{
  let last:unknown;
  for(const base of BASES){
    try{const r=await fetch(base+path,{headers:{Accept:"application/json"},signal:AbortSignal.timeout(12000)});if(!r.ok)throw new Error("Binance HTTP "+r.status);return await r.json();}
    catch(e){last=e;}
  }
  throw new Error("All Binance endpoints failed: "+String(last));
}
async function getCandles(symbol:string,interval:string,limit:number):Promise<any[]>{
  let last:unknown;
  for(let attempt=0;attempt<4;attempt++){
    try{
      const rows=await binance("/api/v3/klines?symbol="+encodeURIComponent(symbol)+"&interval="+interval+"&limit="+limit);
      if(!Array.isArray(rows))throw new Error("Invalid Binance candle response");
      const out=rows.map((x:any)=>({t:Number(x[0]),closeTime:Number(x[6]),o:Number(x[1]),h:Number(x[2]),l:Number(x[3]),c:Number(x[4])}))
        .filter((x:any)=>x.t&&[x.o,x.h,x.l,x.c].every(Number.isFinite)&&x.closeTime<Date.now())
        .map(({closeTime,...x}:any)=>x);
      const minimum=interval==="1M"?12:interval==="1w"?30:interval==="1d"?50:200;
      if(out.length<minimum)throw new Error("Insufficient completed "+interval+" candles");
      return out;
    }catch(e){last=e;if(attempt<3)await sleep(350*(attempt+1));}
  }
  throw last;
}
function pivots(arr:any[],type:"low"|"high"){
  const out:any[]=[];
  for(let i=2;i<arr.length-2;i++){
    let ok=true;
    for(let j=i-2;j<=i+2;j++){if(i===j)continue;if(type==="low"&&arr[j].l<=arr[i].l)ok=false;if(type==="high"&&arr[j].h>=arr[i].h)ok=false;}
    if(ok)out.push({i,price:type==="low"?arr[i].l:arr[i].h});
  }
  return out;
}
function direction(arr:any[]){
  const h=pivots(arr,"high").slice(-2),l=pivots(arr,"low").slice(-2);
  if(h.length<2||l.length<2)return "neutral";
  if(h[1].price>h[0].price&&l[1].price>l[0].price)return "up";
  if(h[1].price<h[0].price&&l[1].price<l[0].price)return "down";
  return "neutral";
}
function wickZone(arr:any[],side:"low"|"high",near:number){
  const tail=arr.slice(-36),tol=near*.003,vals=tail.map((c:any,i:number)=>({i:arr.length-tail.length+i,p:side==="low"?c.l:c.h}));
  let best:any=null;
  vals.forEach((v:any)=>{const g=vals.filter((x:any)=>Math.abs(x.p-v.p)<=tol);if(g.length>=2&&(!best||g.length>best.length))best=g;});
  return best?{price:best.reduce((a:number,x:any)=>a+x.p,0)/best.length,count:best.length}:null;
}
function candleContext(arr:any[]){
  const c=arr[arr.length-1],prev=arr.slice(-3),range=Math.max(c.h-c.l,1e-9),body=Math.abs(c.c-c.o);
  const upper=c.h-Math.max(c.o,c.c),lower=Math.min(c.o,c.c)-c.l;
  const doji=body/range<=.10;
  const hammer=lower>=Math.max(body*2,range*.35)&&upper<=Math.max(body*.8,range*.12)&&c.c>=c.o;
  const hangingMan=lower>=Math.max(body*2,range*.35)&&upper<=Math.max(body*.8,range*.12)&&c.c<c.o;
  const threeSoldiers=prev.length===3&&prev.every((x:any,i:number)=>x.c>x.o&&(i===0||x.c>prev[i-1].c));
  const side=hammer||threeSoldiers?"LONG":hangingMan?"SHORT":null;
  return {doji,hammer,hangingMan,threeSoldiers,side,label:doji?"Doji":hammer?"Hammer":hangingMan?"Hanging Man":threeSoldiers?"Three Soldiers":"No named pattern"};
}
function rayAt(r:any,t:number){return r&&r.dt?r.p1+(r.p2-r.p1)*(t-r.t1)/r.dt:NaN;}
function rayRetest(arr:any[],rays:any[],side:"long"|"short",count:number){
  if(!Array.isArray(rays)||!rays.length)return false;
  return rays.some((r:any)=>arr.slice(-count).some((c:any)=>{if(c.t<=r.t2)return false;const p=rayAt(r,c.t);return side==="long"?c.l<=p+300&&c.c>=p-300:c.h>=p-300&&c.c<=p+300;}));
}
function autoRayChain(m:any[],w:any[],d:any[],side:"long"|"short"){
  const kind=side==="long"?"low":"high";
  const point=(arr:any[],p:any)=>({t:arr[p.i].t,price:p.price});
  const connect=(arr:any[])=>{
    const ps=pivots(arr,kind),lines:any[]=[];
    for(let i=1;i<ps.length;i++){
      const a=point(arr,ps[i-1]),b=point(arr,ps[i]);
      if(b.t>a.t)lines.push({t1:a.t,t2:b.t,p1:a.price,p2:b.price,dt:b.t-a.t});
    }
    return lines;
  };
  const monthly=connect(m),weekly=connect(w),daily=connect(d);
  return daily.length?{monthly,weekly,daily}:null;
}
function chartImageUrl(candles:any[],levels:{label:string;value:number}[],title:string){
  const rows=candles.slice(-60),labels=rows.map((c:any)=>new Date(c.t).toLocaleTimeString("en-US",{hour:"2-digit",minute:"2-digit",timeZone:"UTC"}));
  const close=rows.map((c:any)=>Number(c.c));
  const palette=["#facc15","#ef4444","#22c55e","#3b82f6"];
  const datasets:any[]=[{label:"Price",data:close,borderColor:"#38bdf8",borderWidth:2,pointRadius:0,fill:false}];
  levels.forEach((level:any,i:number)=>datasets.push({label:level.label+" "+Number(level.value).toPrecision(8),data:rows.map(()=>Number(level.value)),borderColor:palette[i%palette.length],borderWidth:1,borderDash:[5,4],pointRadius:0,fill:false}));
  const config={type:"line",data:{labels,datasets},options:{plugins:{title:{display:true,text:title,color:"#ffffff",font:{size:18}},legend:{labels:{color:"#ffffff",boxWidth:14}}},scales:{x:{ticks:{color:"#cbd5e1",maxTicksLimit:8},grid:{color:"#334155"}},y:{ticks:{color:"#cbd5e1"},grid:{color:"#334155"}}}}};
  return "https://quickchart.io/chart?width=1000&height=560&backgroundColor=%230b1220&format=png&chart="+encodeURIComponent(JSON.stringify(config));
}
function structureSignal(a:any[]){
  const highs=pivots(a,"high"),lows=pivots(a,"low");
  if(!highs.length||!lows.length)return {side:null,label:"No BOS/CHoCH"};
  const start=Math.max(1,a.length-48),events:any[]=[];
  for(let i=start;i<a.length;i++){
    const ph=highs.filter((p:any)=>p.i<i).slice(-1)[0],pl=lows.filter((p:any)=>p.i<i).slice(-1)[0];
    if(ph&&a[i-1].c<=ph.price&&a[i].c>ph.price){const prior=direction(a.slice(0,i));events.push({side:"LONG",label:prior==="down"?"Bullish CHoCH":"Bullish BOS",index:i});}
    if(pl&&a[i-1].c>=pl.price&&a[i].c<pl.price){const prior=direction(a.slice(0,i));events.push({side:"SHORT",label:prior==="up"?"Bearish CHoCH":"Bearish BOS",index:i});}
  }
  events.sort((x,y)=>y.index-x.index);return events[0]||{side:null,label:"No recent BOS/CHoCH"};
}
function ema200(arr:any[]){
  if(arr.length<200)return {value:null,price:arr[arr.length-1]?.c??null,position:"INSUFFICIENT_DATA",bias:"UNKNOWN"};
  const closes=arr.slice(-200).map((c:any)=>c.c);let value=closes[0];
  for(let i=1;i<closes.length;i++)value=closes[i]*(2/201)+value*(1-2/201);
  const price=arr[arr.length-1].c,position=price>value?"ABOVE":price<value?"BELOW":"AT";
  return {value,price,position,bias:position==="ABOVE"?"BULLISH":position==="BELOW"?"BEARISH":"NEUTRAL"};
}
function scoreSignal(s:any){return (s.rayCount||0)*3+(s.gapPoints!==undefined?Math.max(0,3-s.gapPoints/Math.max(s.entry,1)*100):0)+(s.structure&&s.structure.includes("CHoCH")?2:1)+(s.ema?.["1H"]?.position==="ABOVE"||s.ema?.["1H"]?.position==="BELOW"?2:0)+(s.ema?.["15M"]?.position==="ABOVE"||s.ema?.["15M"]?.position==="BELOW"?1:0);}
function evaluateAlpha(m:any[],w:any[],d:any[],h1:any[],h4:any[],m15:any[],m5:any[]){
  const md=direction(m),wd=direction(w),dd=direction(d),h1d=direction(h1),h4d=direction(h4),hd=direction(m15),last=m5[m5.length-1];
  const pattern=candleContext(m15);
  const bias=h1d!=="neutral"?h1d:h4d;
  const side=bias==="up"?"long":bias==="down"?"short":null,blockers:string[]=[];
  // Connect every consecutive confirmed swing point on each timeframe.
  // Bullish uses Swing Low → next Swing Low; bearish uses Swing High → next Swing High.
  // Existing 5-candle pivot/BRS point detection is unchanged.
  const rayChains={bullish:autoRayChain(m,w,d,"long"),bearish:autoRayChain(m,w,d,"short")};
  const chain=side?rayChains[side==="long"?"bullish":"bearish"]:null,rays=chain||{monthly:[],weekly:[],daily:[]};
  if(!side)blockers.push("1H direction neutral; no trade");
  
  const mt=rayRetest(m,rays.monthly,side||"long",3),wt=rayRetest(w,rays.weekly,side||"long",4),dt=rayRetest(d,rays.daily,side||"long",6),rayCount=[mt,wt,dt].filter(Boolean).length;
  
  
  const activeDailyRay=rays.daily.filter((r:any)=>r.t2<=last.t).sort((a:any,b:any)=>b.t2-a.t2)[0]||null;
  const h4Pivots=side==="long"?pivots(h4,"low"):pivots(h4,"high");
  const fallbackLevel=h4Pivots.slice(-1)[0]?.price;
  const line=activeDailyRay?rayAt(activeDailyRay,last.t):fallbackLevel,gap=Math.abs(last.c-line);
  if(!Number.isFinite(line)||gap/Math.max(last.c,1)*100>1.5)blockers.push("Price is more than 1.5% from Daily Ray / 4H swing level");
  const zone=side?wickZone(m15,side==="long"?"low":"high",line):null;
  if(!zone||zone.count<1)blockers.push("15M liquidity wick is not confirmed");
  if(zone&&Math.abs(zone.price-line)/Math.max(line,1)>0.015)blockers.push("Liquidity cluster is more than 1.5% from reference level");
  const q=m15.slice(-3),confirm=side==="long"?q.filter((c:any)=>c.c>c.o).length>=1&&q[2].c>q[0].o:side==="short"?q.filter((c:any)=>c.c<c.o).length>=1&&q[2].c<q[0].o:false;
  if(!confirm)blockers.push("15M directional candle close confirmation missing");
  const candle15=m15[m15.length-1],candle5=m5[m5.length-1];
  const confirms=(c:any)=>!!c&&(side==="long"?c.c>c.o:side==="short"?c.c<c.o:false);
  // Prefer the faster 5M trigger; if it is not confirmed, allow a confirmed 15M close.
  const entryTF=confirms(candle5)?"5M":confirms(candle15)?"15M":null;
  const entryCandle=entryTF==="5M"?candle5:entryTF==="15M"?candle15:null;
  if(!entryCandle)blockers.push("Neither 15M nor 5M entry candle has closed in the 1H direction");
  const entryBars=entryTF==="5M"?m5:m15,hi=pivots(entryBars,"high"),lo=pivots(entryBars,"low");
  const ema={ "5M":ema200(m5),"15M":ema200(m15),"1H":ema200(h1),"4H":ema200(h4) };
  // 15M named candlestick-pattern gate removed; 15M directional close confirmation remains.
  const structure=structureSignal(m15);
  if(structure.side!==String(side||"").toUpperCase()&&!(structure.side===null&&confirm))blockers.push("15M BOS/CHoCH or directional close confirmation missing");
  if(blockers.length)return {status:"WAIT",md,wd,dd,h1d,hd,rayCount,rays,rayChains,ema,reason:blockers,pattern:pattern.label};
  const stop=side==="long"?Math.min(zone.price,...lo.slice(-2).map((p:any)=>p.price))-line*.001:Math.max(zone.price,...hi.slice(-2).map((p:any)=>p.price))+line*.001;
  const entry=entryCandle.c,risk=Math.abs(entry-stop);
  if(!risk||(side==="long"&&stop>=entry)||(side==="short"&&stop<=entry))return {status:"WAIT",md,wd,dd,h1d,hd,rayCount,rays,rayChains,reason:["Invalid stop-loss calculation"],pattern:pattern.label};
  const sign=side==="long"?1:-1,t1=entry+sign*2*risk,t2raw=entry+sign*5*risk;
  const opposing=side==="long"?hi.filter((p:any)=>p.price>entry).map((p:any)=>p.price):lo.filter((p:any)=>p.price<entry).map((p:any)=>p.price);
  const next=side==="long"?(opposing.length?Math.min(...opposing):Infinity):(opposing.length?Math.max(...opposing):-Infinity);
  const t2ok=side==="long"?next>=t2raw:next<=t2raw;
  return {status:side==="long"?"LONG":"SHORT",entry,stop,t1,t2:t2ok?t2raw:null,md,wd,dd,h1d,hd,rayCount,rays,rayChains,ema,gapPoints:gap,pattern:pattern.label,signalTime:entryCandle.t+(entryTF==="15M"?15:5)*60*1000-1,entryTF,setupTF:"15M",structure:structure.label};
}
Deno.serve(async(req:Request)=>{
  if(req.method!=="POST")return json({ok:false,error:"POST required"},405);
  const started=Date.now(),supabaseUrl=(Deno.env.get("SUPABASE_URL")||"").replace(/\/$/,""),serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"",bot=Deno.env.get("BOT_TOKEN")||"",chat=Deno.env.get("PRIVATE_CHANNEL_ID")||"";
  if(!supabaseUrl||!serviceKey)return json({ok:false,error:"Supabase configuration missing"},503);
  const headers={apikey:serviceKey,Authorization:"Bearer "+serviceKey,"Content-Type":"application/json"};
  let scanLimit:{allowed:boolean;retryAfter:number};
  try{scanLimit=await rateLimitScan(req,supabaseUrl,headers);}catch(_){return json({ok:false,error:"Security rate-limit service unavailable"},503);}
  if(!scanLimit.allowed)return new Response(JSON.stringify({ok:false,error:"Rate limit reached"}),{status:429,headers:{"Content-Type":"application/json","Retry-After":String(scanLimit.retryAfter)}});
  const scanKey=req.headers.get("x-scan-key")||"";
  if(!scanKey)return json({ok:false,error:"Unauthorized"},401);
  const auth=await fetch(supabaseUrl+"/rest/v1/rpc/alpha_monitor_secret_matches",{method:"POST",headers,body:JSON.stringify({candidate:scanKey}),signal:AbortSignal.timeout(10000)});
  if(!auth.ok||await auth.json()!==true)return json({ok:false,error:"Unauthorized"},401);
  try{
    const payload:any=await req.json().catch(()=>({})),shards=1,shard=0,dryRun=payload.dry_run===true;
    const info:any=await binance("/api/v3/exchangeInfo");
    const fixedCryptoPairs=["BTCUSDT","ETHUSDT","SOLUSDT","XRPUSDT"];
    const coins=fixedCryptoPairs.map(symbol=>info.symbols.find((p:any)=>p.symbol===symbol&&p.status==="TRADING"&&p.quoteAsset==="USDT"&&p.isSpotTradingAllowed===true)).filter(Boolean);
    if(coins.length!==4)throw new Error("Required four-pair crypto universe unavailable: "+fixedCryptoPairs.filter(symbol=>!coins.some((p:any)=>p.symbol===symbol)).join(", "));
    const work=coins;
    let cursor=0,scanned=0,errors=0,skipped=0,posted=0,duplicates=0,failed=0;
    const found:any[]=[],samples:string[]=[];
    async function worker(){
      while(true){
        const index=cursor++;if(index>=work.length)return;const symbol=work[index].symbol;
        try{
          const [m,w,d,h1,h4,m15,m5]=await Promise.all([
            getCandles(symbol,"1M",120),getCandles(symbol,"1w",160),getCandles(symbol,"1d",180),
            getCandles(symbol,"1h",220),getCandles(symbol,"4h",220),getCandles(symbol,"15m",220),getCandles(symbol,"5m",220)
          ]);
          const result=evaluateAlpha(m,w,d,h1,h4,m15,m5);
          if(result.status==="LONG"||result.status==="SHORT")found.push({...result,symbol});
        }catch(e){
          if(String(e).includes("Insufficient completed"))skipped++;
          else{errors++;if(samples.length<8)samples.push(symbol+": "+String(e));}
        }
        scanned++;await sleep(250);
      }
    }
    await Promise.all(Array.from({length:4},()=>worker()));
    found.sort((a,b)=>scoreSignal(b)-scoreSignal(a));
    const selected=found.slice(0,1);
    if(!dryRun){
      // Persist every scan, including WAIT/no-setup scans, so website history has a complete timeline.
      const runResponse=await fetch(supabaseUrl+"/rest/v1/alpha_market_scan_runs",{method:"POST",headers:{...headers,Prefer:"return=representation"},body:JSON.stringify({
        market:"crypto",provider:"Binance Spot klines",universe_size:coins.length,selected_symbols:coins.map((c:any)=>c.symbol),
        scanned,total_symbols:coins.length,setups:selected.length,errors,skipped,strategy_version:VERSION,
        notes:{scanner:"alpha-auto-scanner",version:VERSION,telegram:"disabled",candidate_count:found.length}
      })});
      if(!runResponse.ok)throw new Error("Scan history insert failed HTTP "+runResponse.status+": "+(await runResponse.text()));
      const runRows=await runResponse.json();
      const scanRunId=runRows?.[0]?.id;
      if(!scanRunId)throw new Error("Scan history insert returned no run id");
      for(const signal of selected){
        const historyResponse=await fetch(supabaseUrl+"/rest/v1/alpha_market_scan_candidates",{method:"POST",headers:{...headers,Prefer:"return=minimal"},body:JSON.stringify({
          market:"crypto",symbol:signal.symbol,direction:signal.status,entry_timeframe:signal.entryTF,signal_time:signal.signalTime,
          entry:signal.entry,stop_loss:signal.stop,target_1:signal.t1,target_2:signal.t2,status:"website_only",
          strategy_version:VERSION,scan_run_id:scanRunId,
          details:{setup_timeframe:signal.setupTF,structure:signal.structure,pattern:signal.pattern,ray_count:signal.rayCount,
            gap_points:signal.gapPoints,ema:signal.ema,ray_chains:signal.rayChains,entry_timeframe:signal.entryTF,source:"alpha-auto-scanner"}
        })});
        if(!historyResponse.ok)throw new Error("Signal history insert failed HTTP "+historyResponse.status+": "+(await historyResponse.text()));
      }
      for(const signal of selected){
        const key=[signal.symbol,signal.entryTF,signal.status,signal.signalTime].join("|");
        try{
          const inserted=await fetch(supabaseUrl+"/rest/v1/alpha_telegram_signals?on_conflict=signal_key",{method:"POST",headers:{...headers,Prefer:"resolution=ignore-duplicates,return=representation"},body:JSON.stringify({
            signal_key:key,symbol:signal.symbol.replace(/USDT$/,"")+"/USDT",direction:signal.status,timeframe:signal.entryTF,signal_time:signal.signalTime,
            entry:signal.entry,stop_loss:signal.stop,target_1:signal.t1,target_2:signal.t2,status:"pending",strategy_version:VERSION,last_checked_at:new Date(signal.signalTime).toISOString()
          })});
          if(!inserted.ok)throw new Error("Signal insert HTTP "+inserted.status);
          const rows=await inserted.json();if(!rows.length){duplicates++;continue;}
          // Telegram delivery has been removed. Keep the new signal as a pending website/database record.
        }catch(e){failed++;if(samples.length<8)samples.push("Publish "+signal.symbol+": "+String(e));}
      }
      const metric=await fetch(supabaseUrl+"/rest/v1/alpha_scanner_report_metrics",{method:"POST",headers:{...headers,Prefer:"return=minimal"},body:JSON.stringify({shard,shards,scanned,total_symbols:coins.length,setups:selected.length,posted,duplicates,failed,strategy_version:VERSION})});
      if(!metric.ok)console.error("Alpha scanner metrics insert failed",metric.status);
    }
    const result={ok:failed===0,version:VERSION,ruleSet:"1H-or-4H-bias / 15M-liquidity-wick / 15M-structure-or-close / 5M-or-15M-entry / swing-SL / RR-1:2+",shard,shards,scanned,total:coins.length,setups:selected.length,posted,duplicates,skipped,errors,failed,dryRun,samples,durationMs:Date.now()-started};
    console.log("alpha-auto-scanner",JSON.stringify(result));return json(result,failed?207:200);
  }catch(e){console.error("alpha-auto-scanner failed",String(e));return json({ok:false,error:String(e),durationMs:Date.now()-started},500);}
});