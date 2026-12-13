const {safeFetch,enforceRateLimit,getSupabaseUser,requireAAL2IfMFAEnrolled}=require('../lib/security');
const OWNER_EMAIL="rajdiwakar89746@gmail.com";
module.exports = async function rayChainState(req,res){
  res.setHeader('Cache-Control','no-store, max-age=0');
  if(req.method!=='GET'){res.setHeader('Allow','GET');return res.status(405).json({ok:false,error:'Method not allowed'});}
  let rate;
  try{rate=await enforceRateLimit(req,'ray-chain-state',30,60)}
  catch(_){return res.status(503).json({ok:false,error:'Security rate-limit service is temporarily unavailable'});}
  if(!rate.allowed){res.setHeader('Retry-After',String(rate.retryAfterSeconds));return res.status(429).json({ok:false,error:'Request limit reached'});}
  const base=(process.env.SUPABASE_URL||'').replace(/\/$/,'');
  const secret=process.env.SUPABASE_SECRET_KEY||'';
  const token=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
  if(!base||!secret)return res.status(503).json({ok:false,error:'Database configuration missing'});
  if(!token)return res.status(401).json({ok:false,error:'Sign in required'});
  try{
    const user=await getSupabaseUser(token);
    if(!user)return res.status(401).json({ok:false,error:'Sign in required'});
    if(String(user.email||'').toLowerCase()!==OWNER_EMAIL)return res.status(403).json({ok:false,error:'Owner access only'});
    const publishable=process.env.SUPABASE_ANON_KEY||'';
    if(!(await requireAAL2IfMFAEnrolled(token,base,publishable)))return res.status(403).json({ok:false,error:'Complete the MFA challenge to access owner data'});
    const headers={apikey:secret,...(secret.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+secret})};
    const response=await safeFetch(base+'/rest/v1/alpha_consumed_ray_chains?select=ray_chain_key,symbol&order=created_at.desc&limit=5000',{headers});
    if(!response.ok)throw new Error('Database read failed');
    const rows=await response.json();
    return res.status(200).json({ok:true,consumed:rows.map(row=>({key:row.ray_chain_key,symbol:row.symbol})),count:rows.length});
  }catch(_){
    console.error('Ray chain state read failed.');
    return res.status(502).json({ok:false,error:'Ray chain state unavailable'});
  }
};
