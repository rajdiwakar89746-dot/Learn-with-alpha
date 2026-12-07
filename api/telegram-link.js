const crypto = require('crypto');
const json=(res,status,body)=>res.status(status).json(body);
const OWNER_EMAIL='rajdiwakar89746@gmail.com';
const PUBLISHABLE='sb_publishable_3kw2YZfBZ41KmopL-HH0qA_-Y50M4rL';
module.exports=async function telegramLink(req,res){
  res.setHeader('Cache-Control','no-store');
  if(req.method!=='POST'){res.setHeader('Allow','POST');return json(res,405,{ok:false});}
  const base=(process.env.SUPABASE_URL||'').replace(/\/$/,'');
  const secret=process.env.SUPABASE_SECRET_KEY||'';
  const token=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
  if(!base||!secret||!token)return json(res,503,{ok:false,error:'Link service is not configured'});
  const identity=await fetch(base+'/auth/v1/user',{headers:{apikey:PUBLISHABLE,Authorization:'Bearer '+token}});
  if(!identity.ok)return json(res,401,{ok:false,error:'Please sign in first'});
  const user=await identity.json();
  if(String(user.email||'').toLowerCase()!==OWNER_EMAIL)return json(res,403,{ok:false,error:'Owner access only'});
  const botToken=process.env.BOT_TOKEN||'';
  if(!botToken)return json(res,503,{ok:false,error:'Telegram bot is not configured'});
  const botResponse=await fetch('https://api.telegram.org/bot'+botToken+'/getMe');
  const botData=await botResponse.json();
  if(!botResponse.ok||!botData.ok||!botData.result?.username)return json(res,503,{ok:false,error:'Could not resolve Telegram bot'});
  const oneTime=crypto.randomBytes(24).toString('base64url');
  const hash=crypto.createHash('sha256').update(oneTime).digest('hex');
  const headers={apikey:secret,...(secret.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+secret}),'Content-Type':'application/json',Prefer:'return=minimal'};
  const saved=await fetch(base+'/rest/v1/alpha_telegram_link_tokens',{method:'POST',headers,body:JSON.stringify({user_id:user.id,token_hash:hash,expires_at:new Date(Date.now()+10*60*1000).toISOString()})});
  if(!saved.ok)return json(res,500,{ok:false,error:'Could not create a secure linking code'});
  return json(res,200,{ok:true,expires_in_seconds:600,bot_username:botData.result.username,deep_link:'https://t.me/'+botData.result.username+'?start='+oneTime});
};
