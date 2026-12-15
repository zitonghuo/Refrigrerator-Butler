const {test}=require('node:test');const assert=require('node:assert/strict');
const {createVision,parse,CONSENT}=require('../cloudfunctions/fridgeApi/glm-vision');
test('single-photo ambiguity stays on one editable food row',()=>{
 const rows=parse(JSON.stringify({candidates:[{name:'大蒜',alternative:'生姜'},{name:'生姜'}]}),true);
 assert.deepEqual(rows.map(r=>[r.name,r.alternatives,r.quantity]),[['大蒜',['生姜'],null]]);
 assert.deepEqual(parse('{"candidates":[]}',true),[]);
});
function setup(overrides={}){
 let user={homeId:'h'},calls=0,now=Date.now();let tail=Promise.resolve();
 const store={transaction(fn){const task=tail.then(()=>fn({get:async c=>c==='fridge_users'?user:{members:[{id:'u'}]},put:async(c,id,u)=>{user=u}}));tail=task.catch(()=>{});return task;}};
 const service=async()=>({ok:true,data:{user:{id:'u'}}});
 const run=createVision({store,service,env:{GLM_VISION_READY:'true',ZHIPU_API_KEY:'test'},clock:()=>now,request:async(url,opts)=>{calls++;const parsedBody=JSON.parse(opts.body);assert.equal(parsedBody.model,'glm-4.6v-flash');for(const part of parsedBody.messages[0].content){if(part.type==='image_url')assert.equal(part.image_url.url.startsWith('data:'),false,'Zhipu requires pure base64 without data URI prefix');}return new Response(JSON.stringify({choices:[{message:{content:'{"candidates":[{"name":"苹果","quantity":99,"expiry":"2099-01-01"}]}'}}]}));},...overrides});
 const imageBase64=Buffer.from([255,216,255,0,0,0,0,0,0,0,0,0]).toString('base64');
 return {run,event:{action:'vision.recognize',data:{imageBase64,consentVersion:CONSENT}},calls:()=>calls,user:()=>user};
}
test('GLM only returns names, discarding invented quantity/date/confidence',async()=>{const f=setup();const r=await f.run(f.event,{});assert.equal(r.ok,true);assert.equal(r.data.candidates[0].quantity,null);assert.equal(r.data.candidates[0].expiry,'');assert.equal(JSON.stringify(f.user()).includes('imageBase64'),false);});
test('GLM rejects no consent and invalid images before provider',async()=>{const f=setup();assert.equal((await f.run({...f.event,data:{...f.event.data,consentVersion:''}},{})).ok,false);assert.equal((await f.run({...f.event,data:{...f.event.data,imageBase64:'https://evil'}},{})).ok,false);assert.equal(f.calls(),0);});
test('GLM session and server switch gate image transmission',async()=>{const f=setup({env:{}});assert.equal((await f.run(f.event,{})).error.code,'VISION_SETUP');const g=setup({service:async()=>({ok:false,error:{code:'UNAUTHENTICATED'}})});assert.equal((await g.run(g.event,{})).ok,false);assert.equal(g.calls(),0);});
test('GLM concurrent requests are rate limited atomically',async()=>{const f=setup();const r=await Promise.all([f.run(f.event,{}),f.run(f.event,{})]);assert.equal(r.filter(x=>x.ok).length,1);assert.equal(f.calls(),1);});
test('GLM upstream errors never expose credentials and malformed JSON is rejected',async()=>{const f=setup({request:async()=>{throw Error('secret credential')}});const r=await f.run(f.event,{});assert.equal(r.error.code,'VISION_CONNECTION');assert.equal(JSON.stringify(r).includes('secret'),false);assert.throws(()=>parse('not JSON'));assert.deepEqual(parse('{"candidates":[]}'),[]);});

test('mixed food lists preserve distinct names and omit duplicate entries', () => {
  const response = '识别结果\n```json\n["卷心菜",{"name":"蘑菇"},"卷心菜",{"name":"洋葱"}]\n```';
  assert.deepEqual(parse(response).map(item => item.name), ['卷心菜', '蘑菇', '洋葱']);
});

