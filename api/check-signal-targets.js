const json=(res,status,body)=>res.status(status).json(body);
const BASES=["https://data-api.binance.vision","https://api1.binance.com","https://api2.binance.com","https://api3.binance.com"];
async function binance(path){
  let last;
  for(const base of BASES){
    try{const r=await fetch(base+path);if(!r.ok)throw new Error("Binance HTTP "+r.status);return await r.json();}
    catch(e){last=e;}
  }
  throw last||new Error("Binance unavailable");
}
async function telegram(token,method,payload){
  const r=await fetch("https://api.telegram.org/bot"+token+"/"+method,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
  const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.description||"Telegram "+method+" failed");return d.result;
}
const fmt=n=>Number(n).toLocaleString("en-US",{maximumFractionDigits:8});
module.exports=async function monitorTargets(req,res){
  if(req.method!=="POST"){res.setHeader("Allow","POST");return json(res,405,{ok:false});}
  const secret=process.env.CRON_SECRET||"";
  const supplied=String(req.headers["x-cron-secret"]||req.headers.authorization||"").replace(/^Bearer\s+/i,"");
  if(!secret||supplied!==secret)return json(res,401,{ok:false,error:"Unauthorized"});
  const token=process.env.BOT_TOKEN||"",chat=process.env.PRIVATE_CHANNEL_ID||"",base=(process.env.SUPABASE_URL||"").replace(/\/$/,""),dbSecret=process.env.SUPABASE_SECRET_KEY||"";
  if(!token||!chat||!base||!dbSecret)return json(res,503,{ok:false,error:"Configuration missing"});
  const headers={apikey:dbSecret,...(dbSecret.startsWith("sb_secret_")?{}:{Authorization:"Bearer "+dbSecret}),"Content-Type":"application/json"};
  const q=await fetch(base+"/rest/v1/alpha_telegram_signals?status=in.(posted,target_1_hit)&strategy_version=eq.alpha_original&telegram_message_id=not.is.null&select=id,symbol,direction,timeframe,signal_time,entry,stop_loss,target_1,target_2,telegram_message_id,telegram_message_type,status,target_1_hit_at,last_checked_at",{headers});
  if(!q.ok)throw new Error("Could not load active signals");
  const rows=await q.json();let checked=0,updated=0,errors=0;
  for(const row of rows){
    try{
      if(row.status==="target_1_hit"&&row.target_2==null)continue;
      const symbol=String(row.symbol).replace("/","").toUpperCase(),start=Number(row.last_checked_at?Date.parse(row.last_checked_at):row.signal_time);
      const candles=await binance("/api/v3/klines?symbol="+encodeURIComponent(symbol)+"&interval=1m&startTime="+Math.max(0,start)+"&limit=1000");
      const completed=candles.filter(c=>Number(c[6])<Date.now());
      if(!completed.length)continue;
      const long=row.direction==="LONG",sl=Number(row.stop_loss),t1=Number(row.target_1),t2=row.target_2==null?null:Number(row.target_2);
      let hit=null,latestClose=Number(row.last_checked_at?Date.parse(row.last_checked_at):row.signal_time),firstHitAt=null,secondHitAt=null,stopHitAt=null;
      for(const candle of completed){
        const high=Number(candle[2]),low=Number(candle[3]),closeTime=Number(candle[6]);
        const stopHit=long?low<=sl:high>=sl;
        const firstHit=long?high>=t1:low<=t1;
        const secondHit=t2==null?false:(long?high>=t2:low<=t2);
        if(stopHit){hit="stop_loss_hit";stopHitAt=closeTime;latestClose=closeTime;break;}
        if((row.status==="posted"||row.status==="target_1_hit")&&firstHit&&!row.target_1_hit_at&&!firstHitAt)firstHitAt=closeTime;
        if(secondHit){hit="target_2_hit";secondHitAt=closeTime;latestClose=closeTime;break;}
        latestClose=closeTime;
      }
      if(!hit&&row.status==="posted"&&firstHitAt)hit="target_1_hit";
      const patch={last_checked_at:new Date(latestClose).toISOString()};
      if(firstHitAt)patch.target_1_hit_at=new Date(firstHitAt).toISOString();
      if(secondHitAt)patch.target_2_hit_at=new Date(secondHitAt).toISOString();
      if(stopHitAt)patch.stop_loss_hit_at=new Date(stopHitAt).toISOString();
      if(hit){
        const emoji=hit==="target_2_hit"?"🏆":hit==="target_1_hit"?"🎯":"🛑";
        const label=hit==="target_2_hit"?"TARGET 2 HIT":hit==="target_1_hit"?"TARGET 1 HIT":"STOP LOSS HIT";
        const text="⚡ <b>ALPHA STRATEGY</b>\n<b>"+emoji+" "+label+"</b>\n\n<b>"+row.symbol+"</b> · "+(long?"🟢 LONG / BUY":"🔴 SHORT / SELL")+"\n<b>Exchange:</b> Binance Spot\n<b>Timeframe:</b> "+row.timeframe+"\n<b>Entry:</b> "+fmt(row.entry)+"\n<b>Stop Loss:</b> "+fmt(sl)+"\n<b>T1 (1:2):</b> "+fmt(t1)+"\n<b>T2 (1:5):</b> "+(t2==null?"Not confirmed":fmt(t2))+"\n\n<b>Status:</b> "+emoji+" <b>"+label+"</b>\n<i>Target/stop checked against completed Binance 1-minute candles. Educational signal; manage risk.</i>";
        const chartCandles=completed.slice(-65),labels=chartCandles.map(c=>new Date(Number(c[0])).toISOString().slice(11,16)),ohlc=chartCandles.map(c=>({x:new Date(Number(c[0])).toISOString().slice(11,16),o:Number(c[1]),h:Number(c[2]),l:Number(c[3]),c:Number(c[4])})),volumes=chartCandles.map(c=>Number(c[5]||0)),level=v=>labels.map(()=>v);
        const targetForBox=t2==null?t1:t2;
        const positionAnnotations={
          positionProfit:{type:"box",yMin:long?Number(row.entry):targetForBox,yMax:long?targetForBox:Number(row.entry),backgroundColor:"rgba(16,185,129,0.18)",borderWidth:0},
          positionRisk:{type:"box",yMin:Math.min(Number(row.entry),sl),yMax:Math.max(Number(row.entry),sl),backgroundColor:"rgba(239,68,68,0.20)",borderWidth:0},
          entryLine:{type:"line",yMin:Number(row.entry),yMax:Number(row.entry),borderColor:"#facc15",borderWidth:2,borderDash:[6,4],label:{display:true,content:"ENTRY "+fmt(row.entry),color:"#111827",backgroundColor:"#facc15",position:"end"}},
          stopLine:{type:"line",yMin:sl,yMax:sl,borderColor:"#ef4444",borderWidth:2,label:{display:true,content:"STOP "+fmt(sl),color:"#ffffff",backgroundColor:"#dc2626",position:"end"}},
          target1Line:{type:"line",yMin:t1,yMax:t1,borderColor:"#22c55e",borderWidth:2,borderDash:[5,3],label:{display:true,content:"TARGET 1 "+fmt(t1),color:"#ffffff",backgroundColor:"#15803d",position:"end"}},
          ...(t2==null?[]:[{target2Line:{type:"line",yMin:t2,yMax:t2,borderColor:"#10b981",borderWidth:2,borderDash:[5,3],label:{display:true,content:"TARGET 2 "+fmt(t2),color:"#ffffff",backgroundColor:"#047857",position:"end"}}}].reduce((acc,x)=>Object.assign(acc,x),{}))
        };
        const closeLine=chartCandles.map(c=>Number(c[4]));
        const flat=v=>labels.map(()=>v);
        // Use a QuickChart-compatible line chart; avoid the financial/annotation plugins
        // that previously caused HTTP 400 responses on target updates.
        const chart={type:"line",data:{labels,datasets:[
          {label:row.symbol+" close",data:closeLine,borderColor:"#60a5fa",backgroundColor:"rgba(96,165,250,0.12)",borderWidth:2,pointRadius:0,tension:0.15},
          {label:"Entry",data:flat(Number(row.entry)),borderColor:"#facc15",borderDash:[6,4],borderWidth:2,pointRadius:0},
          {label:"Stop Loss",data:flat(sl),borderColor:"#ef4444",borderWidth:2,pointRadius:0},
          {label:"Target 1",data:flat(t1),borderColor:"#22c55e",borderDash:[5,3],borderWidth:2,pointRadius:0},
          ...(t2==null?[]:[{label:"Target 2",data:flat(t2),borderColor:"#10b981",borderDash:[5,3],borderWidth:2,pointRadius:0}])
        ]},options:{plugins:{legend:{display:true,labels:{color:"#e5e7eb"}},title:{display:true,text:row.symbol+" · "+row.direction+" · "+row.timeframe+" · "+label,color:"#f3f4f6",font:{size:18,weight:"bold"}}},scales:{x:{ticks:{color:"#9ca3af",maxTicksLimit:8},grid:{color:"rgba(148,163,184,0.12)"}},y:{position:"right",ticks:{color:"#d1d5db"},grid:{color:"rgba(148,163,184,0.15)"}}}}};
        try {
          const chartResponse=await fetch("https://quickchart.io/chart",{
            method:"POST",
            headers:{"Content-Type":"application/json",Accept:"image/png"},
            body:JSON.stringify({chart,width:1000,height:650,format:"png",version:"4",backgroundColor:"#201b27"})
          });
          if(!chartResponse.ok)throw new Error("QuickChart HTTP "+chartResponse.status);
          const imageType=chartResponse.headers.get("content-type")||"";
          if(!imageType.includes("image/"))throw new Error("QuickChart returned non-image content: "+imageType);
          const imageBytes=await chartResponse.arrayBuffer();
          const form=new FormData();
          form.append("chat_id",chat);
          form.append("caption",text);
          form.append("parse_mode","HTML");
          form.append("photo",new Blob([imageBytes],{type:"image/png"}),"alpha-target-update.png");
          const photoResponse=await fetch("https://api.telegram.org/bot"+token+"/sendPhoto",{method:"POST",body:form});
          const photoResult=await photoResponse.json();
          if(!photoResponse.ok||!photoResult.ok)throw new Error(photoResult.description||"Telegram sendPhoto failed");
        } catch(photoError) {
          console.error("Alpha target chart failed; sending text update fallback:",photoError.message);
          await telegram(token,"sendMessage",{chat_id:chat,text,parse_mode:"HTML",disable_web_page_preview:true});
        }
        patch.status=hit;
        updated++;
      }
      const saved=await fetch(base+"/rest/v1/alpha_telegram_signals?id=eq."+row.id,{method:"PATCH",headers:{...headers,Prefer:"return=minimal"},body:JSON.stringify(patch)});
      if(!saved.ok)throw new Error("Could not save signal monitor state");
      checked++;
    }catch(e){errors++;console.error("Alpha target monitor:",row.symbol,e.message);}
  }
  return json(res,200,{ok:errors===0,checked,updated,errors});
};
