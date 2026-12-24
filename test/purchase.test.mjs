import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPair} from 'jose';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fixtureIdentity} from '../src/fixture.mjs';
import {openStore,GRANT_TTL,PROPOSAL_TTL} from '../src/store.mjs';
import {makeServer} from '../src/server.mjs';
import {makeCiba,cibaBinding,makeStripeSandbox} from '../src/providers.mjs';

const baseInput={sku:'workshop-seat',quantity:1,maxCents:3000};
const fixtureSession={id:'cs_test_fixture_only',url:'https://checkout.fixture.invalid/session'};
async function app(t,{checkout,ciba=null,fixtureBuyerApproval=true,path=':memory:'}={}){
 let now=Date.now();
 const clock=()=>now;
 const identity=await fixtureIdentity(clock);
 const store=openStore(path,clock);
 const calls=[];
 const server=makeServer({store,authorize:identity.authorize,checkout:checkout??(async(q,key)=>{
  calls.push({q,key});await new Promise(r=>setTimeout(r,30));return fixtureSession;
 }),clock,ciba,fixtureBuyerApproval});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(async()=>{await new Promise(r=>server.close(r));store.close();});
 const root='http://127.0.0.1:'+server.address().port;
 const agent=await identity.token('agent'),buyer=await identity.token('buyer');
 async function request(route,data,token=agent){
  const res=await fetch(root+route,{method:data===undefined?'GET':'POST',
   headers:{'Authorization':'Bearer '+token,'content-type':'application/json'},
   ...(data===undefined?{}:{body:JSON.stringify(data)})});
  return {status:res.status,data:await res.json()};
 }
 const propose=(data=baseInput,token=agent)=>request('/proposals',data,token);
 const decision=(p,d='approve',token=buyer,hash=p.digest)=>request('/proposals/'+p.id+'/decision',{digest:hash,decision:d},token);
 const redeem=(p,hash=p.digest,token=agent)=>request('/proposals/'+p.id+'/checkout',{digest:hash},token);
 return {request,propose,decision,redeem,identity,store,calls,agent,buyer,advance:n=>now+=n,clock};
}