test('GLM initializes and reports disabled on Node 16 without fetch or AbortSignal',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
 const file=path.resolve(__dirname,'../cloudfunctions/fridgeApi/glm-vision.js');
 const mod={exports:{}};vm.runInNewContext(fs.readFileSync(file,'utf8'),{module:mod,require:require('node:module').createRequire(file),Buffer,setTimeout,clearTimeout});
 const run=mod.exports.createVision({store:{},service:async()=>({ok:true,data:{user:{id:'u'}}})});
 const result=await run({action:'vision.status'},{});assert.equal(result.ok,true);assert.equal(result.data.ready,false);
});
const { receiptRows } = require('../miniprogram/utils/receipt-ocr');
test('receipt rows keep printed words, exclude price lines and split OCR-fragmented item codes', () => {
  const lines = ['品名 数量 单价 小计', '22014100 1804 莲藕', '0.378 4.76 1.80', '2201176005709油菜苔', '2201120006509黄瓜', '合计 82.10'];
  assert.deepEqual(receiptRows(lines).map(row => row.name), ['莲藕','油菜苔','黄瓜']);
});

test('receipt rows parse weights, units, multipliers and no-header product lines', () => {
  const rows = receiptRows([
    '金针菇 2袋 5.00 10.00',
    '土豆 0.500kg 5.00 2.50',
    '苹果 x2 3.50 7.00',
    '牛奶 12.80',
    '购物袋 1 0.50 0.50',
    '合计 20.00'
  ]);
  assert.deepEqual(rows.map(row => [row.name, row.quantity, row.unit, row.location]), [
    ['金针菇', 2, '袋', '冷藏'],
    ['土豆', 0.5, 'kg', '冷藏'],
    ['苹果', 2, '个', '冷藏'],
    ['牛奶', null, '个', '冷藏']
  ]);
});

test('receipt rows stop at English totals and drop ticket/payment lines', () => {
  const rows = receiptRows([
    '901016 -TICKET CP',
    '60.000 60.000',
    'TOTAL DISC S -60.000',
    'TAX 5.455',
    'Subtotal 60.000',
    'TOTAL（Qty2.0060.000',
    '-EDC CIMB NIAGA NO:XX7730 60.000'
  ]);
  assert.deepEqual(rows, []);
});

test('GLM filters rare non-Chinese foods from free-text candidates',()=>{const out=parse(JSON.stringify({candidates:[{name:'鹰嘴豆'},{name:'塔可'},{name:'Taco'},{name:'苹果'}]}));assert.deepEqual(out.map(x=>x.name),['苹果']);});
test('GLM tolerates a missing closing bracket in otherwise valid JSON',()=>{const out=parse('```json\n{"candidates":[{"name":"番茄"}}\n```');assert.deepEqual(out.map(x=>x.name),['番茄']);});

test('temporary provider congestion retries once without consuming another local quota',async()=>{
 let calls=0,waits=[];
 const f=setup({sleep:async ms=>waits.push(ms),request:async()=>++calls===1
  ?new Response(JSON.stringify({error:{code:'1305'}}),{status:429})
  :new Response(JSON.stringify({choices:[{message:{content:'{"candidates":[{"name":"番茄"}]}'}}]}))});
 assert.equal((await f.run(f.event,{})).ok,true);assert.equal(calls,2);assert.deepEqual(waits,[1500]);assert.equal(f.user().glmUsage.count,1);
});
test('quota and credential errors are explained without retry or leaking provider text',async()=>{
 for(const code of ['1113','1308','1310','1311','1315']){
  let calls=0;const f=setup({request:async()=>{calls++;return new Response(JSON.stringify({error:{code,message:'secret credential'}}),{status:429});}});
  const result=await f.run(f.event,{});assert.equal(calls,1);assert.equal(result.ok,false);assert.match(result.error.message,new RegExp(code));assert.equal(JSON.stringify(result).includes('secret'),false);
 }
});
test('persistent throttling is bounded to two attempts and preserves the exact code',async()=>{
 let calls=0;const f=setup({sleep:async()=>{},request:async()=>{calls++;return new Response(JSON.stringify({error:{code:1302}}),{status:429});}});
 const r=await f.run(f.event,{});assert.equal(calls,2);assert.match(r.error.message,/1302/);
});
test('slow failed response does not start another long request',async()=>{
 let now=100000,calls=0;const f=setup({clock:()=>now,sleep:async()=>{throw Error('unexpected retry');},request:async()=>{calls++;now+=6000;return new Response('{"error":{"code":"1305"}}',{status:429});}});
 assert.equal((await f.run(f.event,{})).ok,false);assert.equal(calls,1);
});

