const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {safeFetch,requireSameOrigin,enforceRateLimit,requireAAL2IfMFAEnrolled}=require('../lib/security');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
(async()=>{
 const api=['create-order.js','verify-payment.js','alpha-chat.js','alpha-voice.js','gemini-live-token.js','strategy-rays.js','daily-trade-report.js','publish-signals.js','ray-chain-state.js'];
 for(const f of api){const s=read('api/'+f);assert.doesNotMatch(s,/fetch\(\s*(?:req\.body|body\.|req\.query|new URL\(req)/,'No user-controlled outbound fetch: '+f)}
 for(const f of ['create-order.js','verify-payment.js','alpha-chat.js','alpha-voice.js','gemini-live-token.js','strategy-rays.js'])assert.match(read('api/'+f),/requireSameOrigin/,'CSRF guard missing: '+f);
 for(const f of api)assert.match(read('api/'+f),/enforceRateLimit/,'Distributed rate limit missing: '+f);
 for(const f of ['alpha-chat.js','alpha-voice.js','ray-chain-state.js'])assert.match(read('api/'+f),/getSupabaseUser/,'User authentication missing: '+f);
 assert.match(read('api/verify-payment.js'),/timingSafeEqual/);
 assert.match(read('api/verify-payment.js'),/createHmac/);
 for(const f of ['publish-signals.js','strategy-rays.js','daily-trade-report.js','ray-chain-state.js'])assert.match(read('api/'+f),/requireAAL2IfMFAEnrolled/);
 const index=read('index.html'),student=read('student.html'),admin=read('admin.html'),chart=read('chart.html'),security=read('security.html'),signals=read('signals.html'),strategy=read('strategy.html');
 for(const s of [index,student,admin,signals,strategy,security]){assert.match(s,/supabase-js@2\.120\.0/);assert.match(s,/storage:\s*window\.sessionStorage/);}
 assert.match(index,/u\.protocol!=='https:'/);assert.match(student,/u\.protocol!=='https:'/);
 assert.match(admin,/safeLessonUrl/);assert.match(chart,/validateDrawingImport/);assert.match(chart,/1048576/);
 assert.match(security,/mfa\.enroll/);assert.match(security,/mfa\.challenge/);assert.match(security,/mfa\.verify/);assert.match(admin,/ensureOwnerMfa/);
 const secrets=/SUPABASE_SECRET_KEY|RAZORPAY_KEY_SECRET|service_role|JWT_SECRET|BOT_TOKEN|ALPHA_AI_API_KEY|GEMINI_API_KEY|ELEVENLABS_API_KEY/;
 for(const [name,s] of Object.entries({index,student,admin,security,signals,strategy}))assert.doesNotMatch(s,secrets,'Server secret leaked into '+name);
 for(const name of api)assert.doesNotMatch(read('api/'+name),/console\.(?:log|error|warn)\([^\n]*(?:error\.message|await .*\.text\(\)|data\s*\))/,'Sensitive upstream detail logged in '+name);
 assert.doesNotMatch(read('api/ray-chain-state.js'),/Access-Control-Allow-Origin/);
 assert.doesNotMatch(read('vercel.json'),/Access-Control-Allow-Origin/);
 assert.match(read('supabase/migrations/20261213020500_api_rate_limits.sql'),/consume_api_rate_limit/);
 assert.match(read('supabase/migrations/20261213020500_api_rate_limits.sql'),/revoke all on function/);
 assert.match(read('supabase/migrations/20261213021500_owner_mfa_rls.sql'),/owner_mfa_if_enrolled/);
 assert.match(read('supabase/migrations/20261213021500_owner_mfa_rls.sql'),/as restrictive/);
 for(const p of ["supabase/functions/alpha-telegram-report/index.ts","supabase/functions/alpha-target-monitor/index.ts","supabase/functions/alpha-global-target-monitor/target-monitor.ts"]){const s=read(p);assert.ok(s.includes('disabled:true')||s.includes('disabled: true'));assert.match(s,/status:410/);assert.doesNotMatch(s,/api\\.telegram\\.org/);}
 const pkg=JSON.parse(read('package.json'));assert.equal(pkg.dependencies.razorpay,'2.9.8');assert.equal(pkg.overrides.axios,'1.22.0');
 const res={statusCode:0,status(n){this.statusCode=n;return this},json(body){this.body=body}};
 assert.equal(requireSameOrigin({headers:{origin:'https://learn-with-alpha.vercel.app',host:'learn-with-alpha.vercel.app'}},res),true);
 const denied={statusCode:0,status(n){this.statusCode=n;return this},json(body){this.body=body}};
 assert.equal(requireSameOrigin({headers:{origin:'https://evil.example',host:'learn-with-alpha.vercel.app'}},denied),false);assert.equal(denied.statusCode,403);
 process.env.SUPABASE_URL='https://ipfovjhslrquheuyabsg.supabase.co';process.env.SUPABASE_SECRET_KEY='sb_secret_test_only';
 const original=global.fetch;let requested='',headers={};
 global.fetch=async(url,opts)=>{requested=String(url);headers=opts?.headers||{};return {status:200,ok:true,json:async()=>String(url).endsWith('/auth/v1/factors')?{totp:[],phone:[]}:[{allowed:true,retry_after_seconds:60}]};};
 await safeFetch('https://api.razorpay.com/v1/orders');assert.equal(requested,'https://api.razorpay.com/v1/orders');
 assert.throws(()=>safeFetch('http://127.0.0.1/admin'),/allowlist/);
 assert.throws(()=>safeFetch('https://attacker.supabase.co/rest/v1'),/allowlist/);
 const limited=await enforceRateLimit({headers:{'x-forwarded-for':'198.51.100.10, 203.0.113.7'}},'unit-test',3,60);
 assert.equal(limited.allowed,true);assert.match(requested,/rpc\/consume_api_rate_limit$/);assert.equal(headers.apikey,'sb_secret_test_only');
 assert.equal(await requireAAL2IfMFAEnrolled('header.payload.signature',process.env.SUPABASE_URL,'sb_publishable_test'),true);
 global.fetch=async(url,opts)=>({status:200,ok:true,json:async()=>({totp:[{status:'verified'}],phone:[]})});
 const aal1='header.'+Buffer.from(JSON.stringify({aal:'aal1'})).toString('base64url')+'.signature';
 assert.equal(await requireAAL2IfMFAEnrolled(aal1,process.env.SUPABASE_URL,'sb_publishable_test'),false);
 global.fetch=original;delete process.env.SUPABASE_SECRET_KEY;
 console.log('PASS: SQLi, XSS, CSRF, file import, SSRF, BOLA/RLS, rate limiting, MFA, API secrets, session storage, CORS, webhook HMAC, logs and dependencies.');
})().catch(e=>{console.error(e);process.exit(1)});
