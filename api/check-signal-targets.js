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
  const q=await fetch(base+"/rest/v1/alpha_telegram_signals?status=in.(posted,target_1_hit)&telegram_message_id=not.is.null&select=id,symbol,direction,timeframe,signal_time,entry,stop_loss,target_1,target_2,telegram_message_id,telegram_message_type,status,last_checked_at",{headers});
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
      let hit=null,latestClose=Number(row.last_checked_at?Date.parse(row.last_checked_at):row.signal_time);
      for(const c of completed){
        const high=Number(c[2]),low=Number(c[3]),closeTime=Number(c[6]);
        const stopHit=long?low<=sl:high>=sl;
        const firstHit=long?high>=t1:low<=t1;
        const secondHit=t2==null?false:(long?high>=t2:low<=t2);
        if(row.status==="posted"&&stopHit){hit="stop_loss_hit";latestClose=closeTime;break;}
        if(row.status==="posted"&&firstHit){
          hit=secondHit?"target_2_hit":"target_1_hit";latestClose=closeTime;
          if(secondHit)break;
        }else if(row.status==="target_1_hit"&&stopHit){hit="stop_loss_hit";latestClose=closeTime;break;}
        else if(row.status==="target_1_hit"&&secondHit){hit="target_2_hit";latestClose=closeTime;break;}
        latestClose=closeTime;
      }
      const patch={last_checked_at:new Date(latestClose).toISOString()};
      if(hit){
        const emoji=hit==="target_2_hit"?"🏆":hit==="target_1_hit"?"🎯":"🛑";
        const label=hit==="target_2_hit"?"TARGET 2 HIT":hit==="target_1_hit"?"TARGET 1 HIT":"STOP LOSS HIT";
        const text="⚡ <b>LEARN WITH ALPHA · "+emoji+" "+label+"</b>\n\n<b>"+row.symbol+"</b> · "+(long?"🟢 LONG / BUY":"🔴 SHORT / SELL")+"\n<b>Exchange:</b> Binance Spot\n<b>Timeframe:</b> "+row.timeframe+"\n<b>Entry:</b> "+fmt(row.entry)+"\n<b>Stop Loss:</b> "+fmt(sl)+"\n<b>T1 (1:2):</b> "+fmt(t1)+"\n<b>T2 (1:5):</b> "+(t2==null?"Not confirmed":fmt(t2))+"\n\n<b>Status:</b> "+emoji+" <b>"+label+"</b>\n<i>Target/stop checked against completed Binance 1-minute candles. Educational signal; manage risk.</i>";
        const method=row.telegram_message_type==="photo"?"editMessageCaption":"editMessageText";
        const payload={chat_id:chat,message_id:row.telegram_message_id,parse_mode:"HTML",...(method==="editMessageCaption"?{caption:text}:{text})};
        await telegram(token,method,payload);
        patch.status=hit;
        patch[hit+"_at"]=new Date(latestClose).toISOString();
        updated++;
      }
      const saved=await fetch(base+"/rest/v1/alpha_telegram_signals?id=eq."+row.id,{method:"PATCH",headers:{...headers,Prefer:"return=minimal"},body:JSON.stringify(patch)});
      if(!saved.ok)throw new Error("Could not save signal monitor state");
      checked++;
    }catch(e){errors++;console.error("Alpha target monitor:",row.symbol,e.message);}
  }
  return json(res,200,{ok:errors===0,checked,updated,errors});
};
