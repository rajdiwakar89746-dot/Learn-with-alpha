const API = "https://learn-with-alpha.vercel.app/api/publish-signals";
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
function wickZone(a,side,near){
  const tail=a.slice(-36),tol=near*.003,vals=tail.map((c,i)=>({i:a.length-tail.length+i,p:side==="low"?c.l:c.h}));
  let best=null;
  vals.forEach(v=>{const g=vals.filter(x=>Math.abs(x.p-v.p)<=tol);if(g.length>=2&&(!best||g.length>best.length))best=g;});
  return best?{price:best.reduce((s,x)=>s+x.p,0)/best.length,count:best.length}:null;
}
function evaluateAlpha(m,w,h){
  const md=direction(m),wd=direction(w),hd=direction(h),n=h.length,last=h[n-1],recent=h.slice(-6),hi=pivots(h,"high"),lo=pivots(h,"low");
  const longSide=hd==="up"&&(wd==="up"||wd==="neutral")&&(md!=="down");
  const shortSide=hd==="down"&&(wd==="down"||wd==="neutral")&&(md!=="up");
  let side=null,stop=null;
  if(longSide){
    const p=lo.slice(-2);
    if(p.length===2&&p[1].price>p[0].price){
      const line=p[0].price+(p[1].price-p[0].price)*(n-1-p[0].i)/(p[1].i-p[0].i);
      const z=wickZone(h,"low",line),gap=Math.abs(last.c-line),touch=recent.some(c=>c.l<=line*1.01&&c.c>=line),bull=recent.slice(-3);
      const confirm=bull.filter(c=>c.c>c.o).length>=2&&last.c>bull[0].o;
      if(z&&z.count>=2&&Math.abs(z.price-line)/line<=.012&&touch&&confirm&&last.c>line&&gap<=500){side="LONG";stop=Math.min(p[1].price,z.price)-line*.001;}
    }
  }else if(shortSide){
    const p=hi.slice(-2);
    if(p.length===2&&p[1].price<p[0].price){
      const line=p[0].price+(p[1].price-p[0].price)*(n-1-p[0].i)/(p[1].i-p[0].i);
      const z=wickZone(h,"high",line),gap=Math.abs(last.c-line),touch=recent.some(c=>c.h>=line*.99&&c.c<=line),bear=recent.slice(-3);
      const confirm=bear.filter(c=>c.c<c.o).length>=2&&last.c<bear[0].o;
      if(z&&z.count>=2&&Math.abs(z.price-line)/line<=.012&&touch&&confirm&&last.c<line&&gap<=500){side="SHORT";stop=Math.max(p[1].price,z.price)+line*.001;}
    }
  }
  if(!side||!stop||!Number.isFinite(stop))return null;
  const entry=last.c,risk=Math.abs(entry-stop);
  if(!risk||(side==="LONG"&&stop>=entry)||(side==="SHORT"&&stop<=entry))return null;
  const sign=side==="LONG"?1:-1,t1=entry+sign*2*risk,t2raw=entry+sign*5*risk;
  const opposing=side==="LONG"?hi.filter(p=>p.price>entry).map(p=>p.price):lo.filter(p=>p.price<entry).map(p=>p.price);
  const next=side==="LONG"?(opposing.length?Math.min(...opposing):Infinity):(opposing.length?Math.max(...opposing):-Infinity);
  const t2ok=side==="LONG"?next>=t2raw:next<=t2raw;
  return {status:side,entry,stop,t1,t2:t2ok?t2raw:null,signalTime:last.t,md,wd,hd};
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
  const coins=info.symbols.filter(p=>p.status==="TRADING"&&p.quoteAsset==="USDT"&&p.isSpotTradingAllowed===true&&/^[A-Z0-9]+USDT$/.test(p.symbol)&&!/(UP|DOWN|BULL|BEAR)USDT$/.test(p.symbol));
  console.log(`Scanning ${coins.length} Binance USDT Spot pairs`);
  let cursor=0,done=0,errors=0;
  const found=[];
  async function worker(){
    while(cursor<coins.length){
      const item=coins[cursor++];
      try{
        const [m,w,h4,h1]=await Promise.all([
          getCandles(item.symbol,"1M",120),
          getCandles(item.symbol,"1w",160),
          getCandles(item.symbol,"4h",180),
          getCandles(item.symbol,"1h",180)
        ]);
        for(const [tf,h] of [["4H",h4],["1H",h1]]){
          const r=evaluateAlpha(m,w,h);
          if(r)found.push({symbol:item.symbol,status:r.status,entryTF:tf,signalTime:r.signalTime});
        }
      }catch(e){errors++;console.warn(item.symbol,e.message);}
      done++;
      if(done%25===0)console.log(`Progress ${done}/${coins.length}; confirmed ${found.length}; errors ${errors}`);
      await sleep(1500);
    }
  }
  await Promise.all(Array.from({length:3},worker));
  const unique=new Map();
  for(const s of found){
    const key=[s.symbol,s.status,s.signalTime].join("|"),prev=unique.get(key);
    if(!prev||s.entryTF==="4H")unique.set(key,s);
  }
  const signals=[...unique.values()];
  console.log(`Scan complete: ${done} pairs, ${signals.length} confirmed setups, ${errors} pair errors`);
  let posted=0,duplicates=0,invalid=0;
  for(let i=0;i<signals.length;i+=30){
    const response=await fetch(API,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({signals:signals.slice(i,i+30)})});
    const result=await response.json().catch(()=>({}));
    if(!response.ok||!result.ok)throw new Error("Signal publisher failed: "+(result.error||response.status));
    posted+=result.posted||0;duplicates+=result.duplicates||0;invalid+=result.invalid||0;
  }
  console.log(JSON.stringify({pairs:done,confirmed:signals.length,posted,duplicates,invalid,scanErrors:errors}));
  if(errors>coins.length*.25)throw new Error("Too many Binance pair scan errors; check Binance availability");
}
main().catch(e=>{console.error(e);process.exitCode=1;});
