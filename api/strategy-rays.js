const {safeFetch,requireSameOrigin,enforceRateLimit,requireAAL2IfMFAEnrolled}=require('../lib/security');
// Shared manual Ray configuration. Public reads are limited to the active Ray JSON;
// writes require a valid Supabase session belonging to the site owner.
const SUPABASE_URL="https://ipfovjhslrquheuyabsg.supabase.co";
const OWNER_EMAIL="rajdiwakar89746@gmail.com";
function send(res,status,body){return res.status(status).json(body);}
async function db(path,init={}) {
 const key=process.env.SUPABASE_SECRET_KEY;
 if(!key)throw new Error("Supabase server key is not configured");
 const r=await safeFetch(SUPABASE_URL+"/rest/v1/"+path,{...init,headers:{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json",...(init.headers||{})}});
 const body=await r.json().catch(()=>null);
 if(!r.ok)throw new Error(body?.message||"Supabase request failed ("+r.status+")");
 return body;
}
module.exports=async function handler(req,res){
 res.setHeader("Cache-Control","no-store");
 if(req.method==="GET"){
  try{const rows=await db("site_settings?setting_key=eq.alpha_ray_config&select=setting_value");return send(res,200,{ok:true,config:rows?.[0]?.setting_value||{}});}
  catch(e){return send(res,500,{ok:false,error:e.message});}
 }
 if(req.method!=="PUT")return send(res,405,{ok:false,error:"Method not allowed"});
 if(!requireSameOrigin(req,res))return;
 let rate;try{rate=await enforceRateLimit(req,"strategy-rays",12,60)}catch(_){return send(res,503,{ok:false,error:"Security rate-limit service is temporarily unavailable"})}
 if(!rate.allowed){res.setHeader("Retry-After",String(rate.retryAfterSeconds));return send(res,429,{ok:false,error:"Request limit reached. Please wait and try again"})}
 try{
  const token=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"");
  if(!token)return send(res,401,{ok:false,error:"Login required"});
  const who=await safeFetch(SUPABASE_URL+"/auth/v1/user",{headers:{apikey:process.env.SUPABASE_SECRET_KEY,Authorization:"Bearer "+token}});
  const user=await who.json().catch(()=>null);
  if(!who.ok||user?.email?.toLowerCase()!==OWNER_EMAIL)return send(res,403,{ok:false,error:"Owner access required"});
  if(!(await requireAAL2IfMFAEnrolled(token,SUPABASE_URL,process.env.SUPABASE_ANON_KEY)))return send(res,403,{ok:false,error:"Complete the MFA challenge to manage owner settings"});
  const c=req.body;
  if(!c||typeof c!=="object"||!Array.isArray(c.monthly)||!Array.isArray(c.weekly)||!Array.isArray(c.daily)||c.monthly.length!==2||c.weekly.length!==2||c.daily.length!==2||!/^([A-Z0-9]{2,20})USDT$/.test(c.symbol||""))return send(res,400,{ok:false,error:"Complete M1-M2, W1-W2 and D1-D2 points are required"});
  const valid=p=>p&&Number.isFinite(Number(p.time))&&Number.isFinite(Number(p.price))&&Number(p.price)>0;
  if(![...c.monthly,...c.weekly,...c.daily].every(valid))return send(res,400,{ok:false,error:"Ray points contain invalid time or price"});
  const same=(a,b)=>Number(a.time)===Number(b.time)&&Math.abs(Number(a.price)-Number(b.price))<1e-8;
  if(!same(c.monthly[1],c.weekly[0])||!same(c.weekly[1],c.daily[0]))return send(res,400,{ok:false,error:"Ray chain mismatch: W1 must equal M2 and D1 must equal W2"});
  if(Number(c.monthly[1].time)<=Number(c.monthly[0].time)||Number(c.weekly[1].time)<=Number(c.weekly[0].time)||Number(c.daily[1].time)<=Number(c.daily[0].time))return send(res,400,{ok:false,error:"Ray endpoints must be later than their start points"});
  const rows=await db("site_settings?setting_key=eq.alpha_ray_config&select=setting_value");
  const previous=rows?.[0]?.setting_value||{},symbols={...(previous.symbols||{})};
  const config={...c,symbol:c.symbol.toUpperCase(),updatedAt:new Date().toISOString(),active:true};
  symbols[config.symbol]=config;
  const stored={symbols,updatedAt:new Date().toISOString()};
  await db("site_settings?on_conflict=setting_key",{method:"POST",headers:{Prefer:"resolution=merge-duplicates,return=minimal"},body:JSON.stringify({setting_key:"alpha_ray_config",setting_value:stored})});
  return send(res,200,{ok:true,config});
 }catch(_){return send(res,500,{ok:false,error:"Could not save Ray configuration"});}
};