test('1305 falls back to the previous free vision model, never a paid model',async()=>{
 const sent=[];const f=setup({sleep:async()=>{},request:async(url,options)=>{
  const body=JSON.parse(options.body);sent.push(body);
  return sent.length===1?new Response('{"error":{"code":"1305"}}',{status:429}):new Response('{"choices":[{"message":{"content":"{\\"candidates\\":[]}"}}]}');
 }});assert.equal((await f.run(f.event,{})).ok,true);
 assert.deepEqual(sent.map(b=>b.model),['glm-4.6v-flash','glm-4v-flash']);
 assert.equal(sent[0].do_sample,undefined);
 assert.equal(sent[1].max_tokens,1024);
});

test('multi-frame video keeps glm-4.6v-flash on 1305 and single-image 1210 falls back cleanly without leaking detail',async()=>{
 const {VIDEO_CONSENT}=require('../cloudfunctions/fridgeApi/glm-vision');
 const videoModels=[];
 const vf=setup({sleep:async()=>{},request:async(url,options)=>{
  const body=JSON.parse(options.body);videoModels.push(body.model);
  return videoModels.length===1?new Response('{"error":{"code":"1305"}}',{status:429}):new Response('{"choices":[{"message":{"content":"{\\"candidates\\":[{\\"name\\":\\"番茄\\"}]}"}}]}');
 }});
 const img=vf.event.data.imageBase64;
 assert.equal((await vf.run({action:'vision.recognize',data:{kind:'video',images:[img,img],consentVersion:VIDEO_CONSENT}},{})).ok,true);
 assert.deepEqual(videoModels,['glm-4.6v-flash','glm-4.6v-flash']);

 // Single-image 400/1210 falls back once to free glm-4v-flash with max_tokens=1024
 const fbBodies=[];
 const fb=setup({request:async(url,options)=>{
  const body=JSON.parse(options.body);fbBodies.push(body);
  return fbBodies.length===1
   ?new Response('{"error":{"code":"1210","message":"secret param issue"}}',{status:400})
   :new Response('{"choices":[{"message":{"content":"{\\"candidates\\":[{\\"name\\":\\"苹果\\"}]}"}}]}');
 }});
 assert.equal((await fb.run(fb.event,{})).ok,true);
 assert.deepEqual(fbBodies.map(b=>[b.model,b.max_tokens]),[['glm-4.6v-flash',1200],['glm-4v-flash',1024]]);

 // Persistent 400/1210 preserves code 1210, never leaks raw provider text, and refunds quota/cooldown
 const fail=setup({request:async()=>new Response('{"error":{"code":"1210","message":"secret upstream text"}}',{status:400})});
 const errRes=await fail.run(fail.event,{});
 assert.equal(errRes.ok,false);
 assert.match(errRes.error.message,/1210/);
 assert.equal(JSON.stringify(errRes).includes('secret'),false);
 assert.equal(fail.user().glmUsage.count,0);
 assert.equal(fail.user().glmUsage.lastAt,null);

 // Even when 1210 mentions "格式", never re-attaches a data: URI prefix on retry
 const seenUrls=[];
 const noPrefixRetry=setup({request:async(url,options)=>{
  const part=JSON.parse(options.body).messages[0].content.find(c=>c.type==='image_url');
  seenUrls.push(part.image_url.url);
  return seenUrls.length===1
   ?new Response('{"error":{"code":"1210","message":"参数格式有误"}}',{status:400})
   :new Response('{"choices":[{"message":{"content":"{\\"candidates\\":[{\\"name\\":\\"梨\\"}]}"}}]}');
 }});
 assert.equal((await noPrefixRetry.run(noPrefixRetry.event,{})).ok,true);
 assert.equal(seenUrls.length,2);
 assert.equal(seenUrls.every(u=>!u.startsWith('data:')),true);
});

