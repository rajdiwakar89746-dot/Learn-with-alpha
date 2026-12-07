const API = "https://learn-with-alpha.vercel.app/api/publish-signals";
// Focus on widely traded, established crypto assets; exchangeInfo still confirms live USDT Spot availability.
const POPULAR_BASES = new Set("BTC ETH BNB XRP SOL ADA DOGE TRX TON LINK AVAX DOT LTC BCH UNI NEAR APT SUI ARB OP FIL ICP ETC XLM HBAR VET INJ ATOM RENDER FET TAO AAVE MKR CRV GRT ALGO SEI TIA PEPE SHIB WIF BONK FLOKI PAXG EGLD KAS MNT JUP".split(" "));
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

function evaluateAlpha(m,w,d,h1,h){
 const md=direction(m),wd=direction(w),dd=direction(d),h1d=direction(h1),hd=direction(h),n=h.length,last=h[n-1],recent=h.slice(-6),hi=pivots(h,"high"),lo=pivots(h,"low"),pattern=candleContext(h);
 const ema200=emaValue(h,200),structure=structureSignal(h);
 const monthlyTrendlineLong=timeframeTrendlineRetest(m,"LONG"),weeklyTrendlineLong=timeframeTrendlineRetest(w,"LONG"),dailyTrendlineLong=timeframeTrendlineRetest(d,"LONG");
 const monthlyTrendlineShort=timeframeTrendlineRetest(m,"SHORT"),weeklyTrendlineShort=timeframeTrendlineRetest(w,"SHORT"),dailyTrendlineShort=timeframeTrendlineRetest(d,"SHORT");
 if(ema200===null||!structure.side)return null;
 const aboveEma=last.c>ema200,belowEma=last.c<ema200;
 const longSide=structure.side==="LONG"&&h1d==="up"&&aboveEma&&(wd==="up"||wd==="neutral")&&md!=="down"&&(dd==="up"||dd==="neutral")&&(hd==="up"||structure.label==="Bullish CHoCH");
 const shortSide=structure.side==="SHORT"&&h1d==="down"&&belowEma&&(wd==="down"||wd==="neutral")&&md!=="up"&&(dd==="down"||dd==="neutral")&&(hd==="down"||structure.label==="Bearish CHoCH");
 let side=null,stop=null,gapPoints=null;
 if(longSide){
  const p=pivots(d,"low").slice(-2),dailyRecent=d.slice(-6);
  if(p.length===2&&p[1].price>p[0].price){
   const line=p[0].price+(p[1].price-p[0].price)*(d.length-1-p[0].i)/(p[1].i-p[0].i);
   const z=wickZone(d,"low",line);gapPoints=Math.abs(last.c-line);
   const touch=dailyRecent.some(c=>c.l<=line*1.01&&c.c>=line);
   const bullish=recent.slice(-3),confirm=bullish.filter(c=>c.c>c.o).length>=2&&last.c>bullish[0].o;
   if(z&&z.count>=2&&Math.abs(z.price-line)/line<=.012&&touch&&confirm&&last.c>line&&gapPoints<=500){side="LONG";stop=Math.min(p[1].price,z.price)-line*.001;}
  }
 }else if(shortSide){
  const p=pivots(d,"high").slice(-2),dailyRecent=d.slice(-6);
  if(p.length===2&&p[1].price<p[0].price){
   const line=p[0].price+(p[1].price-p[0].price)*(d.length-1-p[0].i)/(p[1].i-p[0].i);
   const z=wickZone(d,"high",line);gapPoints=Math.abs(last.c-line);
   const touch=dailyRecent.some(c=>c.h>=line*.99&&c.c<=line);
   const bearish=recent.slice(-3),confirm=bearish.filter(c=>c.c<c.o).length>=2&&last.c<bearish[0].o;
   if(z&&z.count>=2&&Math.abs(z.price-line)/line<=.012&&touch&&confirm&&last.c<line&&gapPoints<=500){side="SHORT";stop=Math.max(p[1].price,z.price)+line*.001;}
  }
 }
 if(!side||!stop||!Number.isFinite(stop))return null;
 const entry=last.c,risk=Math.abs(entry-stop);
 if(!risk||(side==="LONG"&&stop>=entry)||(side==="SHORT"&&stop<=entry))return null;
 const sign=side==="LONG"?1:-1,t1=entry+sign*2*risk,t2raw=entry+sign*5*risk;
 const opposing=side==="LONG"?hi.filter(p=>p.price>entry).map(p=>p.price):lo.filter(p=>p.price<entry).map(p=>p.price);
 const next=side==="LONG"?(opposing.length?Math.min(...opposing):Infinity):(opposing.length?Math.max(...opposing):-Infinity);
 const t2ok=side==="LONG"?next>=t2raw:next<=t2raw;
 const monthlyTrendline=side==="LONG"?monthlyTrendlineLong:monthlyTrendlineShort;
 const weeklyTrendline=side==="LONG"?weeklyTrendlineLong:weeklyTrendlineShort;
 const dailyTrendline=side==="LONG"?dailyTrendlineLong:dailyTrendlineShort;
 const trendlineConfirmations=Number(monthlyTrendline.touch)+Number(weeklyTrendline.touch)+Number(dailyTrendline.touch);
 return {status:side,side,entry,stop,t1,t2:t2ok?t2raw:null,signalTime:last.t,md,wd,dd,h1d,hd,gapPoints,pattern:pattern.label,ema200,structure:structure.label,monthlyTrendline:monthlyTrendline.touch,weeklyTrendline:weeklyTrendline.touch,dailyTrendline:dailyTrendline.touch,trendlineConfirmations};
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
  const info=await binanceJson("/api/v3/exchangeInfo");
  const coins=info.symbols.filter(p=>p.status==="TRADING"&&p.quoteAsset==="USDT"&&p.isSpotTradingAllowed===true&&POPULAR_BASES.has(p.baseAsset)&&p.symbol===p.baseAsset+"USDT");
  console.log(`Scanning ${coins.length} Binance USDT Spot pairs`);
  let cursor=0,done=0,errors=0,skipped=0;
  const found=[];
  async function worker(){
    while(cursor<coins.length){
      const item=coins[cursor++];
      try{
        const [m,w,d,h1,h4]=await Promise.all([
          getCandles(item.symbol,"1M",120),
          getCandles(item.symbol,"1w",160),
          getCandles(item.symbol,"1d",300),
          getCandles(item.symbol,"1h",300),
          getCandles(item.symbol,"4h",300)
        ]);
        for(const [tf,h] of [["4H",h4]]){
          const r=evaluateAlpha(m,w,d,h1,h);
          if(r)found.push({symbol:item.symbol,status:r.status,entryTF:tf,signalTime:r.signalTime});
        }
      }catch(e){if(String(e.message).includes("Insufficient completed candles")){skipped++;}else{errors++;console.warn(item.symbol,e.message);}}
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
  let posted=0,duplicates=0,invalid=0;
  for(let i=0;i<signals.length;i+=30){
    const response=await fetch(API,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({signals:signals.slice(i,i+30)})});
    const result=await response.json().catch(()=>({}));
    if(!response.ok||!result.ok)throw new Error("Signal publisher failed: "+(result.error||JSON.stringify(result)||response.status));
    posted+=result.posted||0;duplicates+=result.duplicates||0;invalid+=result.invalid||0;
  }
  console.log(JSON.stringify({pairs:done,confirmed:signals.length,posted,duplicates,invalid,skipped,scanErrors:errors}));
  if(errors>Math.max(3,coins.length*.2))throw new Error("Too many Binance API errors; check Binance availability");
}
main().catch(e=>{console.error(e);process.exitCode=1;});
