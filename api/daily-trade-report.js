const {safeFetch,enforceRateLimit,requireAAL2IfMFAEnrolled}=require('../lib/security');
const json=(res,status,body)=>res.status(status).json(body);
const OWNER_EMAIL="rajdiwakar89746@gmail.com";
const IST_OFFSET=330*60*1000;
const DAY=24*60*60*1000;
function latestClosedSession(now){
  const ist=new Date(now+IST_OFFSET);
  const todaySixUtc=Date.UTC(ist.getUTCFullYear(),ist.getUTCMonth(),ist.getUTCDate(),18,0,0,0)-IST_OFFSET;
  const end=now>=todaySixUtc?todaySixUtc:todaySixUtc-DAY;
  return {start:end-DAY,end};
}
module.exports=async function dailyTradeReport(req,res){
  res.setHeader("Cache-Control","no-store");
  if(req.method!=="GET"){res.setHeader("Allow","GET");return json(res,405,{ok:false,error:"Method not allowed"});}
  const base=(process.env.SUPABASE_URL||"").replace(/\/$/,"");
  const secret=process.env.SUPABASE_SECRET_KEY||"";
  const publishable="sb_publishable_3kw2YZfBZ41KmopL-HH0qA_-Y50M4rL";
  const auth=String(req.headers.authorization||"");
  const token=auth.replace(/^Bearer\s+/i,"");
  if(!token)return json(res,401,{ok:false,error:"Sign in required"});
  if(!base||!secret||!publishable)return json(res,503,{ok:false,error:"Report service is not configured"});
  try{
    const identity=await safeFetch(base+"/auth/v1/user",{headers:{apikey:publishable,Authorization:"Bearer "+token}});
    if(!identity.ok)return json(res,401,{ok:false,error:"Sign in required"});
    const user=await identity.json();
    if(String(user.email||"").toLowerCase()!==OWNER_EMAIL)return json(res,403,{ok:false,error:"Owner access only"});
    if(!(await requireAAL2IfMFAEnrolled(token,base,publishable)))return json(res,403,{ok:false,error:"Complete the MFA challenge to access owner reports."});
    const rate=await enforceRateLimit(req,"daily-trade-report",30,60);
    if(!rate.allowed){res.setHeader("Retry-After",String(rate.retryAfterSeconds));return json(res,429,{ok:false,error:"Request limit reached. Please wait and try again"});}

    const headers={apikey:secret,...(secret.startsWith("sb_secret_")?{}:{Authorization:"Bearer "+secret})};
    const response=await safeFetch(base+"/rest/v1/alpha_telegram_signals?select=id,symbol,direction,timeframe,signal_time,status,target_1_hit_at,target_2_hit_at,stop_loss_hit_at&strategy_version=eq.alpha_current&order=signal_time.desc&limit=2000",{headers});
    if(!response.ok)throw new Error("Could not read signal history");
    const rows=await response.json();
    const now=Date.now(),{start,end}=latestClosedSession(now);
    const inWindow=(v)=>{const n=Number(v);return Number.isFinite(n)&&n>=start&&n<end;};
    const inTimestampWindow=(v)=>{if(!v)return false;const n=Date.parse(v);return Number.isFinite(n)&&n>=start&&n<end;};
    const issued=rows.filter(r=>inWindow(r.signal_time));
    const t1=rows.filter(r=>inTimestampWindow(r.target_1_hit_at));
    const t2=rows.filter(r=>inTimestampWindow(r.target_2_hit_at));
    const sl=rows.filter(r=>inTimestampWindow(r.stop_loss_hit_at));
    const live=rows.filter(r=>["posted","target_1_hit"].includes(r.status)).length;
    return json(res,200,{ok:true,timezone:"Asia/Kolkata",window_start:new Date(start).toISOString(),window_end:new Date(end).toISOString(),generated_at:new Date(now).toISOString(),total_trades:issued.length,tp1_hits:t1.length,tp2_hits:t2.length,sl_hits:sl.length,live_trades:live});
  }catch(error){
    console.error("Alpha daily trade report failed:", error?.message || String(error));
    return json(res,500,{ok:false,error:"Could not generate daily trade report"});
  }
};
