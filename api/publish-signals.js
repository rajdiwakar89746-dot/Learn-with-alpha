const json = (res, status, body) => res.status(status).json(body);
const BINANCE_BASES = ["https://data-api.binance.vision","https://api1.binance.com","https://api2.binance.com","https://api3.binance.com","https://api4.binance.com"];
async function binanceJson(path){
  let last;
  for(const base of BINANCE_BASES){
    try{const r=await fetch(base+path,{headers:{Accept:"application/json"}});if(!r.ok)throw new Error("HTTP "+r.status+" from "+base);return await r.json();}
    catch(e){last=e;}
  }
  throw new Error("All Binance public endpoints failed: "+(last?.message||"unknown error"));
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

function evaluate(m,w,d,h1,h){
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
  const rows=await binanceJson('/api/v3/klines?symbol='+encodeURIComponent(symbol)+'&interval='+interval+'&limit='+limit);
  return rows.map(x=>({t:Number(x[0]),closeTime:Number(x[6]),o:Number(x[1]),h:Number(x[2]),l:Number(x[3]),c:Number(x[4]),v:Number(x[5])}))
    .filter(x=>x.t&&x.closeTime<Date.now()).map(({closeTime,...x})=>x);
}
const fmt=n=>Number(n).toLocaleString('en-US',{maximumFractionDigits:8});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function telegramMessage(token,chat,caption){
  for(let attempt=0;attempt<4;attempt++){
    const response=await fetch('https://api.telegram.org/bot'+token+'/sendMessage',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({chat_id:chat,text:caption,parse_mode:'HTML',disable_web_page_preview:true})
    });
    const result=await response.json();
    if(response.ok&&result.ok)return result.result;
    const retryAfter=Number(result.parameters?.retry_after||0);
    if(response.status===429&&retryAfter>0&&attempt<3){await sleep((retryAfter+1)*1000);continue;}
    throw new Error(result.description||'Telegram sendMessage failed: HTTP '+response.status);
  }
  throw new Error('Telegram sendMessage retry limit reached');
}
async function telegramPhoto(token,chat,caption,chart){
  const chartResponse=await fetch('https://quickchart.io/chart',{
    method:'POST',
    headers:{'Content-Type':'application/json',Accept:'image/png'},
    body:JSON.stringify({chart,width:1000,height:650,format:'png',backgroundColor:'#201b27'})
  });
  if(!chartResponse.ok)throw new Error('QuickChart image request failed: HTTP '+chartResponse.status);
  const imageType=chartResponse.headers.get('content-type')||'';
  if(!imageType.includes('image/'))throw new Error('QuickChart returned non-image content: '+imageType);
  const imageBytes=await chartResponse.arrayBuffer();
  for(let attempt=0;attempt<4;attempt++){
    const form=new FormData();
    form.append('chat_id',chat);
    form.append('caption',caption);
    form.append('parse_mode','HTML');
    form.append('photo',new Blob([imageBytes],{type:'image/png'}),'alpha-signal.png');
    const response=await fetch('https://api.telegram.org/bot'+token+'/sendPhoto',{method:'POST',body:form});
    const result=await response.json();
    if(response.ok&&result.ok)return result.result;
    const retryAfter=Number(result.parameters?.retry_after||0);
    if(response.status===429&&retryAfter>0&&attempt<3){
      await sleep((retryAfter+1)*1000);
      continue;
    }
    throw new Error(result.description||'Telegram sendPhoto failed: HTTP '+response.status);
  }
  throw new Error('Telegram sendPhoto retry limit reached');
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
  let posted=0,duplicates=0,invalid=0,failed=0;
  for(const c of candidates){
    try{
      const symbol=String(c.symbol||'').toUpperCase(),tf=String(c.entryTF||'').toUpperCase(),expected=String(c.status||'').toUpperCase(),signalTime=Number(c.signalTime);
      if(!/^[A-Z0-9]{2,20}USDT$/.test(symbol)||!['4H','1H'].includes(tf)||!['LONG','SHORT'].includes(expected)||!Number.isFinite(signalTime)){invalid++;continue;}
      const interval=tf==='1H'?'1h':'4h';
      const [m,w,d,h1,h]=await Promise.all([getCandles(symbol,'1M',120),getCandles(symbol,'1w',160),getCandles(symbol,'1d',300),getCandles(symbol,'1h',300),getCandles(symbol,interval,300)]);
      const baseVerified=evaluate(m,w,d,h1,h);
      const verified=baseVerified?{...baseVerified,chartData:h.slice(-72).map(x=>({...x,time:new Date(x.t).toISOString()}))}:null;
      if(!verified||verified.side!==expected||verified.signalTime!==signalTime){invalid++;continue;}
      const key=[symbol,tf,expected,signalTime].join('|');
      const ins=await fetch(base+'/rest/v1/alpha_telegram_signals?on_conflict=signal_key',{
        method:'POST',headers:{...dbHeaders,Prefer:'resolution=ignore-duplicates,return=representation'},
        body:JSON.stringify({signal_key:key,symbol:symbol.replace(/USDT$/,'')+'/USDT',direction:expected,timeframe:tf,signal_time:signalTime,entry:verified.entry,stop_loss:verified.stop,target_1:verified.t1,target_2:verified.t2,status:'posted',last_checked_at:new Date(signalTime).toISOString()})
      });
      if(!ins.ok)throw new Error('Signal log database insert failed');
      const inserted=await ins.json();if(!inserted.length){duplicates++;continue;}
      const label=expected==='LONG'?'🟢 LONG / BUY':'🔴 SHORT / SELL';
      const caption='⚡ <b>LEARN WITH ALPHA · CONFIRMED SIGNAL</b>\n\n<b>'+symbol.replace(/USDT$/,'')+'/USDT</b> · '+label+'\n<b>Exchange:</b> Binance Spot\n<b>Timeframe:</b> '+tf+'\n<b>Entry:</b> '+fmt(verified.entry)+'\n<b>Stop Loss:</b> '+fmt(verified.stop)+'\n<b>T1 (1:2):</b> '+fmt(verified.t1)+'\n<b>T2 (1:5):</b> '+(verified.t2?fmt(verified.t2):'Not confirmed')+'\n\n<b>Trend:</b> Monthly '+verified.md+' · Weekly '+verified.wd+' · Daily '+verified.dd+' · 1H '+verified.h1d+' · Entry '+tf+' '+verified.hd+'\n<b>Trendline Retests:</b> Monthly '+(verified.monthlyTrendline?'Confirmed':'No touch')+' · Weekly '+(verified.weeklyTrendline?'Confirmed':'No touch')+' · Daily '+(verified.dailyTrendline?'Confirmed':'No touch')+' ('+verified.trendlineConfirmations+'/3)\n<b>1H Direction Filter:</b> '+verified.h1d.toUpperCase()+' — '+(verified.side==='LONG'?'LONG bias':'SHORT bias')+'\n<b>Structure:</b> '+verified.structure+'\n<b>EMA 200:</b> '+fmt(verified.ema200)+' · Price '+(verified.side==='LONG'?'above':'below')+'\n<b>Setup:</b> Trendline retest + liquidity wick + candle confirmation\n\n<i>Chart levels are illustrative. Verified from fresh completed Binance candles; manage risk.</i>';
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
        posted++;
      }catch(sendError){
        await fetch(base+'/rest/v1/alpha_telegram_signals?signal_key=eq.'+encodeURIComponent(key),{method:'DELETE',headers:dbHeaders});
        throw sendError;
      }
    }catch(e){console.error('Alpha Telegram signal publish failed:',e.message);failed++;}
  }
  return json(res,200,{ok:failed===0,posted,duplicates,invalid,failed});
};