test('real JOSE verification rejects malformed, forged signature, wrong issuer, audience, expired and missing-exp JWTs',async(t)=>{
 const a=await app(t);
 const {privateKey}=await generateKeyPair('RS256');
 const now=Math.floor(a.clock()/1000);
 const candidates=['malformed',await a.identity.token('agent',{},privateKey),
  await a.identity.token('agent',{iss:'https://other.invalid/'}),
  await a.identity.token('agent',{aud:'wrong-api'}),
  await a.identity.token('agent',{exp:now-1}),
  await a.identity.token('agent',{exp:undefined})];
 for(const token of candidates)assert.equal((await a.propose(baseInput,token)).status,401);
 assert.equal((await a.propose()).status,201);
});
test('scope, application ID and subject independently matter',async(t)=>{
 const a=await app(t);
 for(const claims of [{scope:'purchase:redeem'},{azp:'rogue-client'},{sub:'fixture|other'}]){
  const token=await a.identity.token('agent',claims);
  assert.equal((await a.propose(baseInput,token)).status,403);
 }
 assert.equal((await a.propose(baseInput,a.buyer)).status,403);
});
test('budget and server-owned price, currency, merchant, total cannot be overridden',async(t)=>{
 const a=await app(t);
 assert.equal((await a.propose({...baseInput,maxCents:2799})).data.error,'budget_exceeded');
 assert.equal((await a.propose({...baseInput,maxCents:6001})).data.error,'invalid_purchase_bounds');
 assert.equal((await a.propose({...baseInput,quantity:0})).status,400);
 assert.equal((await a.propose({...baseInput,totalCents:1})).status,400);
 assert.equal((await a.propose({...baseInput,merchant:'another-store'})).status,400);
 assert.equal((await a.propose({...baseInput,currency:'eur'})).status,400);
 assert.equal((await a.propose({...baseInput,sku:'__proto__'})).status,400);
 const p=(await a.propose()).data;assert.equal(p.quote.totalCents,2800);assert.equal(p.quote.currency,'usd');
});
test('only independent buyer token can approve exact quote, unapproved checkout blocked',async(t)=>{
 const a=await app(t);const p=(await a.propose()).data;
 assert.equal((await a.redeem(p)).data.error,'approval_required');
 assert.equal((await a.decision(p,'approve',a.agent)).status,403);
 assert.equal((await a.decision(p,'approve',a.buyer,'bad-digest')).data.error,'quote_changed');
 assert.equal((await a.decision(p)).data.state,'approved');
 assert.equal((await a.redeem(p,'bad-digest')).data.error,'quote_changed');
 assert.equal((await a.decision(p)).data.error,'not_pending');
 assert.equal((await a.redeem(p,p.digest,a.buyer)).status,403);
 assert.equal(a.calls.length,0);
});
test('concurrent redemption plus repeat returns one hosted Checkout Session and one provider effect',async(t)=>{
 const a=await app(t);const p=(await a.propose()).data;
 await a.decision(p);
 const results=await Promise.all(Array.from({length:16},()=>a.redeem(p)));
 assert.equal(a.calls.length,1);
 assert.equal(results.filter(r=>r.status===200&&r.data.reused===false).length,1);
 assert.ok(results.every(r=>r.status===200||r.data.error==='checkout_in_flight'));
 const replay=await a.redeem(p);assert.equal(replay.data.reused,true);assert.equal(replay.data.sessionId,fixtureSession.id);
 assert.equal(a.calls.length,1);
 assert.equal(a.store.audit(p.id).filter(e=>e.action==='one_checkout_created').length,1);
});
test('denied, expired proposal and expired grant cannot create checkout',async(t)=>{
 const a=await app(t);
 const denied=(await a.propose()).data;await a.decision(denied,'deny');
 assert.equal((await a.redeem(denied)).data.error,'approval_required');
 const proposed=(await a.propose()).data;a.advance(PROPOSAL_TTL+1);
 const buyer2=await a.identity.token('buyer');
 assert.equal((await a.decision(proposed,'approve',buyer2)).data.error,'proposal_expired');
 const p=(await a.propose()).data;await a.decision(p,'approve',buyer2);a.advance(GRANT_TTL+1);
 const agent2=await a.identity.token('agent');
 assert.equal((await a.redeem(p,p.digest,agent2)).data.error,'grant_expired');
 assert.equal(a.calls.length,0);
});
test('uncertain provider outcome retries same idempotency key and exact quote, not a fresh grant',async(t)=>{
 const keys=[],quotes=[];
 const a=await app(t,{checkout:async(q,key)=>{keys.push(key);quotes.push(q);if(keys.length===1)throw Error('fixture lost response');return fixtureSession;}});
 const p=(await a.propose()).data;await a.decision(p);
 assert.equal((await a.redeem(p)).status,503);
 const second=await a.redeem(p);assert.equal(second.status,200);
 assert.deepEqual(keys,[keys[0],keys[0]]);assert.deepEqual(quotes,[quotes[0],quotes[0]]);
 assert.equal((await a.redeem(p)).data.reused,true);assert.equal(keys.length,2);
});
test('durable reservation and recorded checkout survive SQLite close and reopen',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'delegated-fixture-'));
 const path=join(dir,'db.sqlite'),now=Date.now(),clock=()=>now;
 const id=await fixtureIdentity(clock),agent=await id.authorize(await id.token('agent'),'propose',now),
  buyer=await id.authorize(await id.token('buyer'),'buyer',now);
 let store=openStore(path,clock);
 try{
  const p=store.propose(agent,baseInput);store.decide(p.id,buyer,p.digest,'approve');
  const claim=store.claimCheckout(p.id,agent,p.digest);
  store.finishCheckout(p.id,claim.nonce,fixtureSession);store.close();
  store=openStore(path,clock);
  const replay=store.claimCheckout(p.id,agent,p.digest);
  assert.equal(replay.done,true);assert.equal(replay.sessionId,fixtureSession.id);
 }finally{store.close();await rm(dir,{recursive:true,force:true});}
});
test('real CIBA adapter sends exact binding message and trusts no caller-supplied request ID; token is verified server-side',async(t)=>{
 let identity;
 let next='pending';const calls=[];
 const ciba={
  async start(request){calls.push(request);return {authReqId:'auth-req-fixture',expiresIn:200,interval:5};},
  async poll(id){assert.equal(id,'auth-req-fixture');return next==='pending'?{status:'pending',retryMs:10000}:
    {status:'approved',accessToken:await identity.token('ciba')};}
 };
 const a=await app(t,{ciba,fixtureBuyerApproval:false});identity=a.identity;
 const p=(await a.propose()).data;
 assert.equal((await a.decision(p)).status,404);
 const url='/proposals/'+p.id;
 assert.equal((await a.request(url+'/ciba-start',{digest:p.digest,sub:'other'})).status,400);
 assert.equal((await a.request(url+'/ciba-start',{digest:p.digest})).status,202);
 assert.equal(calls[0].sub,identity.buyer);assert.match(cibaBinding(calls[0]),/1x Workshop seat USD 28.00 Demo Store/);
 assert.equal((await a.request(url+'/ciba-start',{digest:p.digest})).status,409);
 assert.equal((await a.request(url+'/ciba-poll',{digest:p.digest})).status,429);
 a.advance(5000);assert.equal((await a.request(url+'/ciba-poll',{digest:p.digest,authReqId:'foreign'})).status,400);
 assert.equal((await a.request(url+'/ciba-poll',{digest:p.digest})).data.state,'ciba_pending');
 a.advance(9999);assert.equal((await a.request(url+'/ciba-poll',{digest:p.digest})).status,429);
 a.advance(1);next='approved';
 assert.equal((await a.request(url+'/ciba-poll',{digest:p.digest})).data.state,'approved');
 assert.equal((await a.redeem(p)).status,200);
});
test('wrong CIBA token client or subject cannot approve',async(t)=>{
 let identity;const ciba={start:async()=>({authReqId:'other-fixture',expiresIn:100,interval:1}),poll:async()=>({status:'approved',accessToken:await identity.token('buyer')})};
 const a=await app(t,{ciba,fixtureBuyerApproval:false});identity=a.identity;
 const p=(await a.propose()).data;const route='/proposals/'+p.id;
 await a.request(route+'/ciba-start',{digest:p.digest});a.advance(1000);
 assert.equal((await a.request(route+'/ciba-poll',{digest:p.digest})).status,403);
 assert.equal((await a.redeem(p)).data.error,'approval_required');
});
test('CIBA HTTP requests respect the documented endpoints and poll outcomes; no external calls',async()=>{
 const requests=[];let i=0;
 const fetcher=async(url,opts)=>{
  requests.push({url:url.pathname,fields:Object.fromEntries(opts.body)});
  const responses=[
   new Response(JSON.stringify({auth_req_id:'id',expires_in:300,interval:5})),
   new Response(JSON.stringify({error:'slow_down'}),{status:400,headers:{'Retry-After':'11'}}),
   new Response(JSON.stringify({error:'access_denied'}),{status:400})
  ];return responses[i++];
 };
 const ciba=makeCiba({issuer:'https://tenant.fixture.invalid/',audience:'fixture-api',clientId:'fixture-app',clientSecret:'synthetic-local-only',fetcher});
 const request={sub:'fixture|buyer',digest:'abcdef123456789',expiresIn:200,quote:{quantity:1,label:'Desk lamp',totalCents:3900,merchant:'Demo Store'}};
 assert.equal((await ciba.start(request)).authReqId,'id');
 assert.equal((await ciba.poll('id')).retryMs,11000);assert.equal((await ciba.poll('id')).status,'not_approved');
 assert.equal(requests[0].url,'/bc-authorize');assert.equal(requests[0].fields.requested_expiry,'200');
 assert.equal(JSON.parse(requests[0].fields.login_hint).sub,request.sub);
 assert.equal(requests[1].url,'/oauth/token');assert.equal(requests[1].fields.grant_type,'urn:openid:params:grant-type:ciba');
});
test('Stripe sandbox adapter checks fixed price, forbids live key, and passes immutable quote with stable idempotency key',async()=>{
 assert.throws(()=>makeStripeSandbox({key:'sk_live_dont_use',origin:'http://127.0.0.1:4262'}),/test key/);
 const calls=[];let cents=2800;
 const stripeClient={prices:{retrieve:async()=>({livemode:false,active:true,type:'one_time',currency:'usd',unit_amount:cents})},
 checkout:{sessions:{create:async(params,opts)=>{calls.push({params,opts});return {id:'cs_test_fake',url:'https://checkout.stripe.com/c/pay/cs_test_fake',livemode:false};}}}};
 const adapter=makeStripeSandbox({stripeClient,origin:'http://127.0.0.1:4262',priceIds:{'workshop-seat':'price_demo'}});
 const q={orderId:'order-fixture',merchant:'Demo Store',sku:'workshop-seat',unitCents:2800,totalCents:2800,quantity:1,currency:'usd'};
 assert.equal((await adapter(q,'delegated-order:fixture')).id,'cs_test_fake');
 assert.equal(calls[0].opts.idempotencyKey,'delegated-order:fixture');assert.deepEqual(calls[0].params.line_items,[{price:'price_demo',quantity:1}]);
 cents=2799;await assert.rejects(()=>adapter(q,'key'),/configured_price_mismatch/);assert.equal(calls.length,1);
});
