const {S3Client,GetObjectCommand}=require('@aws-sdk/client-s3');
const {getSignedUrl}=require('@aws-sdk/s3-request-presigner');
const {safeFetch,requireSameOrigin,enforceRateLimit,getSupabaseUser}=require('../lib/security');
const OWNER_EMAIL='rajdiwakar89746@gmail.com';
const json=(res,status,body)=>res.status(status).json(body);
async function dbRequest(url,secret,path){
  return safeFetch(url.replace(/\/$/,'')+'/rest/v1/'+path,{headers:{apikey:secret,...(secret.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+secret}),'Content-Type':'application/json'}});
}
function r2Client(){
  const account=process.env.R2_ACCOUNT_ID,bucket=process.env.R2_BUCKET_NAME,key=process.env.R2_ACCESS_KEY_ID,secret=process.env.R2_SECRET_ACCESS_KEY;
  if(!account||!bucket||!key||!secret)throw new Error('R2 is not configured.');
  return {bucket,client:new S3Client({region:'auto',endpoint:'https://'+account+'.r2.cloudflarestorage.com',forcePathStyle:true,credentials:{accessKeyId:key,secretAccessKey:secret}})};
}
module.exports=async function courseVideoUrl(req,res){
  if(req.method!=='GET'){res.setHeader('Allow','GET');return json(res,405,{error:'Method not allowed.'})}
  if(!requireSameOrigin(req,res))return;
  res.setHeader('Cache-Control','no-store, private');
  let rate;try{rate=await enforceRateLimit(req,'course-video-url',60,60)}catch(_){return json(res,503,{error:'Video access security check is unavailable.'})}
  if(!rate.allowed){res.setHeader('Retry-After',String(rate.retryAfterSeconds));return json(res,429,{error:'Too many video requests. Wait briefly and retry.'})}
  try{
    const token=String(req.headers.authorization||'').replace(/^Bearer\s+/i,''),base=process.env.SUPABASE_URL,anon=process.env.SUPABASE_ANON_KEY,secret=process.env.SUPABASE_SECRET_KEY;
    if(!token)return json(res,401,{error:'Sign in to watch this lesson.'});
    if(!base||!anon||!secret)throw new Error('Supabase configuration is incomplete.');
    const user=await getSupabaseUser(token);if(!user?.id)return json(res,401,{error:'Your session expired. Sign in again.'});
    const lessonId=String(req.query?.lessonId||'');if(!/^[0-9a-f-]{36}$/i.test(lessonId))return json(res,400,{error:'Invalid lesson.'});
    const lessonResponse=await dbRequest(base,secret,'course_videos?select=id,course_id,video_url,is_published&id=eq.'+encodeURIComponent(lessonId)+'&is_published=eq.true');
    if(!lessonResponse.ok)return json(res,503,{error:'Could not verify this lesson.'});
    const lesson=(await lessonResponse.json())[0];if(!lesson||typeof lesson.video_url!=='string'||!lesson.video_url.startsWith('r2://'))return json(res,404,{error:'Private video not found.'});
    const key=lesson.video_url.slice(5);
    if(!/^courses\/[0-9a-f-]{36}\/(?:[1-9]|[12][0-9]|30)\/[0-9a-f-]{36}\.mp4$/i.test(key))return json(res,404,{error:'Video reference is invalid.'});
    const isOwner=String(user.email||'').toLowerCase()===OWNER_EMAIL;
    if(!isOwner){
      const now=new Date().toISOString();
      const access=await dbRequest(base,secret,'course_entitlements?select=id&user_id=eq.'+encodeURIComponent(user.id)+'&course_id=eq.'+encodeURIComponent(lesson.course_id)+'&status=eq.active&or='+encodeURIComponent('(expires_at.is.null,expires_at.gt.'+now+')'));
      if(!access.ok)return json(res,503,{error:'Could not verify course access.'});
      if(!(await access.json()).length)return json(res,403,{error:'This lesson requires an active course purchase.'});
      const course=await dbRequest(base,secret,'courses?select=id&id=eq.'+encodeURIComponent(lesson.course_id)+'&is_published=eq.true');
      if(!course.ok||!(await course.json()).length)return json(res,404,{error:'Course is not available.'});
    }
    const {bucket,client}=r2Client();
    const url=await getSignedUrl(client,new GetObjectCommand({Bucket:bucket,Key:key,ResponseContentType:'video/mp4',ResponseContentDisposition:'inline'}),{expiresIn:900});
    return json(res,200,{url,expiresIn:900});
  }catch(error){
    console.error('Course video URL failed:',error.message);
    return json(res,500,{error:'Could not prepare a secure video stream. Please try again.'});
  }
};