test('count fusion rejects invented and conflicting IDs, and never estimates grams',()=>{
 const {applyCounts}=require('../cloudfunctions/fridgeApi/count-fusion');
 const rows=parse('{"candidates":[{"name":"苹果"},{"name":"梨"},{"name":"牛肉"}]}');
 const result=applyCounts(rows,{candidates:[{name:'苹果',ids:[1,1,2,99]},{name:'梨',ids:[2,3]},{name:'牛肉',ids:[4],quantity:500}]},4);
 assert.deepEqual(result.map(r=>r.quantity),[1,1,null]);assert.equal(result[2].detectedCount,1);
 assert.deepEqual(result[0].conflictIds,[2]);assert.deepEqual(result[1].conflictIds,[2]);
});

test('count fusion normalizes synonyms, maps household countable units, and surfaces pure conflicts',()=>{
 const {applyCounts}=require('../cloudfunctions/fridgeApi/count-fusion');
 const rows=parse('{"candidates":[{"name":"番茄"},{"name":"西红柿"},{"name":"香蕉"},{"name":"西兰花"},{"name":"盒装牛奶"},{"name":"葡萄"}]}');
 const merged=applyCounts(rows,{candidates:[
  {name:'番茄',ids:[1]},{name:'西红柿',ids:[2]},{name:'香蕉',ids:[3,4]},{name:'西兰花',ids:[5]},{name:'盒装牛奶',ids:[6]},{name:'葡萄',ids:[7,8]}
 ]},8);
 assert.deepEqual(merged.map(r=>[r.name,r.quantity,r.unit]),[
  ['番茄',2,'个'],['香蕉',2,'根'],['西兰花',1,'颗'],['盒装牛奶',1,'盒'],['葡萄',null,'个']
 ]);
 const pureConflict=applyCounts(parse('{"candidates":[{"name":"苹果"},{"name":"桃子"}]}'),{candidates:[{name:'苹果',ids:[1]},{name:'桃子',ids:[1]}]},1);
 assert.deepEqual(pureConflict[0].conflictIds,[1]);assert.deepEqual(pureConflict[0].alternatives,['桃子']);
});

test('counting is server-side, names come from GLM and the token is not exposed',async()=>{
 const {COUNT_CONSENT}=require('../cloudfunctions/fridgeApi/glm-vision');
 let calls=[];const f=setup({env:{GLM_VISION_READY:'true',ZHIPU_API_KEY:'test',COUNTING_READY:'true',COUNTING_URL:'https://counter.example/count',COUNTING_TOKEN:'counter-secret'},request:async(url,options)=>{
  calls.push(url);
  if(url.includes('counter.example')){
   assert.equal(options.headers.Authorization,'Bearer counter-secret');assert.equal(options.timeoutMs,6000);
   return new Response(JSON.stringify({engine:'instance-counter',objects:[{id:1},{id:2}],imageBase64:f.event.data.imageBase64}));
  }
  return new Response(JSON.stringify({choices:[{message:{content:'{"candidates":[{"name":"苹果","ids":[1,2]}]}'}}]}));
 }});
 const result=await f.run({...f.event,data:{...f.event.data,kind:'photo',counting:true,consentVersion:COUNT_CONSENT}},{});
 assert.equal(result.ok,true);assert.equal(result.data.candidates[0].quantity,2);assert.equal(calls.length,2);assert.equal(JSON.stringify(result).includes('counter-secret'),false);
});

test('counter outage still returns GLM names with manual quantities',async()=>{
 const {COUNT_CONSENT}=require('../cloudfunctions/fridgeApi/glm-vision');
 const f=setup({env:{GLM_VISION_READY:'true',ZHIPU_API_KEY:'test',COUNTING_READY:'true',COUNTING_URL:'https://counter.example/count',COUNTING_TOKEN:'secret'},request:async(url)=>{
  if(url.includes('counter.example'))throw Error('timeout');
  return new Response(JSON.stringify({choices:[{message:{content:'{"candidates":[{"name":"苹果","quantity":9}]}'}}]}));
 }});
 const result=await f.run({...f.event,data:{...f.event.data,kind:'photo',counting:true,consentVersion:COUNT_CONSENT}},{});
 assert.equal(result.ok,true);assert.equal(result.data.countingStatus,'unavailable');assert.equal(result.data.candidates[0].quantity,null);
});

