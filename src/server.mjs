import {createServer} from 'node:http';
import {Denial} from './authority.mjs';
import {CATALOG,LIMIT_CENTS,MERCHANT} from './catalog.mjs';

function bearer(req){
 const m=/^Bearer ([^\s]+)$/.exec(req.headers.authorization??'');
 if(!m)throw new Denial('invalid_token',401);
 return m[1];
}
async function body(req,allowed){
 const parts=[];let n=0;
 for await(const chunk of req){n+=chunk.length;if(n>16000)throw new Denial('request_too_large',413);parts.push(chunk);}
 let data;try{data=JSON.parse(Buffer.concat(parts).toString());}catch{throw new Denial('invalid_json',400);}
 if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).some(k=>!allowed.includes(k)))throw new Denial('unexpected_fields',400);
 return data;
}

export function makeServer({store,authorize,checkout,ciba=null,fixtureBuyerApproval=false,clock=()=>Date.now()}){
 return createServer(async(req,res)=>{
  const send=(status,result)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(result));};
  try{
   const path=new URL(req.url,'http://localhost').pathname;
   if(req.method==='GET'&&path==='/catalog')return send(200,{merchant:MERCHANT,maxCents:LIMIT_CENTS,items:Object.entries(CATALOG).map(([sku,{label,cents}])=>({sku,label,cents}))});
   if(req.method==='GET'&&['/return','/cancel'].includes(path))return send(200,{message:'Hosted Checkout return. Payment not verified; this starter does not fulfill orders.'});
   if(req.method==='POST'&&path==='/proposals'){
    const actor=await authorize(bearer(req),'propose',clock());
    return send(201,store.propose(actor,await body(req,['sku','quantity','maxCents'])));
   }
   const m=/^\/proposals\/([a-f0-9-]{36})(?:\/(decision|checkout|ciba-start|ciba-poll))?$/.exec(path);
   if(!m)return send(404,{error:'not_found'});
   const [,id,action]=m;
   if(!action&&req.method==='GET'){
    const token=bearer(req);
    try{return send(200,store.view(id,await authorize(token,'propose',clock())));}
    catch(err){if(!fixtureBuyerApproval||!(err instanceof Denial))throw err;}
    return send(200,store.view(id,await authorize(token,'buyer',clock()),false));
   }
   if(req.method!=='POST')return send(405,{error:'method_not_allowed'});
   if(action==='decision'){
    if(!fixtureBuyerApproval)return send(404,{error:'not_found'});
    const buyer=await authorize(bearer(req),'buyer',clock());
    const data=await body(req,['digest','decision']);
    return send(200,store.decide(id,buyer,data.digest,data.decision));
   }
   if(action==='ciba-start'){
    if(!ciba)return send(404,{error:'not_found'});
    const agent=await authorize(bearer(req),'propose',clock());
    const data=await body(req,['digest']);
    const request=store.startCiba(id,agent,data.digest);
    // If Auth0 start has an ambiguous outcome, stay ciba_starting and never send a second push automatically.
    const result=await ciba.start(request);
    return send(202,store.bindCiba(id,result));
   }
   if(action==='ciba-poll'){
    if(!ciba)return send(404,{error:'not_found'});
    const agent=await authorize(bearer(req),'propose',clock());
    const data=await body(req,['digest']);
    const request=store.claimCibaPoll(id,agent,data.digest);
    if(request.expired)return send(409,{error:'approval_expired'});
    const result=await ciba.poll(request.authReqId);
    let approvalActor=null;
    if(result.status==='approved')approvalActor=await authorize(result.accessToken,'ciba',clock());
    return send(200,store.finishCibaPoll(id,request.authReqId,result,approvalActor));
   }
   if(action==='checkout'){
    const agent=await authorize(bearer(req),'redeem',clock());
    const data=await body(req,['digest']);
    const claim=store.claimCheckout(id,agent,data.digest);
    if(claim.done)return send(200,{sessionId:claim.sessionId,url:claim.url,reused:true});
    try{
     const result=await checkout(claim.quote,claim.key);
     return send(200,store.finishCheckout(id,claim.nonce,result));
    }catch(err){store.checkoutUncertain(id,claim.nonce);throw err;}
   }
   return send(404,{error:'not_found'});
  }catch(err){
   if(err instanceof Denial)return send(err.status,{error:err.code});
   // Do not leak token, buyer identifier, provider payload, API key, or Checkout URL to logs.
   return send(503,{error:'retryable_or_operator_review'});
  }
 });
}
