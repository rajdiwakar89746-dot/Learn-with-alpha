const crypto=require('crypto');
const json=(res,status,body)=>res.status(status).json(body);
module.exports=async function telegramWebhook(req,res){
  if(req.method!=='POST'){res.setHeader('Allow','POST');return json(res,405,{ok:false});}
  const botToken=process.env.BOT_TOKEN||'';
  const channelId=process.env.PRIVATE_CHANNEL_ID||'';
  const secretToken=process.env.TELEGRAM_WEBHOOK_SECRET||(botToken.includes(':')?botToken.split(':')[1]:botToken);
  if(!botToken||!channelId||!secretToken||req.headers['x-telegram-bot-api-secret-token']!==secretToken)return json(res,401,{ok:false});
  const update=req.body||{};
  const base=(process.env.SUPABASE_URL||'').replace(/\/$/,'');
  const secret=process.env.SUPABASE_SECRET_KEY||'';
  if(!base||!secret)return json(res,503,{ok:false});
  const headers={apikey:secret,...(secret.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+secret}),'Content-Type':'application/json'};
  const message=update.message;
  const command=String(message?.text||'').trim().match(/^\/start(?:@\w+)?\s+([A-Za-z0-9_-]{20,100})$/);
  if(command&&message?.chat?.type==='private'&&message.from?.id){
    const hash=crypto.createHash('sha256').update(command[1]).digest('hex');
    const lookup=await fetch(base+'/rest/v1/alpha_telegram_link_tokens?token_hash=eq.'+hash+'&consumed_at=is.null&expires_at=gt.'+encodeURIComponent(new Date().toISOString())+'&select=id,user_id',{headers});
    if(!lookup.ok)return json(res,500,{ok:false});
    const tokens=await lookup.json();
    if(!tokens.length){
      await fetch('https://api.telegram.org/bot'+botToken+'/sendMessage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:message.chat.id,text:'Link code invalid or expired. Generate a new link from your Learn with Alpha account.'})});
      return json(res,200,{ok:true,linked:false});
    }
    const link=tokens[0];
    const consumed=await fetch(base+'/rest/v1/alpha_telegram_link_tokens?id=eq.'+link.id+'&consumed_at=is.null',{method:'PATCH',headers:{...headers,Prefer:'return=representation'},body:JSON.stringify({consumed_at:new Date().toISOString()})});
    if(!consumed.ok||!(await consumed.json()).length)return json(res,409,{ok:false,error:'Link code already used'});
    const saved=await fetch(base+'/rest/v1/alpha_telegram_user_links?on_conflict=user_id',{method:'POST',headers:{...headers,Prefer:'resolution=merge-duplicates,return=minimal'},body:JSON.stringify({user_id:link.user_id,telegram_user_id:String(message.from.id),telegram_username:message.from.username||null,linked_at:new Date().toISOString(),updated_at:new Date().toISOString()})});
    if(!saved.ok)return json(res,500,{ok:false,error:'Could not save Telegram link'});
    await fetch('https://api.telegram.org/bot'+botToken+'/sendMessage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:message.chat.id,text:'✅ Learn with Alpha personal alerts are now linked. You will receive confirmed BTC, ETH, XRP and Gold signals here.'})});
    return json(res,200,{ok:true,linked:true});
  }
  const member=update.chat_member;
  if(!member||String(member.chat?.id)!==String(channelId))return json(res,200,{ok:true,ignored:true});
  const inviteLink=member.invite_link?.invite_link,telegramUser=member.new_chat_member?.user,status=member.new_chat_member?.status;
  if(!inviteLink||!telegramUser?.id)return json(res,200,{ok:true,ignored:true});
  const query='alpha_telegram_memberships?invite_link=eq.'+encodeURIComponent(inviteLink);
  const lookup=await fetch(base+'/rest/v1/'+query,{headers});
  if(!lookup.ok)return json(res,500,{ok:false});
  const rows=await lookup.json();
  if(!rows.length)return json(res,200,{ok:true,unmatched:true});
  const joined=['member','administrator','creator'].includes(status);
  const patch=await fetch(base+'/rest/v1/'+query,{method:'PATCH',headers:{...headers,Prefer:'return=minimal'},body:JSON.stringify({telegram_user_id:String(telegramUser.id),telegram_username:telegramUser.username||null,status:joined?'joined':'invited',joined_at:joined?new Date().toISOString():null,updated_at:new Date().toISOString()})});
  if(!patch.ok)return json(res,500,{ok:false});
  return json(res,200,{ok:true,linked:true});
};
