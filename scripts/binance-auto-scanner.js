const API = "https://learn-with-alpha.vercel.app/api/publish-signals";
// Scan the most liquid Binance USDT Spot markets, not only a hand-picked coin list.
const MIN_QUOTE_VOLUME_USDT = 5_000_000;
const MAX_PAIRS = 100;
// Strategy tolerance: 200-300 points is acceptable; above 500 points is rejected.
const RAY_RETEST_TOLERANCE_POINTS = 300;
const MAX_DAILY_RAY_GAP_POINTS = 500;
const EXCLUDED_BASES = new Set("USDC FDUSD TUSD USDP DAI USDE USDD BUSD EUR AEUR".split(" "));
const BASES = ["https://data-api.binance.vision","https://api-gcp.binance.com","https://api1.binance.com","https://api2.binance.com","https://api3.binance.com","https://api4.binance.com"];
async function binanceJson(path){
  let last;
  for(const base of BASES){
    try{
      const r=await fetch(base+path,{headers:{Accept:"application/json"}});
      if(!r.ok)throw new Error("HTTP "+r.status+" from "+base);
      return await r.json();
    }catch(e){last=e;console.warn("Binance endpoint fallback:",e.message);}
  }
  throw new Error("All Binance public endpoints failed: "+(last?.message||"unknown error"));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function pivots(a,type){
  const out=[];
  for(let i=2;i<a.length-2;i++){
    let ok=true;
    for(let j=i-2;j<=i+2;j++){
      if(i===j)continue;
      if(type==="low"&&a[j].l<=a[i].l)ok=false;
      if(type==="high"&&a[j].h>=a[i].h)ok=false;
    }
    if(ok)out.push({i,price:type==="low"?a[i].l:a[i].h});
  }
  return out;
}
function direction(a){
  const h=pivots(a,"high").slice(-2),l=pivots(a,"low").slice(-2);
  if(h.length<2||l.length<2)return "neutral";
  if(h[1].price>h[0].price&&l[1].price>l[0].price)return "up";
  if(h[1].price<h[0].price&&l[1].price<l[0].price)return "down";
  return "neutral";
}

function emaValue(a,period=200){
 if(a.length<period)return null;
 const closes=a.map(x=>x.c),k=2/(period+1);
 let value=closes.slice(0,period).reduce((s,x)=>s+x,0)/period;
 for(let i=period;i<closes.length;i++)value=closes[i]*k+value*(1-k);
 return value;
}
function structureSignal(a){
 const highs=pivots(a,"high"),lows=pivots(a,"low");
 if(!highs.length||!lows.length)return {side:null,label:"No BOS/CHoCH"};
 const start=Math.max(1,a.length-24),events=[];
 for(let i=start;i<a.length;i++){
  const ph=highs.filter(p=>p.i<i).slice(-1)[0],pl=lows.filter(p=>p.i<i).slice(-1)[0];
  if(ph&&a[i-1].c<=ph.price&&a[i].c>ph.price){
   const prior=direction(a.slice(0,i));events.push({side:"LONG",label:prior==="down"?"Bullish CHoCH":"Bullish BOS",index:i});
  }
  if(pl&&a[i-1].c>=pl.price&&a[i].c<pl.price){
   const prior=direction(a.slice(0,i));events.push({side:"SHORT",label:prior==="up"?"Bearish CHoCH":"Bearish BOS",index:i});
  }
 }
 events.sort((x,y)=>y.index-x.index);
 return events[0]||{side:null,label:"No recent BOS/CHoCH"};
}

function wickZone(a,side,near){
  const tail=a.slice(-36),tol=near*.003,vals=tail.map((c,i)=>({i:a.length-tail.length+i,p:side==="low"?c.l:c.h}));
  let best=null;
  vals.forEach(v=>{const g=vals.filter(x=>Math.abs(x.p-v.p)<=tol);if(g.length>=2&&(!best||g.length>best.length))best=g;});
  return best?{price:best.reduce((s,x)=>s+x.p,0)/best.length,count:best.length}:null;
}

function candleContext(arr){
 const c=arr[arr.length-1],prev=arr.slice(-3),range=Math.max(c.h-c.l,1e-9),body=Math.abs(c.c-c.o);
 const upper=c.h-Math.max(c.o,c.c),lower=Math.min(c.o,c.c)-c.l;
 const doji=body/range<=.10;
 const hammer=lower>=Math.max(body*2,range*.35)&&upper<=Math.max(body*.8,range*.12)&&c.c>=c.o;
 const hangingMan=lower>=Math.max(body*2,range*.35)&&upper<=Math.max(body*.8,range*.12)&&c.c<c.o;
 const threeSoldiers=prev.length===3&&prev.every((x,i)=>x.c>x.o&&(i===0||x.c>prev[i-1].c));
 return {doji,hammer,hangingMan,threeSoldiers,label:doji?"Doji":hammer?"Hammer":hangingMan?"Hanging Man":threeSoldiers?"Three Soldiers":"No named pattern"};
}

function timeframeTrendlineRetest(a,side){
 const source=side==="LONG"?pivots(a,"low"):pivots(a,"high");
 if(source.length<2)return {valid:false,touch:false,line:null};
 const p=source.slice(-2);
 if(side==="LONG"&&p[1].price<=p[0].price)return {valid:false,touch:false,line:null};
 if(side==="SHORT"&&p[1].price>=p[0].price)return {valid:false,touch:false,line:null};
 const line=p[0].price+(p[1].price-p[0].price)*(a.length-1-p[0].i)/(p[1].i-p[0].i);
 if(!Number.isFinite(line)||line<=0)return {valid:false,touch:false,line:null};
 const recent=a.slice(-6);
 const touch=side==="LONG"
  ?recent.some(c=>c.l<=line*1.01&&c.c>=line)
  :recent.some(c=>c.h>=line*.99&&c.c<=line);
 return {valid:true,touch,line};
}

function autoRayChain(m,w,d,side){
 const kind=side==="LONG"?"low":"high",valid=(a,b)=>side==="LONG"?b.price>a.price:b.price<a.price;
 const mp=pivots(m,kind);if(mp.length<2)return null;
 let pair=null;for(let i=mp.length-1;i>0;i--){if(valid(mp[i-1],mp[i])){pair=[mp[i-1],mp[i]];break;}}
 if(!pair)return null;
 const point=(arr,p)=>({t:arr[p.i].t,price:p.price}),m1=point(m,pair[0]),m2=point(m,pair[1]);
 const wp=pivots(w,kind).filter(p=>w[p.i].t>m2.t&&valid({price:m2.price},p));if(!wp.length)return null;
 const w2=point(w,wp[wp.length-1]),w1={t:m2.t,price:m2.price};
 const dp=pivots(d,kind).filter(p=>d[p.i].t>w2.t&&valid({price:w2.price},p));if(!dp.length)return null;
 const d2=point(d,dp[dp.length-1]),d1={t:w2.t,price:w2.price};
 const ray=(a,b)=>b.t>a.t?{t1:a.t,t2:b.t,p1:a.price,p2:b.price,dt:b.t-a.t}:null;
 const monthly=ray(m1,m2),weekly=ray(w1,w2),daily=ray(d1,d2);
 return monthly&&weekly&&daily?{monthly,weekly,daily,points:{monthly:[m1,m2],weekly:[w1,w2],daily:[d1,d2]}}:null;
}
function rayRetest(arr,r,side,count){
 if(!r)return false;
 return arr.slice(-count).some(c=>{
  if(c.t<=r.t2)return false;
  const price=r.p1+(r.p2-r.p1)*(c.t-r.t1)/r.dt;
  return side==="LONG"?c.l<=price+RAY_RETEST_TOLERANCE_POINTS&&c.c>=price-RAY_RETEST_TOLERANCE_POINTS:c.h>=price-RAY_RETEST_TOLERANCE_POINTS&&c.c<=price+RAY_RETEST_TOLERANCE_POINTS;
 });
}
function evaluateAlpha(m,w,d,h1,m15,m5){
 const reject=reason=>({signal:null,reason});
 const h1d=direction(h1),last=m5[m5.length-1],hi=pivots(m5,"high"),lo=pivots(m5,"low"),side=h1d==="up"?"LONG":h1d==="down"?"SHORT":null;
 if(!side)return reject("1H trend neutral / unclear");
 const chain=autoRayChain(m,w,d,side);
 if(!chain)return reject("Monthly-Weekly-Daily Ray chain unavailable");
 const rays=chain;
 // Any ONE timeframe retest can confirm; assign the user's confidence weight.
 // If more than one retests, use the highest level: Monthly 100 > Weekly 80 > Daily 50.
 const mt=rayRetest(m,rays.monthly,side,3);
 const wt=rayRetest(w,rays.weekly,side,4);
 const dt=rayRetest(d,rays.daily,side,6);
 const rayConfirmation=mt?{percent:100,timeframe:"Monthly"}:wt?{percent:80,timeframe:"Weekly"}:dt?{percent:50,timeframe:"Daily"}:null;
 if(!rayConfirmation)return reject("No Monthly, Weekly or Daily Ray retest");
 const line=rays.daily.p1+(rays.daily.p2-rays.daily.p1)*(last.t-rays.daily.t1)/rays.daily.dt,gap=Math.abs(last.c-line);
 if(!Number.isFinite(line)||gap>MAX_DAILY_RAY_GAP_POINTS)return reject("Price too far from Daily Ray (>500 points)");
 const zone=wickZone(m15,side==="LONG"?"low":"high",line);
 if(!zone||zone.count<2||Math.abs(zone.price-line)>RAY_RETEST_TOLERANCE_POINTS)return reject("15M liquidity wick cluster missing / more than 300 points from Daily Ray");
 const q=m15.slice(-3),confirm=side==="LONG"?q.filter(c=>c.c>c.o).length>=2&&q[2].c>q[0].o:q.filter(c=>c.c< c.o).length>=2&&q[2].c<q[0].o;
 if(!confirm)return reject("15M candle confirmation missing");
 const entryTrigger=side==="LONG"?last.c>last.o:last.c<last.o;
 if(!entryTrigger)return reject("5M entry candle direction not confirmed");
 const cl=m15.slice(-200).map(c=>c.c);if(cl.length<200)return reject("Insufficient 15M candles for EMA200");
 let ema=0;cl.forEach((v,i)=>ema=i===0?v:ema+(2/201)*(v-ema));
 if((side==="LONG"&&m15[m15.length-1].c<ema)||(side==="SHORT"&&m15[m15.length-1].c>ema))return reject("15M EMA200 direction filter failed");
 const structure=structureSignal(m15);
 if(structure.side!==side)return reject("BOS/CHoCH missing or opposite direction");
 const stop=side==="LONG"?Math.min(zone.price,...lo.slice(-2).map(x=>x.price))-line*.001:Math.max(zone.price,...hi.slice(-2).map(x=>x.price))+line*.001,risk=Math.abs(last.c-stop);
 if(!risk||(side==="LONG"&&stop>=last.c)||(side==="SHORT"&&stop<=last.c))return reject("Invalid stop-loss structure");
 const sign=side==="LONG"?1:-1,t1=last.c+sign*2*risk,t2raw=last.c+sign*5*risk,op=side==="LONG"?hi.filter(x=>x.price>last.c).map(x=>x.price):lo.filter(x=>x.price<last.c).map(x=>x.price),next=side==="LONG"?(op.length?Math.min(...op):Infinity):(op.length?Math.max(...op):-Infinity),t2ok=side==="LONG"?next>=t2raw:next<=t2raw;
 return {reason:"CONFIRMED",signal:{status:side,side,entry:last.c,stop,t1,t2:t2ok?t2raw:null,signalTime:last.t,rayConfirmation}};
}
async function getCandles(symbol,interval,limit){
  let lastError;
  for(let attempt=0;attempt<4;attempt++){
    try{
      const rows=await binanceJson(`/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`);
      const out=rows.map(x=>({t:Number(x[0]),closeTime:Number(x[6]),o:Number(x[1]),h:Number(x[2]),l:Number(x[3]),c:Number(x[4])}))
        .filter(x=>x.t&&[x.o,x.h,x.l,x.c].every(Number.isFinite)&&x.closeTime<Date.now()).map(({closeTime,...x})=>x);
      const minimum=interval==="1M"?12:interval==="1w"?30:50;
      if(out.length<minimum)throw new Error("Insufficient completed candles");
      return out;
    }catch(e){lastError=e;if(attempt<3)await sleep(500*(attempt+1));}
  }
  throw lastError;
}
async function main(){
  const [info,tickers]=await Promise.all([binanceJson("/api/v3/exchangeInfo"),binanceJson("/api/v3/ticker/24hr")]);
  const volumeBySymbol=new Map((Array.isArray(tickers)?tickers:[]).map(t=>[t.symbol,Number(t.quoteVolume)||0]));
  const coins=info.symbols
    .filter(p=>p.status==="TRADING"&&p.quoteAsset==="USDT"&&p.isSpotTradingAllowed===true&&p.symbol===p.baseAsset+"USDT"&&!EXCLUDED_BASES.has(p.baseAsset)&&!/(UP|DOWN|BULL|BEAR)$/.test(p.baseAsset))
    .map(p=>({...p,quoteVolume24h:volumeBySymbol.get(p.symbol)||0}))
    .filter(p=>p.quoteVolume24h>=MIN_QUOTE_VOLUME_USDT)
    .sort((a,b)=>b.quoteVolume24h-a.quoteVolume24h)
    .slice(0,MAX_PAIRS);
  console.log(`Scanning ${coins.length} highest-volume Binance USDT Spot pairs (minimum 24h quote volume ${MIN_QUOTE_VOLUME_USDT.toLocaleString()} USDT; top ${MAX_PAIRS})`);
  let cursor=0,done=0,errors=0,skipped=0;
  const found=[],diagnostics={};
  const countReason=reason=>{diagnostics[reason]=(diagnostics[reason]||0)+1;};
  async function worker(){
    while(cursor<coins.length){
      const item=coins[cursor++];
      try{
        const [m,w,d,h1,m15,m5]=await Promise.all([
          getCandles(item.symbol,"1M",120),
          getCandles(item.symbol,"1w",160),
          getCandles(item.symbol,"1d",300),
          getCandles(item.symbol,"1h",300),
          getCandles(item.symbol,"15m",300),
          getCandles(item.symbol,"5m",300)
        ]);
        const result=evaluateAlpha(m,w,d,h1,m15,m5);
        if(result.signal){
          found.push({symbol:item.symbol,status:result.signal.status,entryTF:"5M",signalTime:result.signal.signalTime});
          countReason("CONFIRMED");
        }else countReason(result.reason);
      }catch(e){if(String(e.message).includes("Insufficient completed candles")){skipped++;countReason("Insufficient completed candle history");}else{errors++;countReason("API / data error");console.warn(item.symbol,e.message);}}
      done++;
      if(done%10===0)console.log(`Progress ${done}/${coins.length}; confirmed ${found.length}; skipped ${skipped}; API errors ${errors}`);
      await sleep(1500);
    }
  }
  await Promise.all(Array.from({length:3},worker));
  const unique=new Map();
  for(const s of found){
    const key=[s.symbol,s.status,s.entryTF,s.signalTime].join("|");
    if(!unique.has(key))unique.set(key,s);
  }
  const signals=[...unique.values()];
  console.log(`Scan complete: ${done} popular pairs, ${signals.length} confirmed setups, ${skipped} skipped for insufficient candle history, ${errors} API errors`);
  console.log("ALPHA_DIAGNOSTICS "+JSON.stringify(diagnostics));
  let posted=0,duplicates=0,invalid=0;
  for(let i=0;i<signals.length;i+=30){
    const response=await fetch(API,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({signals:signals.slice(i,i+30)})});
    const result=await response.json().catch(()=>({}));
    if(!response.ok||!result.ok)throw new Error("Signal publisher failed: "+(result.error||JSON.stringify(result)||response.status));
    posted+=result.posted||0;duplicates+=result.duplicates||0;invalid+=result.invalid||0;
  }
  console.log(JSON.stringify({pairs:done,confirmed:signals.length,posted,duplicates,invalid,skipped,scanErrors:errors,diagnostics}));
  if(errors>Math.max(3,coins.length*.2))throw new Error("Too many Binance API errors; check Binance availability");
}
main().catch(e=>{console.error(e);process.exitCode=1;});
