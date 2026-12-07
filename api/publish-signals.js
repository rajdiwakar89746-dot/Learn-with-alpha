const json = (res, status, body) => res.status(status).json(body);
const BINANCE_BASES = ["https://data-api.binance.vision","https://api1.binance.com","https://api2.binance.com","https://api3.binance.com","https://api4.binance.com"];
// Keep publisher verification identical to the scanner: 300 points acceptable, >500 rejected.
const RAY_RETEST_TOLERANCE_POINTS = 300;
const MAX_DAILY_RAY_GAP_POINTS = 500;
async function binanceJson(path){
  let last;
  for(const base of BINANCE_BASES){
    try{const r=await fetch(base+path,{headers:{Accept:"application/json"}});if(!r.ok)throw new Error("HTTP "+r.status+" from "+base);return await r.json();}
    catch(e){last=e;}
  }
  throw new Error("All Binance public endpoints failed: "+(last?.message||"unknown error"));
}


async function getCandles(symbol,interval,limit){
 const rows=await binanceJson('/api/v3/klines?symbol='+encodeURIComponent(symbol)+'&interval='+encodeURIComponent(interval)+'&limit='+limit);
 if(!Array.isArray(rows))throw new Error('Invalid Binance candle response for '+symbol+' '+interval);
 return rows.map(r=>({t:Number(r[0]),o:Number(r[1]),h:Number(r[2]),l:Number(r[3]),c:Number(r[4]),v:Number(r[5]),closeTime:Number(r[6])}))
  .filter(x=>Number.isFinite(x.t)&&Number.isFinite(x.o)&&Number.isFinite(x.h)&&Number.isFinite(x.l)&&Number.isFinite(x.c)&&x.closeTime<Date.now());
}
const fmt=value=>Number(value).toLocaleString('en-US',{maximumFractionDigits:8});
function rayChainKeyFromPoints(symbol,points){
 if(!points||!points.monthly||!points.weekly||!points.daily)return "";
 const part=p=>[p[0].t,p[1].t,Number(p[0].price).toPrecision(12),Number(p[1].price).toPrecision(12)].join(":");
 return [String(symbol||"").toUpperCase().replace(/USDT$/,''),part(points.monthly),part(points.weekly),part(points.daily)].join("|");
}
async function saveConsumedRayChain(base,dbHeaders,symbol,direction,signalTime,rayPoints){
 const rayKey=rayChainKeyFromPoints(symbol,rayPoints);
 if(!rayKey)throw new Error('Confirmed signal is missing its Ray chain fingerprint');
 const response=await fetch(base+'/rest/v1/alpha_consumed_ray_chains?on_conflict=ray_chain_key',{
  method:'POST',headers:{...dbHeaders,Prefer:'resolution=merge-duplicates,return=minimal'},
  body:JSON.stringify({ray_chain_key:rayKey,symbol:String(symbol).toUpperCase().replace(/USDT$/,''),direction,signal_time:new Date(signalTime).toISOString(),ray_points:rayPoints,published_at:new Date().toISOString()})
 });
 if(!response.ok)throw new Error('Consumed Ray history sync failed: HTTP '+response.status);
 return rayKey;
}
async function telegramMessage(token,chat,text){
 const r=await fetch('https://api.telegram.org/bot'+token+'/sendMessage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:chat,text,parse_mode:'HTML',disable_web_page_preview:true})});
 const j=await r.json();if(!r.ok||!j.ok)throw new Error(j.description||'Telegram sendMessage failed');return j.result;
}
async function telegramPhoto(token,chat,caption,chart){
 const chartResponse=await fetch('https://quickchart.io/chart',{
  method:'POST',
  headers:{'Content-Type':'application/json',Accept:'image/png'},
  body:JSON.stringify({chart,width:1200,height:700,format:'png',backgroundColor:'#0b1020'})
 });
 if(!chartResponse.ok)throw new Error('QuickChart HTTP '+chartResponse.status);
 const imageType=chartResponse.headers.get('content-type')||'';
 if(!imageType.includes('image/'))throw new Error('QuickChart returned non-image content: '+imageType);
 const imageBytes=await chartResponse.arrayBuffer();
 if(!imageBytes.byteLength)throw new Error('QuickChart returned an empty image');
 const form=new FormData();
 form.append('chat_id',chat);
 form.append('caption',caption);
 form.append('parse_mode','HTML');
 form.append('photo',new Blob([imageBytes],{type:imageType.split(';')[0]||'image/png'}),'alpha-signal.png');
 const r=await fetch('https://api.telegram.org/bot'+token+'/sendPhoto',{method:'POST',body:form});
 const j=await r.json();if(!r.ok||!j.ok)throw new Error(j.description||'Telegram sendPhoto failed');return j.result;
}

const pivots = (a, type) => {
  const out=[];
  for(let i=2;i<a.length-2;i++){
    let ok=true;
    for(let j=i-2;j<=i+2;j++){if(i===j)continue;if(type==="low"&&a[j].l<=a[i].l)ok=false;if(type==="high"&&a[j].h>=a[i].h)ok=false;}
    if(ok)out.push({i,price:type==="low"?a[i].l:a[i].h});
  }
  return out;
};
const direction = a => {
  const h=pivots(a,"high").slice(-2),l=pivots(a,"low").slice(-2);
  if(h.length<2||l.length<2)return "neutral";
  if(h[1].price>h[0].price&&l[1].price>l[0].price)return "up";
  if(h[1].price<h[0].price&&l[1].price<l[0].price)return "down";
  return "neutral";
};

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

const wickZone = (a,side,near) => {
  const tail=a.slice(-36),tol=near*.003,vals=tail.map((c,i)=>({i:a.length-tail.length+i,p:side==="low"?c.l:c.h}));
  let best=null;vals.forEach(v=>{const g=vals.filter(x=>Math.abs(x.p-v.p)<=tol);if(g.length>=2&&(!best||g.length>best.length))best=g;});
  return best?{price:best.reduce((s,x)=>s+x.p,0)/best.length,count:best.length}:null;
};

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
function evaluate(m,w,d,h1,m15,m5){
 const md=direction(m),wd=direction(w),dd=direction(d),h1d=direction(h1),hd=direction(m15),last=m5[m5.length-1],hi=pivots(m5,"high"),lo=pivots(m5,"low"),side=h1d==="up"?"LONG":h1d==="down"?"SHORT":null,blockers=[];
 const chain=side?autoRayChain(m,w,d,side):null,rays=chain||{monthly:null,weekly:null,daily:null};
 if(!side)blockers.push("1H direction neutral; no trade");
 if(!chain)blockers.push("Fresh automatic BRS swing-point Ray chain is not confirmed");
 const mt=rayRetest(m,rays.monthly,side,3),wt=rayRetest(w,rays.weekly,side,4),dt=rayRetest(d,rays.daily,side,6),rayCount=[mt,wt,dt].filter(Boolean).length;
 // Any ONE timeframe retest is sufficient. Prefer the highest confidence if several occur.
 const rayConfirmation=mt?{percent:100,timeframe:"Monthly"}:wt?{percent:80,timeframe:"Weekly"}:dt?{percent:50,timeframe:"Daily"}:null;
 if(!rayConfirmation)blockers.push("No Monthly, Weekly or Daily Ray retest confirmed");
 const line=rays.daily? rays.daily.p1+(rays.daily.p2-rays.daily.p1)*(last.t-rays.daily.t1)/rays.daily.dt:NaN,gap=Math.abs(last.c-line);
 if(!Number.isFinite(line)||gap>MAX_DAILY_RAY_GAP_POINTS)blockers.push("Price is more than 500 points from Daily Ray");
 const zone=side?wickZone(m15,side==="LONG"?"low":"high",line):null;
 if(!zone||zone.count<2)blockers.push("At least two similar 15M liquidity wicks are required");
 if(zone&&Math.abs(zone.price-line)>RAY_RETEST_TOLERANCE_POINTS)blockers.push("Liquidity cluster is more than 300 points from Daily Ray");
 const q=m15.slice(-3),confirm=side==="LONG"?q.filter(c=>c.c>c.o).length>=2&&q[2].c>q[0].o:side==="SHORT"?q.filter(c=>c.c<c.o).length>=2&&q[2].c<q[0].o:false;
 if(!confirm)blockers.push("15M needs 2 of last 3 completed candles to confirm the setup");
 const entryCandle=last,entryTrigger=!!entryCandle&&(side==="LONG"?entryCandle.c>entryCandle.o:side==="SHORT"?entryCandle.c<entryCandle.o:false);
 if(!entryTrigger)blockers.push("5M entry candle has not closed in the 1H direction; wait for the 5M close");
 const cl=m15.slice(-200).map(c=>c.c);let ema=0;cl.forEach((v,i)=>ema=i===0?v:ema+(2/201)*(v-ema));
 if(cl.length<200)blockers.push("Not enough completed 15M candles for EMA 200");
 if((side==="LONG"&&m15[m15.length-1].c<ema)||(side==="SHORT"&&m15[m15.length-1].c>ema))blockers.push("15M EMA 200 filter failed");
 const structure=structureSignal(m15);
 if(structure.side!==side)blockers.push("15M recent 24-candle BOS/CHoCH confirmation missing");
 if(blockers.length)return null;
 const stop=side==="LONG"?Math.min(zone.price,...lo.slice(-2).map(x=>x.price))-line*.001:Math.max(zone.price,...hi.slice(-2).map(x=>x.price))+line*.001,risk=Math.abs(last.c-stop);
 if(!risk||(side==="LONG"&&stop>=last.c)||(side==="SHORT"&&stop<=last.c))return null;
 const sign=side==="LONG"?1:-1,t1=last.c+sign*2*risk,t2raw=last.c+sign*5*risk,op=side==="LONG"?hi.filter(x=>x.price>last.c).map(x=>x.price):lo.filter(x=>x.price<last.c).map(x=>x.price),next=side==="LONG"?(op.length?Math.min(...op):Infinity):(op.length?Math.max(...op):-Infinity),t2ok=side==="LONG"?next>=t2raw:next<=t2raw;
 return {status:side,side,entry:last.c,stop,t1,t2:t2ok?t2raw:null,signalTime:last.t,md,wd,dd,h1d,hd,ema200:ema,structure:"15M "+structure.label+" + liquidity retest",rayChain:"Fresh automatic BRS swing-point Ray chain M1-M2 → W1-W2 → D1-D2",monthlyTrendline:mt,weeklyTrendline:wt,dailyTrendline:dt,trendlineConfirmations:rayCount,rayConfirmation,rayPoints:chain.points};
}
module.exports = async function publishAlphaSignals(req,res){
  if(req.method!=='POST'){res.setHeader('Allow','POST');return json(res,405,{ok:false});}
  const token=process.env.BOT_TOKEN||'',chat=process.env.PRIVATE_CHANNEL_ID||'';
  const base=(process.env.SUPABASE_URL||'').replace(/\/$/,'');
  const secret=process.env.SUPABASE_SECRET_KEY||'';
  if(!token||!chat||!base||!secret)return json(res,503,{ok:false,error:'Telegram or database configuration missing'});
  const candidates=Array.isArray(req.body?.signals)?req.body.signals:[];
  if(!candidates.length)return json(res,200,{ok:true,posted:0,duplicates:0,invalid:0});
  if(candidates.length>30)return json(res,400,{ok:false,error:'Too many signals in one request'});
  const dbHeaders={apikey:secret,...(secret.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+secret}),'Content-Type':'application/json'};
  let posted=0,duplicates=0,invalid=0,failed=0,raySyncFailed=0;const invalidReasons={};const reject=(reason,symbol,details={})=>{invalid++;invalidReasons[reason]=(invalidReasons[reason]||0)+1;console.warn('ALPHA_PUBLISH_REJECT',JSON.stringify({symbol,reason,...details}));};
  for(const c of candidates){
    try{
      const symbol=String(c.symbol||'').toUpperCase(),tf=String(c.entryTF||'').toUpperCase(),expected=String(c.status||'').toUpperCase(),signalTime=Number(c.signalTime);
      if(!/^[A-Z0-9]{2,20}USDT$/.test(symbol)||tf!=='5M'||!['LONG','SHORT'].includes(expected)||!Number.isFinite(signalTime)){reject('invalid_candidate_fields',symbol,{tf,expected,signalTime});continue;}
      const [m,w,d,h1,m15,m5]=await Promise.all([getCandles(symbol,'1M',120),getCandles(symbol,'1w',160),getCandles(symbol,'1d',300),getCandles(symbol,'1h',300),getCandles(symbol,'15m',300),getCandles(symbol,'5m',300)]);
      const baseVerified=evaluate(m,w,d,h1,m15,m5);
      const verified=baseVerified?{...baseVerified,chartData:m5.slice(-72).map(x=>({...x,time:new Date(x.t).toISOString()}))}:null;
      if(!verified){reject('publisher_strategy_recheck_failed',symbol,{expected,signalTime});continue;}if(verified.side!==expected){reject('direction_mismatch',symbol,{expected,actual:verified.side,signalTime,actualSignalTime:verified.signalTime});continue;}if(verified.signalTime!==signalTime){reject('5m_signal_time_changed',symbol,{expected,signalTime,actualSignalTime:verified.signalTime});continue;}
      const key=[symbol,tf,expected,signalTime].join('|');
      const ins=await fetch(base+'/rest/v1/alpha_telegram_signals?on_conflict=signal_key',{
        method:'POST',headers:{...dbHeaders,Prefer:'resolution=ignore-duplicates,return=representation'},
        body:JSON.stringify({signal_key:key,symbol:symbol.replace(/USDT$/,'')+'/USDT',direction:expected,timeframe:tf,signal_time:signalTime,entry:verified.entry,stop_loss:verified.stop,target_1:verified.t1,target_2:verified.t2,status:'posted',last_checked_at:new Date(signalTime).toISOString()})
      });
      if(!ins.ok)throw new Error('Signal log database insert failed');
      const inserted=await ins.json();if(!inserted.length){try{await saveConsumedRayChain(base,dbHeaders,symbol,expected,signalTime,baseVerified.rayPoints);}catch(syncError){raySyncFailed++;console.error('Previously published Ray history sync failed:',syncError.message);}duplicates++;continue;}
      const label=expected==='LONG'?'🟢 LONG / BUY':'🔴 SHORT / SELL';
      const caption='⚡ <b>LEARN WITH ALPHA · CONFIRMED SIGNAL</b>\n\n<b>'+symbol.replace(/USDT$/,'')+'/USDT</b> · '+label+'\n<b>Market data:</b> Binance Spot (SHORT execution requires Futures/Margin; Spot is data only)\n<b>Timeframe:</b> 1H bias → 15M setup → 5M entry\n<b>Ray chain:</b> '+verified.rayChain+'\n<b>Entry:</b> '+fmt(verified.entry)+'\n<b>Stop Loss:</b> '+fmt(verified.stop)+'\n<b>T1 (1:2):</b> '+fmt(verified.t1)+'\n<b>T2 (1:5):</b> '+(verified.t2?fmt(verified.t2):'Not confirmed')+'\n\n<b>Trend:</b> Monthly '+verified.md+' · Weekly '+verified.wd+' · Daily '+verified.dd+' · 1H '+verified.h1d+' · Entry '+tf+' '+verified.hd+'\n<b>Ray Confirmation:</b> '+verified.rayConfirmation.timeframe+' · '+verified.rayConfirmation.percent+'%\n<b>1H Direction Filter:</b> '+verified.h1d.toUpperCase()+' — '+(verified.side==='LONG'?'LONG bias':'SHORT bias')+'\n<b>Structure:</b> '+verified.structure+'\n<b>EMA 200:</b> '+fmt(verified.ema200)+' · Price '+(verified.side==='LONG'?'above':'below')+'\n<b>Setup:</b> Fresh automatic BRS Ray chain + 15M liquidity wicks + 2/3 candle confirmation + 5M close\n\n<i>Chart levels are illustrative. Verified from fresh completed Binance candles; manage risk.</i>';
      const labels=verified.chartData.map(x=>x.time),ohlc=verified.chartData.map(x=>({x:x.time,o:x.o,h:x.h,l:x.l,c:x.c})),volumes=verified.chartData.map(x=>x.v),level=v=>labels.map(()=>v);
      const long=expected==='LONG',entry=verified.entry,stop=verified.stop,t1=verified.t1,t2=verified.t2;
      const positionAnnotations={
        positionProfit:{type:'box',yMin:long?entry:t2??t1,yMax:long?(t2??t1):entry,backgroundColor:'rgba(16,185,129,0.18)',borderWidth:0},
        positionRisk:{type:'box',yMin:Math.min(entry,stop),yMax:Math.max(entry,stop),backgroundColor:'rgba(239,68,68,0.20)',borderWidth:0},
        entryLine:{type:'line',yMin:entry,yMax:entry,borderColor:'#facc15',borderWidth:2,borderDash:[6,4],label:{display:true,content:'ENTRY '+fmt(entry),color:'#111827',backgroundColor:'#facc15',position:'end'}},
        stopLine:{type:'line',yMin:stop,yMax:stop,borderColor:'#ef4444',borderWidth:2,label:{display:true,content:'STOP '+fmt(stop),color:'#ffffff',backgroundColor:'#dc2626',position:'end'}},
        target1Line:{type:'line',yMin:t1,yMax:t1,borderColor:'#22c55e',borderWidth:2,borderDash:[5,3],label:{display:true,content:'TARGET 1 '+fmt(t1),color:'#ffffff',backgroundColor:'#15803d',position:'end'}},
        ...(t2?{target2Line:{type:'line',yMin:t2,yMax:t2,borderColor:'#10b981',borderWidth:2,borderDash:[5,3],label:{display:true,content:'TARGET 2 '+fmt(t2),color:'#ffffff',backgroundColor:'#047857',position:'end'}}}:{})
      };
      const chart={type:'line',data:{labels,datasets:[
        {label:symbol.replace(/USDT$/,'')+'/USDT close',data:verified.chartData.map(x=>x.c),borderColor:'#60a5fa',backgroundColor:'rgba(96,165,250,0.12)',borderWidth:2,pointRadius:0,tension:0.15},
        {label:'Entry',data:labels.map(()=>entry),borderColor:'#facc15',borderDash:[6,4],borderWidth:2,pointRadius:0},
        {label:'Stop Loss',data:labels.map(()=>stop),borderColor:'#ef4444',borderWidth:2,pointRadius:0},
        {label:'Target 1',data:labels.map(()=>t1),borderColor:'#22c55e',borderDash:[5,3],borderWidth:2,pointRadius:0},
        ...(t2?[{label:'Target 2',data:labels.map(()=>t2),borderColor:'#10b981',borderDash:[5,3],borderWidth:2,pointRadius:0}]:[])
      ]},options:{plugins:{legend:{display:true,labels:{color:'#e5e7eb'}},title:{display:true,text:symbol.replace(/USDT$/,'')+'/USDT · '+expected+' · '+tf,color:'#f3f4f6',font:{size:20,weight:'bold'}}},scales:{x:{ticks:{color:'#9ca3af',maxTicksLimit:8},grid:{color:'rgba(148,163,184,0.12)'}},y:{position:'right',ticks:{color:'#d1d5db'},grid:{color:'rgba(148,163,184,0.15)'}}}}};
      try{
        let sent,messageType='photo';
        try{sent=await telegramPhoto(token,chat,caption,chart);}
        catch(photoError){
          console.error('Alpha chart photo failed; sending text signal fallback:',photoError.message);
          sent=await telegramMessage(token,chat,caption);
          messageType='text';
        }
        await fetch(base+'/rest/v1/alpha_telegram_signals?signal_key=eq.'+encodeURIComponent(key),{method:'PATCH',headers:{...dbHeaders,Prefer:'return=minimal'},body:JSON.stringify({telegram_message_id:sent.message_id,telegram_message_type:messageType})});
        try{await saveConsumedRayChain(base,dbHeaders,symbol,expected,signalTime,verified.rayPoints);}
        catch(syncError){raySyncFailed++;console.error('Telegram signal posted but shared Ray state sync failed:',syncError.message);}
        posted++;
      }catch(sendError){
        await fetch(base+'/rest/v1/alpha_telegram_signals?signal_key=eq.'+encodeURIComponent(key),{method:'DELETE',headers:dbHeaders});
        throw sendError;
      }
    }catch(e){console.error('Alpha Telegram signal publish failed:',e.message);failed++;}
  }
  console.log('ALPHA_PUBLISH_SUMMARY',JSON.stringify({posted,duplicates,invalid,invalidReasons,failed,raySyncFailed}));return json(res,200,{ok:failed===0&&raySyncFailed===0,posted,duplicates,invalid,invalidReasons,failed,raySyncFailed});
};
