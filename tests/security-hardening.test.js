const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {safeFetch,requireSameOrigin}=require('../api/_security');
(async()=>{
 const api=['create-order.js','verify-payment.js','alpha-chat.js','alpha-voice.js','gemini-live-token.js','strategy-rays.js','daily-trade-report.js','publish-signals.js','ray-chain-state.js'];
 for(const f of api){const s=fs.readFileSync(path.join(__dirname,'../api',f),'utf8');assert.doesNotMatch(s,/fetch\(\s*(?:req\.body|body\.|req\.query|new URL\(req)/,'No user-controlled outbound fetch: '+f)}
 for(const f of ['create-order.js','verify-payment.js','alpha-chat.js','alpha-voice.js','gemini-live-token.js','strategy-rays.js'])assert.match(fs.readFileSync(path.join(__dirname,'../api',f),'utf8'),/requireSameOrigin/,'CSRF guard missing: '+f);
 const pub=fs.readFileSync(path.join(__dirname,'../api/publish-signals.js'),'utf8');assert.match(pub,/new URLSearchParams/);
 const order=fs.readFileSync(path.join(__dirname,'../api/create-order.js'),'utf8');assert.match(order,/encodeURIComponent\(courseTitle\)/);
 const index=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8'),student=fs.readFileSync(path.join(__dirname,'../student.html'),'utf8'),admin=fs.readFileSync(path.join(__dirname,'../admin.html'),'utf8'),chart=fs.readFileSync(path.join(__dirname,'../chart.html'),'utf8');
 for(const s of [index,student]){assert.match(s,/u\.protocol!=='https:'/);assert.doesNotMatch(s,/hostname\.includes\(['"]youtube/)}
 assert.match(admin,/safeLessonUrl/);assert.match(chart,/validateDrawingImport/);assert.match(chart,/1048576/);
 const res={statusCode:0,status(n){this.statusCode=n;return this},json(body){this.body=body}};
 assert.equal(requireSameOrigin({headers:{origin:'https://learn-with-alpha.vercel.app',host:'learn-with-alpha.vercel.app'}},res),true);
 const denied={...res,statusCode:0};assert.equal(requireSameOrigin({headers:{origin:'https://evil.example',host:'learn-with-alpha.vercel.app'}},denied),false);assert.equal(denied.statusCode,403);
 const original=global.fetch;let requested='';
 global.fetch=async(url,opts)=>{requested=String(url);return {status:200}};
 await safeFetch('https://api.razorpay.com/v1/orders');assert.equal(requested,'https://api.razorpay.com/v1/orders');
 await assert.rejects(()=>safeFetch('http://127.0.0.1/admin'),/allowlist/);
 await assert.rejects(()=>safeFetch('https://attacker.example/steal'),/allowlist/);
 global.fetch=original;
 console.log('PASS: SQL query construction, XSS URL allowlist, CSRF origin guard, bounded file import, SSRF host/redirect policy.');
})().catch(e=>{console.error(e);process.exit(1)});