test('receipt-lines prefers configured ocr-service and falls back to GLM on outage',async()=>{
 let calls=[];
 const f=setup({env:{GLM_VISION_READY:'true',ZHIPU_API_KEY:'test',RECEIPT_OCR_READY:'true',RECEIPT_OCR_URL:'https://ocr.example/recognize-receipt',OCR_TOKEN:'ocr-secret-token'},request:async(url,options)=>{
  calls.push(url);
  assert.equal(options.headers.Authorization,'Bearer ocr-secret-token');
  return new Response(JSON.stringify({lines:['品名 数量 单价 金额','1大白菜','00839198 X1.0 7.0 7.0','购买商品数量：1 件']}));
 }});
 const okRes=await f.run({...f.event,data:{...f.event.data,kind:'receipt-lines'}},{});
 assert.equal(okRes.ok,true);assert.equal(okRes.data.receiptEngine,'ocr-service');assert.equal(calls.length,1);
 const parsedRows=receiptRows(okRes.data.lines);
 assert.deepEqual(parsedRows.map(r=>[r.name,r.quantity]),[['大白菜',1]]);

 const fallbackCalls=[];
 const g=setup({env:{GLM_VISION_READY:'true',ZHIPU_API_KEY:'test',RECEIPT_OCR_READY:'true',RECEIPT_OCR_URL:'https://ocr.example/recognize-receipt',OCR_TOKEN:'ocr-secret-token'},request:async(url)=>{
  fallbackCalls.push(url);
  if(url.includes('ocr.example'))throw Error('timeout');
  return new Response(JSON.stringify({choices:[{message:{content:'{"lines":["品名 数量 单价 金额","1.土豆","合计 8.70"]}'}}]}));
 }});
 const fbRes=await g.run({...g.event,data:{...g.event.data,kind:'receipt-lines'}},{});
 assert.equal(fbRes.ok,true);assert.equal(fallbackCalls.length,2);assert.deepEqual(receiptRows(fbRes.data.lines).map(r=>r.name),['土豆']);
});

test('video count fusion takes cross-frame max, isolates per-frame conflicts, merges aliases and protects uncountables',()=>{
 const {applyVideoCounts}=require('../cloudfunctions/fridgeApi/count-fusion');
 const rows=parse('{"candidates":[{"name":"苹果"},{"name":"梨"},{"name":"西红柿"},{"name":"番茄"},{"name":"牛肉"},{"name":"黄瓜"},{"name":"桃子"}]}');
 const raw={candidates:[
  {name:'苹果',frames:[{frame:1,ids:[1,2,2,99]},{frame:2,ids:[1,2,3]},{frame:3,ids:[1]},{frame:9,ids:[1,2,3,4]}]},
  {name:'梨',frames:[{frame:1,ids:[2,3]},{frame:2,ids:[4]}]},
  {name:'西红柿',frames:[{frame:1,ids:[4]}]},
  {name:'番茄',frames:[{frame:2,ids:[5,6]}]},
  {name:'牛肉',frames:[{frame:1,ids:[5]},{frame:2,ids:[7]}],quantity:500},
  {name:'黄瓜',frames:[]},
  {name:'桃子',frames:[{frame:3,ids:[1]}]},
 ]};
 const merged=applyVideoCounts(rows,raw,[5,7,1]);
 const byName=Object.fromEntries(merged.map(r=>[r.name,r]));
 assert.equal(merged.length,6); // 西红柿 + 番茄 deduplicated into 番茄
 // Frame 1: apple={1} (id 2 conflicts with pear), Frame 2: apple={1,2,3}, Frame 3: apple={} (id 1 conflicts with peach) -> max=3 (not sum!)
 assert.equal(byName['苹果'].quantity,3);
 assert.equal(byName['苹果'].unit,'个');
 assert.deepEqual(byName['苹果'].frameCounts,[1,3,0]);
 assert.equal(byName['苹果'].conflictCount,2);
 // Pear: frame 1={3} (1), frame 2={4} (1) -> max=1
 assert.equal(byName['梨'].quantity,1);
 assert.equal(byName['梨'].conflictCount,1);
 // Alias merged: frame 1={4} (1), frame 2={5,6} (2) -> max=2
 assert.equal(byName['番茄'].quantity,2);
 assert.deepEqual(byName['番茄'].frameCounts,[1,2,0]);
 // Uncountable keeps null quantity even when detected
 assert.equal(byName['牛肉'].quantity,null);
 assert.equal(byName['牛肉'].detectedCount,1);
 // Unboxed item has manual prompt note
 assert.equal(byName['黄瓜'].quantity,null);
 assert.match(byName['黄瓜'].countNote,/未获得可核对/);
 // Pure conflict exposes rival as alternative
 assert.equal(byName['桃子'].quantity,null);
 assert.equal(byName['桃子'].conflictCount,1);
 assert.deepEqual(byName['桃子'].alternatives,['苹果']);
});

