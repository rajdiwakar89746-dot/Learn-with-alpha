module.exports = async function rayChainState(req,res){
  res.setHeader('Cache-Control','no-store, max-age=0');
  res.setHeader('Access-Control-Allow-Origin','*');
  if(req.method!=='GET'){res.setHeader('Allow','GET');return res.status(405).json({ok:false,error:'Method not allowed'});}
  const base=(process.env.SUPABASE_URL||'').replace(/\/$/,'');
  const secret=process.env.SUPABASE_SECRET_KEY||'';
  if(!base||!secret)return res.status(503).json({ok:false,error:'Database configuration missing'});
  try{
    const headers={apikey:secret,...(secret.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+secret})};
    const response=await fetch(base+'/rest/v1/alpha_consumed_ray_chains?select=ray_chain_key,symbol&order=created_at.desc&limit=5000',{headers});
    if(!response.ok)throw new Error('Database read failed: HTTP '+response.status);
    const rows=await response.json();
    return res.status(200).json({ok:true,consumed:rows.map(row=>({key:row.ray_chain_key,symbol:row.symbol})),count:rows.length});
  }catch(error){
    console.error('Ray chain state read failed:',error.message);
    return res.status(502).json({ok:false,error:'Ray chain state unavailable'});
  }
};
