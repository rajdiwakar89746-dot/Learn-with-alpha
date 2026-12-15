const crypto=require("crypto");
const net=require("net");
const ALLOWED_HOSTS=new Set(["api.openai.com","api.elevenlabs.io","generativelanguage.googleapis.com","api.razorpay.com"]);
function supabaseHost(){try{const u=new URL(process.env.SUPABASE_URL||"");return u.protocol==="https:"?u.hostname.toLowerCase():""}catch{return ""}}
function safeFetch(input,init={}){
 const url=new URL(typeof input==="string"?input:input.url),host=url.hostname.toLowerCase(),trustedSupabase=supabaseHost()&&host===supabaseHost();
 if(url.protocol!=="https:"||url.username||url.password||(url.port&&url.port!=="443")||!(ALLOWED_HOSTS.has(host)||trustedSupabase))throw new Error("Outbound URL blocked by security allowlist");
 return fetch(url.toString(),{...init,redirect:"manual"}).then(r=>{if(r.status>=300&&r.status<400)throw new Error("Outbound redirect blocked");return r});
}
function requireSameOrigin(req,res){
 const origin=req.headers.origin,host=String(req.headers.host||"").toLowerCase(),site=String(req.headers["sec-fetch-site"]||"").toLowerCase();
 if(!origin||!host||site==="cross-site"){res.status(403).json({error:"Same-origin request required."});return false}
 try{const parsed=new URL(origin),local=["localhost","127.0.0.1"].includes(parsed.hostname);if((!local&&parsed.protocol!=="https:")||parsed.host.toLowerCase()!==host){res.status(403).json({error:"Cross-origin request blocked."});return false}}
 catch(_){res.status(403).json({error:"Invalid request origin."});return false}
 return true;
}
async function enforceRateLimit(req,route,limit,windowSeconds=60){
 const base=(process.env.SUPABASE_URL||"").replace(/\/$/,""),secret=process.env.SUPABASE_SECRET_KEY||"";
 if(!base||!secret)throw new Error("Rate-limit service is not configured");
 // Vercel supplies a trusted client-IP header and overwrites x-forwarded-for.
 // Prefer x-vercel-forwarded-for when an upstream proxy may be present.
 const forwarded=String(req.headers["x-vercel-forwarded-for"]||req.headers["x-forwarded-for"]||"").split(",")[0].trim();
 const realIp=String(req.headers["x-real-ip"]||"").split(",")[0].trim();
 const socketIp=String(req.socket?.remoteAddress||"").trim();
 const ip=[forwarded,realIp,socketIp].find(value=>value&&net.isIP(value));
 if(!ip)throw new Error("Trusted client IP is unavailable; rate limit denied closed.");
 const keyHash=crypto.createHash("sha256").update(route+"|"+ip).digest("hex");
 const response=await safeFetch(base+"/rest/v1/rpc/consume_api_rate_limit",{
  method:"POST",
  headers:{apikey:secret,...(secret.startsWith("sb_secret_")?{}:{Authorization:"Bearer "+secret}),"Content-Type":"application/json"},
  body:JSON.stringify({p_key_hash:keyHash,p_limit:limit,p_window_seconds:windowSeconds})
 });
 if(!response.ok)throw new Error("Rate-limit check failed");
 const data=await response.json(),row=Array.isArray(data)?data[0]:data;
 if(!row||typeof row.allowed!=="boolean")throw new Error("Invalid rate-limit response");
 return {allowed:row.allowed,retryAfterSeconds:Number(row.retry_after_seconds)||windowSeconds};
}

async function requireAAL2IfMFAEnrolled(token,base,apiKey){
 const response=await safeFetch(base.replace(/\/$/,"")+"/auth/v1/factors",{headers:{apikey:apiKey,Authorization:"Bearer "+token}});
 if(!response.ok)throw new Error("Could not verify MFA enrollment");
 const data=await response.json();
 const factors=[...(data.totp||[]),...(data.phone||[])].filter(f=>f.status==="verified");
 if(!factors.length)return true;
 try{
  const payload=JSON.parse(Buffer.from(String(token).split(".")[1],"base64url").toString("utf8"));
  return payload.aal==="aal2";
 }catch(_){return false;}
}

async function getSupabaseUser(token){
 const base=(process.env.SUPABASE_URL||"").replace(/\/$/,""),apiKey=process.env.SUPABASE_ANON_KEY||"";
 if(!base||!apiKey||!token)return null;
 const response=await safeFetch(base+"/auth/v1/user",{headers:{apikey:apiKey,Authorization:"Bearer "+token}});
 if(!response.ok)return null;
 return response.json();
}
module.exports={safeFetch,requireSameOrigin,enforceRateLimit,requireAAL2IfMFAEnrolled,getSupabaseUser};