test('video recognition batches frames into one counter call, one multi-image GLM call, and one quota credit',async()=>{
 const {VIDEO_CONSENT}=require('../cloudfunctions/fridgeApi/glm-vision');
 const calls=[];
 const f=setup({
  env:{GLM_VISION_READY:'true',ZHIPU_API_KEY:'test',COUNTING_READY:'true',COUNTING_URL:'https://counter.example/count',COUNTING_TOKEN:'video-counter-secret'},
  request:async(url,options)=>{
   calls.push({url,body:JSON.parse(options.body),timeoutMs:options.timeoutMs,auth:options.headers.Authorization});
   if(url.includes('counter.example')){
    assert.equal(options.headers.Authorization,'Bearer video-counter-secret');
    assert.equal(options.timeoutMs,8000);
    return new Response(JSON.stringify({
     engine:'instance-counter-batch',
     frames:[
      {frame:1,objects:[{id:1},{id:2}],imageBase64:f.event.data.imageBase64},
      {frame:2,objects:[{id:1},{id:2},{id:3}],imageBase64:f.event.data.imageBase64},
      {frame:3,objects:[],imageBase64:f.event.data.imageBase64},
     ]
    }));
   }
   return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({candidates:[
    {name:'苹果',frames:[{frame:1,ids:[1,2]},{frame:2,ids:[1,2,3]}]},
    {name:'牛奶',frames:[]}
   ]})}}]}));
  }
 });
 const status=await f.run({action:'vision.status'},{});
 assert.equal(status.data.videoConsentVersion,VIDEO_CONSENT);

 const img=f.event.data.imageBase64;
 const res=await f.run({action:'vision.recognize',data:{kind:'video',images:[img,img,img],counting:true,consentVersion:VIDEO_CONSENT}},{});
 assert.equal(res.ok,true);
 assert.equal(res.data.kind,'video');
 assert.equal(res.data.frames,3);
 assert.equal(res.data.countingStatus,'available');
 assert.equal(calls.length,2);
 assert.equal(calls[0].body.images.length,3);
 const glmImages=calls[1].body.messages[0].content.filter(c=>c.type==='image_url');
 assert.equal(glmImages.length,3);
 assert.equal(glmImages.every(c=>c.image_url.url===img&&!c.image_url.url.startsWith('data:')),true);
 assert.equal(f.user().glmUsage.count,1);
 assert.equal(JSON.stringify(res).includes('video-counter-secret'),false);
 assert.deepEqual(res.data.candidates.map(c=>[c.name,c.quantity]),[['苹果',3],['牛奶',null]]);
});

