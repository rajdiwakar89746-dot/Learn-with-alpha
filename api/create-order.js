const {safeFetch,requireSameOrigin,enforceRateLimit,requireAAL2IfMFAEnrolled}=require('../lib/security');
const Razorpay = require('razorpay');
const crypto = require('crypto');

const json = (res, status, body) => res.status(status).json(body);
async function getUser(token, url, anonKey) {
  const r = await safeFetch(url + '/auth/v1/user', { headers: { apikey: anonKey, Authorization: 'Bearer ' + token } });
  if (!r.ok) return null;
  return r.json();
}
async function dbRequest(url, secret, path, options = {}) {
  return safeFetch(url + '/rest/v1/' + path, {
    ...options,
    headers: {
      // Legacy service_role JWTs need Authorization as well as apikey.
      // New sb_secret_ keys are not JWTs and must only be sent as apikey.
      apikey: secret,
      ...(secret.startsWith('sb_secret_') ? {} : { Authorization: 'Bearer ' + secret }),
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
}
const OWNER_EMAIL='rajdiwakar89746@gmail.com';
const MAX_VIDEO_BYTES=20*1024*1024*1024;
const VIDEO_PART_SIZE=64*1024*1024;
function r2Client(){
  const account=process.env.R2_ACCOUNT_ID,bucket=process.env.R2_BUCKET_NAME,key=process.env.R2_ACCESS_KEY_ID,secret=process.env.R2_SECRET_ACCESS_KEY;
  if(!account||!bucket||!key||!secret)throw new Error('R2 server credentials are not configured.');
  const {S3Client}=require('@aws-sdk/client-s3');
  return {bucket,client:new S3Client({region:'auto',endpoint:'https://'+account+'.r2.cloudflarestorage.com',forcePathStyle:true,credentials:{accessKeyId:key,secretAccessKey:secret}})};
}
async function requireVideoOwner(req){
  const token=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
  if(!token)throw Object.assign(new Error('Sign in to the owner account first.'),{status:401});
  const base=(process.env.SUPABASE_URL||'').replace(/\/$/,'');
  const anon=process.env.SUPABASE_ANON_KEY,secret=process.env.SUPABASE_SECRET_KEY;
  if(!base||!anon||!secret)throw new Error('Supabase server configuration is incomplete.');
  const user=await getUser(token,base,anon);
  if(!user||String(user.email||'').toLowerCase()!==OWNER_EMAIL)throw Object.assign(new Error('Owner access is required.'),{status:403});
  if(!(await requireAAL2IfMFAEnrolled(token,base,anon)))throw Object.assign(new Error('Complete owner MFA verification before uploading videos.'),{status:403});
  return {user,base,secret};
}
function requireVideoReadOrigin(req,res){
  const origin=req.headers.origin,host=String(req.headers.host||'').toLowerCase(),site=String(req.headers['sec-fetch-site']||'').toLowerCase();
  if(site==='cross-site'||!host){res.status(403).json({error:'Same-origin video request required.'});return false}
  if(origin)return requireSameOrigin(req,res);
  if(req.headers['x-lwa-client']!=='student'){res.status(403).json({error:'Same-origin video request required.'});return false}
  return true;
}
function validR2VideoKey(key){return typeof key==='string'&&/^courses\/[0-9a-f-]{36}\/(?:[1-9]|[12][0-9]|30)\/[0-9a-f-]{36}\.mp4$/i.test(key)}
async function handleVideoUpload(req,res){
  const action=String(req.body?.action||'').replace(/^video-/,'');
  if(action.startsWith('mux-'))return handleMuxVideo(req,res,action);
  if(!requireSameOrigin(req,res))return;
  let rate;try{rate=await enforceRateLimit(req,'video-upload',180,60)}catch(_){return json(res,503,{error:'Upload security check is unavailable.'})}
  if(!rate.allowed){res.setHeader('Retry-After',String(rate.retryAfterSeconds));return json(res,429,{error:'Too many upload requests. Wait briefly and retry.'})}
  try{
    const {base,secret}=await requireVideoOwner(req),{bucket,client}=r2Client(),body=req.body||{};
    const {CreateMultipartUploadCommand,UploadPartCommand,CompleteMultipartUploadCommand,AbortMultipartUploadCommand,HeadObjectCommand,ListPartsCommand}=require('@aws-sdk/client-s3');
    const {getSignedUrl}=require('@aws-sdk/s3-request-presigner');
    if(action==='create'){
      const courseId=String(body.courseId||''),slot=Number(body.slotNumber),size=Number(body.fileSize),name=String(body.fileName||'');
      if(!/^[0-9a-f-]{36}$/i.test(courseId)||!Number.isInteger(slot)||slot<1||slot>30||!Number.isSafeInteger(size)||size<1||size>MAX_VIDEO_BYTES||!name.toLowerCase().endsWith('.mp4')||body.contentType!=='video/mp4')return json(res,400,{error:'Choose a valid MP4 file, course and lesson slot. Maximum size is 20 GB.'});
      const course=await dbRequest(base,secret,'courses?select=id&id=eq.'+encodeURIComponent(courseId));
      if(!course.ok||!(await course.json()).length)return json(res,404,{error:'Course not found.'});
      const key='courses/'+courseId+'/'+slot+'/'+crypto.randomUUID()+'.mp4';
      const created=await client.send(new CreateMultipartUploadCommand({Bucket:bucket,Key:key,ContentType:'video/mp4',Metadata:{courseid:courseId,slot:String(slot),uploadedby:'learn-with-alpha-owner'},CacheControl:'private, max-age=0, no-store'}));
      if(!created.UploadId)throw new Error('R2 did not return a multipart upload ID.');
      return json(res,200,{key,uploadId:created.UploadId,partSize:VIDEO_PART_SIZE});
    }
    const key=String(body.key||''),uploadId=String(body.uploadId||'');
    if(!validR2VideoKey(key)||!uploadId||uploadId.length>1024)return json(res,400,{error:'Invalid upload reference.'});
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
    if(action==='abort'){await client.send(new AbortMultipartUploadCommand({Bucket:bucket,Key:key,UploadId:uploadId}));return json(res,200,{aborted:true})}
    return json(res,400,{error:'Unknown upload action.'});
  }catch(error){
    const status=Number(error.status)||500;
    if(status>=500)console.error('Video upload endpoint failed.');
    return json(res,status,{error:status===500?'Secure video storage is not configured or the upload could not be completed.':error.message});
  }
}
function muxAuthHeader(){
  const id=process.env.MUX_TOKEN_ID,secret=process.env.MUX_TOKEN_SECRET;
  if(!id||!secret)throw Object.assign(new Error('Mux server credentials are not configured.'),{status:503});
  return 'Basic '+Buffer.from(id+':'+secret).toString('base64');
}
async function muxApi(path,options={}){
  const headers={Authorization:muxAuthHeader(),Accept:'application/json',...(options.body?{'Content-Type':'application/json'}:{}),...(options.headers||{})};
  return safeFetch('https://api.mux.com'+path,{...options,headers});
}
async function handleMuxVideo(req,res,action){
  if(!requireSameOrigin(req,res))return;
  let rate;try{rate=await enforceRateLimit(req,'mux-video-owner',120,60)}catch(_){return json(res,503,{error:'Mux upload security check is unavailable.'})}
  if(!rate.allowed){res.setHeader('Retry-After',String(rate.retryAfterSeconds));return json(res,429,{error:'Too many Mux requests. Wait briefly and retry.'})}
  try{
    await requireVideoOwner(req);
    const body=req.body||{};
    if(action==='mux-create'){
      const courseId=String(body.courseId||''),slot=Number(body.slotNumber),size=Number(body.fileSize),name=String(body.fileName||'');
      if(!/^[0-9a-f-]{36}$/i.test(courseId)||!Number.isInteger(slot)||slot<1||slot>30||!Number.isSafeInteger(size)||size<1||size>MAX_VIDEO_BYTES||!name.toLowerCase().endsWith('.mp4')||(body.contentType&&body.contentType!=='video/mp4'))return json(res,400,{error:'Choose a valid MP4 file, course and lesson slot. Maximum size is 20 GB.'});
      const base=(process.env.SUPABASE_URL||'').replace(/\/$/,'');
      const secret=process.env.SUPABASE_SECRET_KEY;
      if(!base||!secret)return json(res,503,{error:'Supabase server configuration is incomplete.'});
      const course=await dbRequest(base,secret,'courses?select=id&id=eq.'+encodeURIComponent(courseId));
      if(!course.ok||!(await course.json()).length)return json(res,404,{error:'Course not found.'});
      const origin=String(req.headers.origin||'');
      const created=await muxApi('/video/v1/uploads',{method:'POST',body:JSON.stringify({
        cors_origin:origin,
        timeout:86400,
        new_asset_settings:{
          playback_policies:['signed'],
          video_quality:'basic',
          max_resolution_tier:'1080p',
          meta:{title:String(body.title||name).slice(0,180)}
        }
      })});
      const payload=await created.json().catch(()=>({}));
      if(!created.ok||!payload.data?.id||!payload.data?.url){
        console.error('Mux direct upload creation failed with HTTP '+created.status+'.');
        return json(res,502,{error:'Mux could not create the upload. Check the Mux account and Free Plan limits.'});
      }
      return json(res,200,{uploadId:payload.data.id,url:payload.data.url});
    }
    if(action==='mux-status'){
      const uploadId=String(body.uploadId||'');
      if(!/^[A-Za-z0-9_-]{8,128}$/.test(uploadId))return json(res,400,{error:'Invalid Mux upload reference.'});
      const uploadResponse=await muxApi('/video/v1/uploads/'+encodeURIComponent(uploadId));
      const uploadPayload=await uploadResponse.json().catch(()=>({}));
      if(!uploadResponse.ok||!uploadPayload.data)return json(res,502,{error:'Could not check Mux upload status.'});
      const upload=uploadPayload.data;
      if(upload.status!=='asset_created'||!upload.asset_id)return json(res,200,{status:upload.status||'waiting'});
      const assetResponse=await muxApi('/video/v1/assets/'+encodeURIComponent(upload.asset_id));
      const assetPayload=await assetResponse.json().catch(()=>({}));
      if(!assetResponse.ok||!assetPayload.data)return json(res,502,{error:'Mux created the upload but asset status is unavailable.'});
      const asset=assetPayload.data;
      if(asset.status==='errored')return json(res,422,{error:'Mux could not process this video. Try an MP4 encoded with H.264 video and AAC audio.'});
      const playback=(asset.playback_ids||[]).find(p=>p.policy==='signed')||(asset.playback_ids||[])[0];
      if(asset.status==='ready'&&playback?.id)return json(res,200,{status:'ready',assetId:asset.id,playbackId:playback.id});
      return json(res,200,{status:asset.status||'preparing'});
    }
    return json(res,400,{error:'Unknown Mux video action.'});
  }catch(error){
    const status=Number(error.status)||500;
    if(status>=500)console.error('Mux video endpoint failed.');
    return json(res,status,{error:status===500?'Mux video service is not configured or the request failed.':error.message});
  }
}
function createMuxPlaybackToken(playbackId){
  const keyId=process.env.MUX_SIGNING_KEY_ID;
  let privateKey=process.env.MUX_SIGNING_PRIVATE_KEY||'';
  if(!keyId||!privateKey)throw new Error('Mux signed playback keys are not configured.');
  privateKey=privateKey.replace(/\\n/g,'\n');
  if(!privateKey.includes('BEGIN'))privateKey=Buffer.from(privateKey,'base64').toString('utf8');
  const b64=value=>Buffer.from(value).toString('base64url');
  const header=b64(JSON.stringify({alg:'RS256',typ:'JWT'}));
  const now=Math.floor(Date.now()/1000);
  const payload=b64(JSON.stringify({sub:playbackId,aud:'v',kid:keyId,iat:now,exp:now+21600}));
  const input=header+'.'+payload;
  const signature=crypto.sign('RSA-SHA256',Buffer.from(input),privateKey).toString('base64url');
  return input+'.'+signature;
}
async function handleCourseVideoUrl(req,res){
  if(!requireVideoReadOrigin(req,res))return;
  res.setHeader('Cache-Control','no-store, private');
  let rate;try{rate=await enforceRateLimit(req,'course-video-url',60,60)}catch(_){return json(res,503,{error:'Video access security check is unavailable.'})}
  if(!rate.allowed){res.setHeader('Retry-After',String(rate.retryAfterSeconds));return json(res,429,{error:'Too many video requests. Wait briefly and retry.'})}
  try{
    const token=String(req.headers.authorization||'').replace(/^Bearer\s+/i,''),base=(process.env.SUPABASE_URL||'').replace(/\/$/,''),anon=process.env.SUPABASE_ANON_KEY,secret=process.env.SUPABASE_SECRET_KEY;
    if(!token)return json(res,401,{error:'Sign in to watch this lesson.'});
    if(!base||!anon||!secret)throw new Error('Supabase configuration is incomplete.');
    const user=await getUser(token,base,anon);if(!user?.id)return json(res,401,{error:'Your session expired. Sign in again.'});
    const lessonId=String(req.query?.lessonId||'');if(!/^[0-9a-f-]{36}$/i.test(lessonId))return json(res,400,{error:'Invalid lesson.'});
    const lessonResponse=await dbRequest(base,secret,'course_videos?select=id,course_id,video_url,is_published&id=eq.'+encodeURIComponent(lessonId)+'&is_published=eq.true');
    if(!lessonResponse.ok)return json(res,503,{error:'Could not verify this lesson.'});
    const lesson=(await lessonResponse.json())[0];if(!lesson||typeof lesson.video_url!=='string')return json(res,404,{error:'Private video not found.'});
    const isMux=lesson.video_url.startsWith('mux://');
    const muxMatch=isMux?lesson.video_url.match(/^mux:\/\/([A-Za-z0-9_-]{8,128})\/([A-Za-z0-9_-]{8,128})$/):null;
    const isR2=lesson.video_url.startsWith('r2://');
    const key=isR2?lesson.video_url.slice(5):'';
    if((isMux&&!muxMatch)||(isR2&&!validR2VideoKey(key))||(!isMux&&!isR2))return json(res,404,{error:'Video reference is invalid.'});
    const isOwner=String(user.email||'').toLowerCase()===OWNER_EMAIL;
    if(!isOwner){
      const now=new Date().toISOString();
      const access=await dbRequest(base,secret,'course_entitlements?select=id&user_id=eq.'+encodeURIComponent(user.id)+'&course_id=eq.'+encodeURIComponent(lesson.course_id)+'&status=eq.active&or='+encodeURIComponent('(expires_at.is.null,expires_at.gt.'+now+')'));
      if(!access.ok)return json(res,503,{error:'Could not verify course access.'});
      if(!(await access.json()).length)return json(res,403,{error:'This lesson requires an active course purchase.'});
      const course=await dbRequest(base,secret,'courses?select=id&id=eq.'+encodeURIComponent(lesson.course_id)+'&is_published=eq.true');
      if(!course.ok||!(await course.json()).length)return json(res,404,{error:'Course is not available.'});
    }
    if(isMux){const playbackId=muxMatch[2],token=createMuxPlaybackToken(playbackId);return json(res,200,{type:'mux',playbackId,token,expiresIn:3600});}
    const {bucket,client}=r2Client(),{GetObjectCommand}=require('@aws-sdk/client-s3'),{getSignedUrl}=require('@aws-sdk/s3-request-presigner');
    const url=await getSignedUrl(client,new GetObjectCommand({Bucket:bucket,Key:key,ResponseContentType:'video/mp4',ResponseContentDisposition:'inline'}),{expiresIn:3600});
    return json(res,200,{type:'r2',url,expiresIn:3600});
  }catch(error){console.error('Course video URL failed.');return json(res,500,{error:'Could not prepare a secure video stream. Please try again.'})}
}

function getReferralCookie(req) {
  const raw = String(req.headers.cookie || '');
  const match = raw.match(/(?:^|;\s*)lwa_ref=([A-Z0-9_-]{4,32})(?:;|$)/);
  return match ? match[1] : null;
}
async function handleReferralClick(req, res) {
  const code = String(req.query?.ref || '').trim().toUpperCase();
  const redirectHome = () => { res.statusCode = 302; res.setHeader('Location', '/'); return res.end(); };
  if (!/^[A-Z0-9_-]{4,32}$/.test(code)) return redirectHome();
  const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) return redirectHome();
  try {
    const rate = await enforceRateLimit(req, 'referral-click', 120, 60);
    if (!rate.allowed) return redirectHome();
    const found = await dbRequest(url, secret,
      'referral_partners?select=id,code&code=eq.' + encodeURIComponent(code) + '&is_active=eq.true');
    if (!found.ok) return redirectHome();
    const partner = (await found.json())[0];
    if (!partner) return redirectHome();
    const click = await dbRequest(url, secret, 'referral_clicks', {
      method: 'POST', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        partner_id: partner.id, code: partner.code,
        referrer: String(req.headers.referer || '').slice(0, 500) || null,
        user_agent: String(req.headers['user-agent'] || '').slice(0, 300) || null
      })
    });
    if (!click.ok) return redirectHome();
    res.setHeader('Set-Cookie', 'lwa_ref=' + encodeURIComponent(partner.code) + '; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax');
    return redirectHome();
  } catch (_) { return redirectHome(); }
}
async function handleReferralReport(req, res) {
  const token = String(req.query?.report || '');
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) return json(res, 404, { error: 'Report link is invalid or expired.' });
  const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) return json(res, 503, { error: 'Report service is unavailable.' });
  try {
    const rate = await enforceRateLimit(req, 'referral-report', 30, 60);
    if (!rate.allowed) return json(res, 429, { error: 'Too many requests. Try again shortly.' });
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const found = await dbRequest(url, secret,
      'referral_partners?select=id,name,code,commission_rate&report_token_hash=eq.' + tokenHash);
    if (!found.ok) return json(res, 503, { error: 'Could not load report.' });
    const partner = (await found.json())[0];
    if (!partner) return json(res, 404, { error: 'Report link is invalid or has been replaced.' });
    const rowsResponse = await dbRequest(url, secret,
      'referral_conversions?select=course_id,amount_paise,commission_rate,commission_paise,status,created_at&partner_id=eq.' + partner.id + '&order=created_at.desc&limit=500');
    if (!rowsResponse.ok) return json(res, 503, { error: 'Could not load sales report.' });
    const rows = await rowsResponse.json();
    const courseIds = [...new Set(rows.map(x => x.course_id))];
    let courseMap = {};
    if (courseIds.length) {
      const coursesResponse = await dbRequest(url, secret,
        'courses?select=id,title&id=in.(' + courseIds.map(encodeURIComponent).join(',') + ')');
      if (coursesResponse.ok) courseMap = Object.fromEntries((await coursesResponse.json()).map(x => [x.id, x.title]));
    }
    const sales = rows.map(x => ({
      course: courseMap[x.course_id] || 'Course',
      amount_paise: x.amount_paise,
      commission_paise: x.commission_paise,
      commission_rate: x.commission_rate,
      status: x.status,
      created_at: x.created_at
    }));
    const totalCommission = sales.reduce((n,x) => n + Number(x.commission_paise || 0), 0);
    const paidCommission = sales.filter(x => x.status === 'paid').reduce((n,x) => n + Number(x.commission_paise || 0), 0);
    res.setHeader('Cache-Control', 'no-store');
    return json(res, 200, {
      partner: { name: partner.name, code: partner.code, commission_rate: partner.commission_rate },
      total_sales: sales.length,
      total_revenue_paise: sales.reduce((n,x) => n + Number(x.amount_paise || 0), 0),
      total_commission_paise: totalCommission,
      paid_commission_paise: paidCommission,
      pending_commission_paise: totalCommission - paidCommission,
      sales
    });
  } catch (_) {
    return json(res, 503, { error: 'Could not load report right now.' });
  }
}
module.exports = async (req, res) => {
  if (req.method === 'GET' && req.query?.ref) return handleReferralClick(req, res);
  if (req.method === 'GET' && req.query?.report) return handleReferralReport(req, res);
  if (req.method === 'GET' && req.query?.lessonId) return handleCourseVideoUrl(req, res);
  if (req.method === 'POST' && String(req.body?.action || '').startsWith('video-')) return handleVideoUpload(req, res);
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST, GET'); return json(res, 405, { error: 'Method not allowed' }); }
  if (!requireSameOrigin(req,res)) return;
  let rate;
  try { rate = await enforceRateLimit(req, 'create-order', 6, 60); }
  catch (_) { return json(res, 503, { error: 'Security rate-limit service is temporarily unavailable.' }); }
  if (!rate.allowed) { res.setHeader('Retry-After', String(rate.retryAfterSeconds)); return json(res, 429, { error: 'Request limit reached. Please wait and try again.' }); }

  const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const anonKey = process.env.SUPABASE_ANON_KEY;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!url || !anonKey || !secretKey || !keyId || !keySecret) {
    return json(res, 503, { error: 'Secure payment setup is incomplete. Ask the site administrator to finish server configuration.' });
  }
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) return json(res, 401, { error: 'Please sign in before purchasing a course.' });
    const user = await getUser(token, url, anonKey);
    if (!user?.id) return json(res, 401, { error: 'Your session expired. Please sign in again.' });
    const courseTitle = String((req.body || {}).course || '');
    const courseResponse = await dbRequest(url, secretKey,
      'courses?select=id,title,slug,fee_inr,is_published&title=eq.' + encodeURIComponent(courseTitle) + (courseTitle === 'Alpha Strategy' ? '' : '&is_published=eq.true'));
    if (!courseResponse.ok) throw new Error('Could not load the published course price.');
    const matches = await courseResponse.json();
    const course = matches[0];
    if (!course || !Number.isInteger(course.fee_inr) || course.fee_inr <= 0) return json(res, 400, { error: 'This course is not available for purchase.' });

    let referralCode = getReferralCookie(req);
    if (referralCode) {
      const referralCheck = await dbRequest(url, secretKey,
        'referral_partners?select=code&code=eq.' + encodeURIComponent(referralCode) + '&is_active=eq.true');
      if (!referralCheck.ok || !(await referralCheck.json()).length) referralCode = null;
    }

    const existing = await dbRequest(url, secretKey,
      'course_entitlements?select=id&user_id=eq.' + encodeURIComponent(user.id) + '&course_id=eq.' + encodeURIComponent(course.id) + '&status=eq.active&or=' + encodeURIComponent('(expires_at.is.null,expires_at.gt.' + new Date().toISOString() + ')'));
    if (!existing.ok) throw new Error('Could not check your course access.');
    if ((await existing.json()).length) return json(res, 409, { error: 'You already have access to this course. Open My Courses.' });

    const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
    const order = await razorpay.orders.create({
      amount: course.fee_inr * 100, currency: 'INR',
      receipt: 'lwa_' + Date.now() + '_' + user.id.slice(0, 8),
      notes: { course_id: course.id, course_slug: course.slug, user_id: user.id }
    });
    const save = await dbRequest(url, secretKey, 'course_payments', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        user_id: user.id, course_id: course.id, amount_paise: order.amount,
        currency: order.currency, status: 'pending', provider: 'razorpay',
        provider_order_id: order.id,
        ...(referralCode ? { referral_code: referralCode } : {})
      })
    });
    if (!save.ok) {
      console.error('Pending payment record could not be persisted; upstream status:', save.status);
      return json(res, 503, { error: 'Payment order was created but could not be safely recorded. Do not pay; contact support.' });
    }
    return json(res, 200, { keyId, orderId: order.id, amount: order.amount, currency: order.currency, course: course.title });
  } catch (error) {
    console.error('Create order failed.');
    return json(res, 502, { error: 'Could not create a secure payment order. Please try again later.' });
  }
};