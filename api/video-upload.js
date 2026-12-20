const crypto=require('crypto');
const {S3Client,CreateMultipartUploadCommand,UploadPartCommand,CompleteMultipartUploadCommand,AbortMultipartUploadCommand,HeadObjectCommand,ListPartsCommand}=require('@aws-sdk/client-s3');
const {getSignedUrl}=require('@aws-sdk/s3-request-presigner');
const {safeFetch,requireSameOrigin,enforceRateLimit,getSupabaseUser,requireAAL2IfMFAEnrolled}=require('../lib/security');
const OWNER_EMAIL='rajdiwakar89746@gmail.com';
const MAX_VIDEO_BYTES=20*1024*1024*1024;
const PART_SIZE=64*1024*1024;
const json=(res,status,body)=>res.status(status).json(body);
function r2Config(){
  const account=process.env.R2_ACCOUNT_ID,bucket=process.env.R2_BUCKET_NAME,key=process.env.R2_ACCESS_KEY_ID,secret=process.env.R2_SECRET_ACCESS_KEY;
  if(!account||!bucket||!key||!secret)throw new Error('Cloudflare R2 server credentials are not configured.');
  return {bucket,client:new S3Client({region:'auto',endpoint:'https://'+account+'.r2.cloudflarestorage.com',forcePathStyle:true,credentials:{accessKeyId:key,secretAccessKey:secret}})};
}
async function dbRequest(url,secret,path){
  return safeFetch(url.replace(/\/$/,'')+'/rest/v1/'+path,{headers:{apikey:secret,...(secret.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+secret}),'Content-Type':'application/json'}});
}
async function owner(req){
  const token=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
  if(!token)throw Object.assign(new Error('Sign in to the owner account first.'),{status:401});
  const base=process.env.SUPABASE_URL,anon=process.env.SUPABASE_ANON_KEY,secret=process.env.SUPABASE_SECRET_KEY;
  if(!base||!anon||!secret)throw new Error('Supabase server configuration is incomplete.');
  const user=await getSupabaseUser(token);
  if(!user||String(user.email||'').toLowerCase()!==OWNER_EMAIL)throw Object.assign(new Error('Owner access is required.'),{status:403});
  if(!(await requireAAL2IfMFAEnrolled(token,base,anon)))throw Object.assign(new Error('Complete owner MFA verification before uploading videos.'),{status:403});
  return {user,base,secret};
}
function validKey(key){return typeof key==='string'&&/^courses\/[0-9a-f-]{36}\/(?:[1-9]|[12][0-9]|30)\/[0-9a-f-]{36}\.mp4$/i.test(key)}
module.exports=async function videoUpload(req,res){
  if(req.method!=='POST'){res.setHeader('Allow','POST');return json(res,405,{error:'Method not allowed.'})}
  if(!requireSameOrigin(req,res))return;
  let rate;try{rate=await enforceRateLimit(req,'video-upload',180,60)}catch(_){return json(res,503,{error:'Upload security check is unavailable.'})}
  if(!rate.allowed){res.setHeader('Retry-After',String(rate.retryAfterSeconds));return json(res,429,{error:'Too many upload requests. Wait briefly and retry.'})}
  try{
    const {base,secret}=await owner(req),{bucket,client}=r2Config(),body=req.body||{},action=String(body.action||'');
    if(action==='create'){
      const courseId=String(body.courseId||''),slot=Number(body.slotNumber),size=Number(body.fileSize),name=String(body.fileName||'');
      if(!/^[0-9a-f-]{36}$/i.test(courseId)||!Number.isInteger(slot)||slot<1||slot>30||!Number.isSafeInteger(size)||size<1||size>MAX_VIDEO_BYTES||!name.toLowerCase().endsWith('.mp4')||body.contentType!=='video/mp4')return json(res,400,{error:'Choose a valid MP4 file, course and lesson slot. Maximum size is 20 GB.'});
      const course=await dbRequest(base,secret,'courses?select=id&id=eq.'+encodeURIComponent(courseId));
      if(!course.ok||!(await course.json()).length)return json(res,404,{error:'Course not found.'});
      const key='courses/'+courseId+'/'+slot+'/'+crypto.randomUUID()+'.mp4';
      const created=await client.send(new CreateMultipartUploadCommand({Bucket:bucket,Key:key,ContentType:'video/mp4',Metadata:{courseid:courseId,slot:String(slot),uploadedby:'learn-with-alpha-owner'},CacheControl:'private, max-age=0, no-store'}));
      if(!created.UploadId)throw new Error('R2 did not return a multipart upload ID.');
      return json(res,200,{key,uploadId:created.UploadId,partSize:PART_SIZE});
    }
    const key=String(body.key||''),uploadId=String(body.uploadId||'');
    if(!validKey(key)||!uploadId||uploadId.length>1024)return json(res,400,{error:'Invalid upload reference.'});
    if(action==='listParts'){
      const all=[];let marker;
      do{
        const page=await client.send(new ListPartsCommand({Bucket:bucket,Key:key,UploadId:uploadId,PartNumberMarker:marker,MaxParts:1000}));
        for(const p of page.Parts||[])all.push({PartNumber:Number(p.PartNumber),ETag:String(p.ETag||''),Size:Number(p.Size)||0});
        marker=page.IsTruncated?page.NextPartNumberMarker:undefined;
      }while(marker!==undefined);
      return json(res,200,{parts:all});
    }
    if(action==='signParts'){
      const parts=Array.isArray(body.parts)?body.parts:[];
      if(!parts.length||parts.length>4||parts.some(n=>!Number.isInteger(n)||n<1||n>10000)||new Set(parts).size!==parts.length)return json(res,400,{error:'Request 1 to 4 valid upload part numbers.'});
      const urls=await Promise.all(parts.map(async partNumber=>({partNumber,url:await getSignedUrl(client,new UploadPartCommand({Bucket:bucket,Key:key,UploadId:uploadId,PartNumber:partNumber}),{expiresIn:900})})));
      return json(res,200,{urls});
    }
    if(action==='complete'){
      const parts=Array.isArray(body.parts)?body.parts:[];
      if(!parts.length||parts.length>10000)return json(res,400,{error:'Upload parts are missing.'});
      const normalized=parts.map(p=>({PartNumber:Number(p.PartNumber),ETag:String(p.ETag||'')})).sort((a,b)=>a.PartNumber-b.PartNumber);
      if(normalized.some((p,i)=>!Number.isInteger(p.PartNumber)||p.PartNumber!==i+1||!/^"?[a-f0-9-]{8,100}"?$/i.test(p.ETag)))return json(res,400,{error:'Upload part confirmation is invalid.'});
      await client.send(new CompleteMultipartUploadCommand({Bucket:bucket,Key:key,UploadId:uploadId,MultipartUpload:{Parts:normalized}}));
      const head=await client.send(new HeadObjectCommand({Bucket:bucket,Key:key}));
      if(!Number.isSafeInteger(Number(head.ContentLength))||Number(head.ContentLength)<1||Number(head.ContentLength)>MAX_VIDEO_BYTES)throw new Error('Uploaded video size could not be verified.');
      return json(res,200,{key,size:Number(head.ContentLength),contentType:head.ContentType||'video/mp4'});
    }
    if(action==='abort'){
      await client.send(new AbortMultipartUploadCommand({Bucket:bucket,Key:key,UploadId:uploadId}));
      return json(res,200,{aborted:true});
    }
    return json(res,400,{error:'Unknown upload action.'});
  }catch(error){
    const status=Number(error.status)||500;
    if(status>=500)console.error('Video upload endpoint failed:',error.message);
    return json(res,status,{error:status===500?'Secure video storage is not configured or the upload could not be completed.':error.message});
  }
};