test('video recognition falls back to pure GLM on counter outage and validates consent/frame bounds',async()=>{
 const {VIDEO_CONSENT}=require('../cloudfunctions/fridgeApi/glm-vision');
 const f=setup({
  env:{GLM_VISION_READY:'true',ZHIPU_API_KEY:'test',COUNTING_READY:'true',COUNTING_URL:'https://counter.example/count',COUNTING_TOKEN:'secret'},
  request:async(url)=>{
   if(url.includes('counter.example'))throw Error('counter down');
   return new Response(JSON.stringify({choices:[{message:{content:'{"candidates":[{"name":"香蕉","quantity":8}]}'}}]}));
  }
 });
 const img=f.event.data.imageBase64;
 assert.equal((await f.run({action:'vision.recognize',data:{kind:'video',images:[img],consentVersion:CONSENT}},{})).error.code,'INVALID');
 assert.equal((await f.run({action:'vision.recognize',data:{kind:'video',images:[],consentVersion:VIDEO_CONSENT}},{})).error.code,'INVALID');
 assert.equal((await f.run({action:'vision.recognize',data:{kind:'video',images:[img,img,img,img,img,img],consentVersion:VIDEO_CONSENT}},{})).error.code,'INVALID');
 assert.equal((await f.run({action:'vision.recognize',data:{kind:'video',images:['not-b64!'],consentVersion:VIDEO_CONSENT}},{})).error.code,'INVALID');
 assert.equal(f.user().glmUsage,undefined);

 const bigImg=Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(102*1024)]).toString('base64'); // ~136KB each -> 4*136KB > 520KB total
 assert.equal((await f.run({action:'vision.recognize',data:{kind:'video',images:[bigImg,bigImg,bigImg,bigImg],consentVersion:VIDEO_CONSENT}},{})).error.code,'INVALID');

 const okRes=await f.run({action:'vision.recognize',data:{kind:'video',images:[img,img],counting:true,consentVersion:VIDEO_CONSENT}},{});
 assert.equal(okRes.ok,true);
 assert.equal(okRes.data.countingStatus,'unavailable');
 assert.equal(okRes.data.candidates[0].name,'香蕉');
 assert.equal(okRes.data.candidates[0].quantity,null);
 assert.match(okRes.data.candidates[0].countNote,/计数暂不可用/);
});

test('pure-GLM visual counting estimates countable items safely when external YOLO counter is not configured',async()=>{
 const {COUNT_CONSENT,VIDEO_CONSENT}=require('../cloudfunctions/fridgeApi/glm-vision');
 let seenPrompt='';
 const f=setup({
  request:async(url,options)=>{
   const body=JSON.parse(options.body);
   seenPrompt=body.messages[0].content.map(c=>c.text||'').join('\n');
   return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({candidates:[
    {name:'西红柿',count:3},
    {name:'鲜牛奶',count:2},
    {name:'黄瓜',count:2},
    {name:'五花肉',count:5},
    {name:'苹果',count:99},
    {name:'橙子',quantity:5},
    {name:'鸡蛋',count:null},
   ]})}}]}));
  }
 });
 const res=await f.run({...f.event,data:{...f.event.data,kind:'photo',counting:true,consentVersion:COUNT_CONSENT}},{});
 assert.equal(res.ok,true);
 assert.equal(res.data.countingStatus,'glm_estimated');
 assert.match(seenPrompt,/"count":2/);
 const byName=Object.fromEntries(res.data.candidates.map(c=>[c.name,c]));
 assert.deepEqual([byName['番茄'].quantity,byName['番茄'].unit,byName['番茄'].unitChosen],[3,'个',true]);
 assert.match(byName['番茄'].countNote,/AI 估数 3 个/);
 assert.deepEqual([byName['鲜牛奶'].quantity,byName['鲜牛奶'].unit],[2,'盒']);
 assert.deepEqual([byName['黄瓜'].quantity,byName['黄瓜'].unit],[2,'根']);
 // Uncountable meat strictly keeps null quantity even when model supplies count
 assert.equal(byName['五花肉'].quantity,null);
 assert.match(byName['五花肉'].countNote,/重量或份数/);
 // Out-of-bounds count, legacy quantity field, and null count stay null
 assert.equal(byName['苹果'].quantity,null);
 assert.equal(byName['橙子'].quantity,null);
 assert.equal(byName['鸡蛋'].quantity,null);
 assert.equal(byName['鸡蛋'].unit,'个');

 // Multi-frame video without YOLO also uses pure-GLM cross-frame estimation
 const vf=setup({
  request:async()=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({candidates:[{name:'香蕉',count:'4'}]})}}]}))
 });
 const vImg=vf.event.data.imageBase64;
 const vRes=await vf.run({action:'vision.recognize',data:{kind:'video',images:[vImg,vImg],counting:true,consentVersion:VIDEO_CONSENT}},{});
 assert.equal(vRes.ok,true);
 assert.equal(vRes.data.countingStatus,'glm_estimated');
 assert.deepEqual([vRes.data.candidates[0].quantity,vRes.data.candidates[0].unit],[4,'根']);
 assert.match(vRes.data.candidates[0].countNote,/AI 跨帧估数 4 根/);

 // When external YOLO counter is configured but offline, pure-GLM visual counting seamlessly takes over
 const offlineFallback=setup({
  env:{GLM_VISION_READY:'true',ZHIPU_API_KEY:'test',COUNTING_READY:'true',COUNTING_URL:'https://counter.example/count',COUNTING_TOKEN:'secret'},
  request:async(url)=>{
   if(url.includes('counter.example'))throw Error('connect ECONNREFUSED');
   return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({candidates:[{name:'苹果',count:3}]})}}]}));
  }
 });
 const offRes=await offlineFallback.run({...offlineFallback.event,data:{...offlineFallback.event.data,kind:'photo',counting:true,consentVersion:COUNT_CONSENT}},{});
 assert.equal(offRes.ok,true);
 assert.equal(offRes.data.countingStatus,'glm_estimated');
 assert.deepEqual([offRes.data.candidates[0].quantity,offRes.data.candidates[0].unit],[3,'个']);
 assert.match(offRes.data.candidates[0].countNote,/计数服务离线，AI 估数 3 个/);
});

