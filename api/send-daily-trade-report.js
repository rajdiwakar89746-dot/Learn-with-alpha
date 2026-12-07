const json=(res,status,body)=>res.status(status).json(body);
const IST=330*60*1000,DAY=86400000;
const OWNER_ASSETS=['BTC/USDT','ETH/USDT','XRP/USDT','XAUT/USDT','PAXG/USDT'];
function session(now){
 const d=new Date(now+IST);
 const endToday=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate(),13,30,0,0);
 const end=now>=endToday?endToday:endToday-DAY;
 return {start:end-DAY,end};
}
function pdfEscape(s){return String(s).replace(/\\/g,'\\\\').replace(/\(/g,'\\(').replace(/\)/g,'\\)').replace(/[^\x20-\x7E]/g,'?');}
function makePdf(lines){
 const commands=['BT','/F1 11 Tf','48 790 Td','14 TL'];
 lines.forEach((line,i)=>{if(i)commands.push('T*');commands.push('('+pdfEscape(line)+') Tj');});
 commands.push('ET');
 const stream=commands.join('\n');
 const objects=[
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  '<< /Length '+Buffer.byteLength(stream,'ascii')+' >>\nstream\n'+stream+'\nendstream'
 ];
 let pdf='%PDF-1.4\n',offsets=[0];
 objects.forEach((obj,i)=>{offsets.push(Buffer.byteLength(pdf,'ascii'));pdf+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';});
 const xref=Buffer.byteLength(pdf,'ascii');
 pdf+='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n';
 for(let i=1;i<offsets.length;i++)pdf+=String(offsets[i]).padStart(10,'0')+' 00000 n \n';
 pdf+='trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF';
 return Buffer.from(pdf,'ascii');
}
async function telegram(token,method,payload){
 const r=await fetch('https://api.telegram.org/bot'+token+'/'+method,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
 const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.description||method+' failed');return d.result;
}
module.exports=async function sendDailyTradeReport(req,res){
 if(req.method!=='POST'&&req.method!=='GET'){res.setHeader('Allow','GET, POST');return json(res,405,{ok:false});}
 const cron=process.env.CRON_SECRET||'',supabase=(process.env.SUPABASE_URL||'').replace(/\/$/,''),dbSecret=process.env.SUPABASE_SECRET_KEY||'',bot=process.env.BOT_TOKEN||'';
 const supplied=String(req.headers['x-cron-secret']||req.headers.authorization||'').replace(/^Bearer\s+/i,'');
 if(!cron||supplied!==cron)return json(res,401,{ok:false,error:'Unauthorized'});
 if(!supabase||!dbSecret||!bot)return json(res,503,{ok:false,error:'Report service configuration missing'});
 const headers={apikey:dbSecret,...(dbSecret.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+dbSecret})};
 try{
  const now=Date.now(),{start,end}=session(now);
  const query='alpha_telegram_signals?select=symbol,direction,timeframe,signal_time,status,target_1_hit_at,target_2_hit_at,stop_loss_hit_at&signal_time=gte.'+start+'&signal_time=lt.'+end+'&order=signal_time.asc&limit=2000';
  const [signalsResponse,linksResponse]=await Promise.all([
   fetch(supabase+'/rest/v1/'+query,{headers}),
   fetch(supabase+'/rest/v1/alpha_telegram_user_links?select=telegram_user_id',{headers})
  ]);
  if(!signalsResponse.ok||!linksResponse.ok)throw new Error('Could not load report data');
  const signals=await signalsResponse.json(),links=await linksResponse.json();
  const grouped=Object.fromEntries(OWNER_ASSETS.map(a=>[a,{total:0,tp1:0,tp2:0,sl:0,open:0}]));
  for(const row of signals){
   const asset=String(row.symbol||'').toUpperCase();
   if(!grouped[asset])continue;
   const x=grouped[asset];x.total++;
   if(row.target_1_hit_at)x.tp1++;
   if(row.target_2_hit_at||row.status==='target_2_hit')x.tp2++;
   if(row.stop_loss_hit_at||row.status==='stop_loss_hit')x.sl++;
   if(['posted','target_1_hit'].includes(row.status))x.open++;
  }
  const total=Object.values(grouped).reduce((a,x)=>({total:a.total+x.total,tp1:a.tp1+x.tp1,tp2:a.tp2+x.tp2,sl:a.sl+x.sl,open:a.open+x.open}),{total:0,tp1:0,tp2:0,sl:0,open:0});
  const fmtDate=n=>new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'}).format(new Date(n));
  const lines=['LEARN WITH ALPHA - DAILY TRADE REPORT','Session: '+fmtDate(start)+' to '+fmtDate(end)+' IST','Generated: '+fmtDate(now)+' IST','','ASSET           TOTAL   TP1   TP2   SL   OPEN'];
  for(const a of OWNER_ASSETS){const x=grouped[a];lines.push(a.padEnd(15)+' '+String(x.total).padStart(5)+' '+String(x.tp1).padStart(5)+' '+String(x.tp2).padStart(5)+' '+String(x.sl).padStart(4)+' '+String(x.open).padStart(5));}
  lines.push('','TOTAL           '+String(total.total).padStart(5)+' '+String(total.tp1).padStart(5)+' '+String(total.tp2).padStart(5)+' '+String(total.sl).padStart(4)+' '+String(total.open).padStart(5),'','TP1 and TP2 count recorded target hits. Open includes posted signals and trades that reached TP1 but remain active.','Only direct BTC/USDT and ETH/USDT pairs are counted; wrapped tokens are excluded.','Gold symbols: XAUT/USDT and PAXG/USDT.','Educational analysis only. Always manage risk.');
  const file=makePdf(lines),sent=[];
  for(const link of links){
   const form=new FormData();
   form.append('chat_id',String(link.telegram_user_id));
   form.append('caption','Learn with Alpha daily trade report | '+fmtDate(start)+' - '+fmtDate(end)+' IST');
   form.append('document',new Blob([file],{type:'application/pdf'}),'alpha-daily-trade-report.pdf');
   const r=await fetch('https://api.telegram.org/bot'+bot+'/sendDocument',{method:'POST',body:form});
   const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.description||'Telegram report delivery failed');
   sent.push(String(link.telegram_user_id));
  }
  return json(res,200,{ok:true,timezone:'Asia/Kolkata',window_start:new Date(start).toISOString(),window_end:new Date(end).toISOString(),trades:total.total,linked_accounts:links.length,reports_sent:sent.length,assets:grouped});
 }catch(error){console.error('Alpha daily report delivery:',error.message);return json(res,500,{ok:false,error:'Could not send daily report'});}
};
