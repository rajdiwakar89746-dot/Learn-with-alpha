const crypto=require('crypto');
const json=(res,status,body)=>res.status(status).json(body);
const OWNER_EMAIL='rajdiwakar89746@gmail.com';
const PUBLISHABLE='sb_publishable_3kw2YZfBZ41KmopL-HH0qA_-Y50M4rL';
const IST=330*60*1000,DAY=86400000;
function session(now){const d=new Date(now+IST),today=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate(),13,30);const end=now>=today?today:today-DAY;return {start:end-DAY,end};}
function pdfEscape(s){return String(s).replace(/\\/g,'\\\\').replace(/\(/g,'\\(').replace(/\)/g,'\\)').replace(/[^\x20-\x7E]/g,'?');}
function makePdf(lines){
 const commands=['BT','/F1 11 Tf','48 790 Td','14 TL'];lines.forEach((line,i)=>{if(i)commands.push('T*');commands.push('('+pdfEscape(line)+') Tj');});commands.push('ET');
 const stream=commands.join('\n'),objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+Buffer.byteLength(stream,'ascii')+' >>\nstream\n'+stream+'\nendstream'];
 let pdf='%PDF-1.4\n',offsets=[0];objects.forEach((o,i)=>{offsets.push(Buffer.byteLength(pdf,'ascii'));pdf+=(i+1)+' 0 obj\n'+o+'\nendobj\n';});const xref=Buffer.byteLength(pdf,'ascii');pdf+='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n';for(let i=1;i<offsets.length;i++)pdf+=String(offsets[i]).padStart(10,'0')+' 00000 n \n';pdf+='trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF';return Buffer.from(pdf,'ascii');
}
function dbHeaders(secret){return {apikey:secret,...(secret.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+secret}),'Content-Type':'application/json'};}
async function createLink(req,res,base,secret,botToken,user){
 const botResponse=await fetch('https://api.telegram.org/bot'+botToken+'/getMe'),botData=await botResponse.json();
 if(!botResponse.ok||!botData.ok||!botData.result?.username)return json(res,503,{ok:false,error:'Could not resolve Telegram bot'});
 const host=String(req.headers['x-forwarded-host']||req.headers.host||'').split(':')[0];
 if(host!=='learn-with-alpha.vercel.app')return json(res,409,{ok:false,error:'Personal Telegram linking can be activated after this feature is deployed to the main website.'});
 const webhookSecret=process.env.TELEGRAM_WEBHOOK_SECRET||(botToken.includes(':')?botToken.split(':')[1]:botToken);
 const webhook=await fetch('https://api.telegram.org/bot'+botToken+'/setWebhook',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:'https://learn-with-alpha.vercel.app/api/telegram-webhook',secret_token:webhookSecret,allowed_updates:['message','chat_member'],drop_pending_updates:false})});
 const webhookResult=await webhook.json();if(!webhook.ok||!webhookResult.ok)return json(res,503,{ok:false,error:'Could not activate Telegram bot updates'});
 const oneTime=crypto.randomBytes(24).toString('base64url'),hash=crypto.createHash('sha256').update(oneTime).digest('hex'),headers={...dbHeaders(secret),Prefer:'return=minimal'};
 const saved=await fetch(base+'/rest/v1/alpha_telegram_link_tokens',{method:'POST',headers,body:JSON.stringify({user_id:user.id,token_hash:hash,expires_at:new Date(Date.now()+600000).toISOString()})});
 if(!saved.ok)return json(res,500,{ok:false,error:'Could not create a secure linking code'});
 return json(res,200,{ok:true,expires_in_seconds:600,bot_username:botData.result.username,deep_link:'https://t.me/'+botData.result.username+'?start='+oneTime});
}
async function sendReport(res,base,secret,bot){
 const headers=dbHeaders(secret),now=Date.now(),{start,end}=session(now),assets=['BTC/USDT','ETH/USDT','XRP/USDT','XAUT/USDT','PAXG/USDT'];
 const query='alpha_telegram_signals?select=symbol,direction,timeframe,signal_time,status,target_1_hit_at,target_2_hit_at,stop_loss_hit_at&signal_time=gte.'+start+'&signal_time=lt.'+end+'&order=signal_time.asc&limit=2000';
 const [sr,lr]=await Promise.all([fetch(base+'/rest/v1/'+query,{headers}),fetch(base+'/rest/v1/alpha_telegram_user_links?select=telegram_user_id',{headers})]);
 if(!sr.ok||!lr.ok)throw new Error('Could not load report data');
 const signals=await sr.json(),links=await lr.json(),grouped=Object.fromEntries(assets.map(a=>[a,{total:0,tp1:0,tp2:0,sl:0,open:0}]));
 for(const row of signals){const a=String(row.symbol||'').toUpperCase();if(!grouped[a])continue;const x=grouped[a];x.total++;if(row.target_1_hit_at)x.tp1++;if(row.target_2_hit_at||row.status==='target_2_hit')x.tp2++;if(row.stop_loss_hit_at||row.status==='stop_loss_hit')x.sl++;if(['posted','target_1_hit'].includes(row.status))x.open++;}
 const total=Object.values(grouped).reduce((a,x)=>({total:a.total+x.total,tp1:a.tp1+x.tp1,tp2:a.tp2+x.tp2,sl:a.sl+x.sl,open:a.open+x.open}),{total:0,tp1:0,tp2:0,sl:0,open:0});
 const fmt=n=>new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'}).format(new Date(n));
 const lines=['LEARN WITH ALPHA - DAILY TRADE REPORT','Session: '+fmt(start)+' to '+fmt(end)+' IST','Generated: '+fmt(now)+' IST','','ASSET           TOTAL   TP1   TP2   SL   OPEN'];
 for(const a of assets){const x=grouped[a];lines.push(a.padEnd(15)+' '+String(x.total).padStart(5)+' '+String(x.tp1).padStart(5)+' '+String(x.tp2).padStart(5)+' '+String(x.sl).padStart(4)+' '+String(x.open).padStart(5));}
 lines.push('','TOTAL           '+String(total.total).padStart(5)+' '+String(total.tp1).padStart(5)+' '+String(total.tp2).padStart(5)+' '+String(total.sl).padStart(4)+' '+String(total.open).padStart(5),'','TP1 and TP2 count recorded target hits. Open includes posted signals and trades that reached TP1 but remain active.','Wrapped tokens are excluded. Gold symbols: XAUT/USDT and PAXG/USDT.','Educational analysis only. Always manage risk.');
 const file=makePdf(lines);let sent=0;
 for(const link of links){const form=new FormData();form.append('chat_id',String(link.telegram_user_id));form.append('caption','Learn with Alpha daily report | '+fmt(start)+' - '+fmt(end)+' IST');form.append('document',new Blob([file],{type:'application/pdf'}),'alpha-daily-trade-report.pdf');const r=await fetch('https://api.telegram.org/bot'+bot+'/sendDocument',{method:'POST',body:form});const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.description||'Telegram report delivery failed');sent++;}
 return json(res,200,{ok:true,timezone:'Asia/Kolkata',window_start:new Date(start).toISOString(),window_end:new Date(end).toISOString(),trades:total.total,linked_accounts:links.length,reports_sent:sent,assets:grouped});
}
module.exports=async function dailyTradeReport(req,res){
 res.setHeader('Cache-Control','no-store');
 const base=(process.env.SUPABASE_URL||'').replace(/\/$/,''),secret=process.env.SUPABASE_SECRET_KEY||'',bot=process.env.BOT_TOKEN||'';
 if(!base||!secret)return json(res,503,{ok:false,error:'Report service is not configured'});
 try{
  if(req.method==='POST'){
   const auth=String(req.headers.authorization||''),access=auth.replace(/^Bearer\s+/i,'');
   if(!access||!bot)return json(res,503,{ok:false,error:'Sign in and Telegram bot configuration are required'});
   const identity=await fetch(base+'/auth/v1/user',{headers:{apikey:PUBLISHABLE,Authorization:'Bearer '+access}});
   if(!identity.ok)return json(res,401,{ok:false,error:'Sign in required'});
   const user=await identity.json();if(String(user.email||'').toLowerCase()!==OWNER_EMAIL)return json(res,403,{ok:false,error:'Owner access only'});
   return await createLink(req,res,base,secret,bot,user);
  }
  if(req.method!=='GET'){res.setHeader('Allow','GET, POST');return json(res,405,{ok:false});}
  const cron=process.env.CRON_SECRET||'',supplied=String(req.headers['x-cron-secret']||req.headers.authorization||'').replace(/^Bearer\s+/i,'');
  if(cron&&supplied===cron){if(!bot)return json(res,503,{ok:false,error:'Telegram bot is not configured'});return await sendReport(res,base,secret,bot);}
  const auth=String(req.headers.authorization||''),access=auth.replace(/^Bearer\s+/i,'');
  if(!access)return json(res,503,{ok:false,error:'Report service is not configured'});
  const identity=await fetch(base+'/auth/v1/user',{headers:{apikey:PUBLISHABLE,Authorization:'Bearer '+access}});
  if(!identity.ok)return json(res,401,{ok:false,error:'Sign in required'});
  const user=await identity.json();if(String(user.email||'').toLowerCase()!==OWNER_EMAIL)return json(res,403,{ok:false,error:'Owner access only'});
  const rowsResponse=await fetch(base+'/rest/v1/alpha_telegram_signals?select=id,symbol,direction,timeframe,signal_time,status,target_1_hit_at,target_2_hit_at,stop_loss_hit_at&order=signal_time.desc&limit=2000',{headers:dbHeaders(secret)});
  if(!rowsResponse.ok)throw new Error('Could not read signal history');
  const rows=await rowsResponse.json(),now=Date.now(),{start,end}=session(now),inWindow=v=>{const n=Number(v);return Number.isFinite(n)&&n>=start&&n<end;},inTime=v=>{if(!v)return false;const n=Date.parse(v);return Number.isFinite(n)&&n>=start&&n<end;},issued=rows.filter(r=>inWindow(r.signal_time));
  return json(res,200,{ok:true,timezone:'Asia/Kolkata',window_start:new Date(start).toISOString(),window_end:new Date(end).toISOString(),generated_at:new Date(now).toISOString(),total_trades:issued.length,tp1_hits:rows.filter(r=>inTime(r.target_1_hit_at)).length,tp2_hits:rows.filter(r=>inTime(r.target_2_hit_at)).length,sl_hits:rows.filter(r=>inTime(r.stop_loss_hit_at)).length,live_trades:issued.filter(r=>['posted','target_1_hit'].includes(r.status)).length});
 }catch(error){console.error('Alpha daily trade report:',error.message);return json(res,500,{ok:false,error:'Could not generate daily trade report'});}
};