test('pure-GLM counting honors visible container/bunch units and uncataloged items while blocking weight hallucinations',async()=>{
 const {COUNT_CONSENT}=require('../cloudfunctions/fridgeApi/glm-vision');
 const f=setup({
  request:async()=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({candidates:[
   {name:'草莓',count:1,unit:'盒'},
   {name:'牛肉',count:2,unit:'盒'},
   {name:'菠菜',count:1,unit:'把'},
   {name:'葡萄',count:2,unit:'串'},
   {name:'鲜牛奶',count:2,unit:'瓶'},
   {name:'东方树叶',count:'3瓶'},
   {name:'手工小点心',count:4},
   {name:'五花肉',count:500,unit:'g'},
   {name:'猪排骨',count:'300g'},
   {name:'生虾',count:8,unit:'个'},
   {name:'酸奶',count:200,unit:'mL'},
  ]})}}]}))
 });
 const res=await f.run({...f.event,data:{...f.event.data,kind:'photo',counting:true,consentVersion:COUNT_CONSENT}},{});
 assert.equal(res.ok,true);
 assert.equal(res.data.countingStatus,'glm_estimated');
 const byName=Object.fromEntries(res.data.candidates.map(c=>[c.name,c]));
 assert.deepEqual([byName['草莓'].quantity,byName['草莓'].unit],[1,'盒']);
 assert.deepEqual([byName['牛肉'].quantity,byName['牛肉'].unit],[2,'盒']);
 assert.deepEqual([byName['菠菜'].quantity,byName['菠菜'].unit],[1,'把']);
 assert.deepEqual([byName['葡萄'].quantity,byName['葡萄'].unit],[2,'串']);
 assert.deepEqual([byName['鲜牛奶'].quantity,byName['鲜牛奶'].unit],[2,'瓶']);
 assert.deepEqual([byName['东方树叶'].quantity,byName['东方树叶'].unit],[3,'瓶']);
 assert.deepEqual([byName['手工小点心'].quantity,byName['手工小点心'].unit],[4,'个']);
 // Fabricated weights/volumes and loose uncountable piece counts remain strictly rejected
 assert.equal(byName['五花肉'].quantity,null);
 assert.equal(byName['猪排骨'].quantity,null);
 assert.equal(byName['生虾'].quantity,null);
 assert.equal(byName['酸奶'].quantity,null);
});
