import Stripe from 'stripe';
import {CATALOG,MERCHANT} from './catalog.mjs';
import {Denial} from './authority.mjs';

export function makeStripeSandbox({key,priceIds,origin,stripeClient}){
 if(!stripeClient&&(!/^sk_test_/.test(key??'')||key.includes('REPLACE')))throw Error('Only an authorized Stripe test key is allowed.');
 if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))throw Error('This starter uses local return URLs only.');
 const stripe=stripeClient??new Stripe(key,{timeout:5000,maxNetworkRetries:0});
 return async function checkout(quote,idempotencyKey){
  const item=CATALOG[quote.sku], priceId=priceIds[quote.sku];
  if(!item||typeof priceId!=='string'||!/^price_/.test(priceId)||priceId.includes('REPLACE'))throw new Denial('missing_test_price',502);
  if(quote.merchant!==MERCHANT||quote.currency!=='usd'||quote.unitCents!==item.cents||quote.totalCents!==item.cents*quote.quantity)
   throw new Denial('invalid_quote',400);
  const price=await stripe.prices.retrieve(priceId);
  if(price.livemode!==false||!price.active||price.type!=='one_time'||price.currency!==quote.currency||price.unit_amount!==quote.unitCents)
   throw new Denial('configured_price_mismatch',409);
  const session=await stripe.checkout.sessions.create({
   mode:'payment',line_items:[{price:priceId,quantity:quote.quantity}],
   client_reference_id:quote.orderId,metadata:{delegated_order:quote.orderId},
   adaptive_pricing:{enabled:false},automatic_tax:{enabled:false},allow_promotion_codes:false,
   success_url:origin+'/return',cancel_url:origin+'/cancel'
  },{idempotencyKey});
  if(session.livemode!==false||!session.id?.startsWith('cs_test_')||
     typeof session.url!=='string'||new URL(session.url).origin!=='https://checkout.stripe.com')
   throw new Denial('invalid_sandbox_session',502);
  return {id:session.id,url:session.url};
 };
}

export function cibaBinding(request){
 const q=request.quote;
 // Merchant, product, quantity, currency and total are server-controlled values.
 // Full SHA-256 equality is enforced in the store; this short suffix is only a human display reference.
 const message='Approve '+q.quantity+'x '+q.label+' USD '+(q.totalCents/100).toFixed(2)+' '+q.merchant+' #'+request.digest.slice(0,8);
 if(message.length>64||!/^[A-Za-z0-9 +_.,:#-]+$/.test(message))throw Error('Approval display exceeds Auth0 binding constraints.');
 return message;
}
export function makeCiba({issuer,audience,clientId,clientSecret,fetcher=fetch}){
 const u=new URL(issuer);
 if(u.protocol!=='https:'||u.pathname!=='/'||u.username||u.password||u.search||u.hash||!audience||!clientId||!clientSecret||clientSecret.includes('REPLACE'))throw Error('Configure isolated Auth0 CIBA client.');
 async function form(path,args){
  const r=await fetcher(new URL(path,issuer),{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,...args}),redirect:'error',signal:AbortSignal.timeout(10000)});
  const body=await r.json().catch(()=>({}));
  return {ok:r.ok,body,retryAfter:Number(r.headers.get('retry-after'))||0};
 }
 return {
  async start(request){
   if(request.expiresIn<5)throw new Denial('proposal_expired',409);
   const {ok,body}=await form('/bc-authorize',{
    login_hint:JSON.stringify({format:'iss_sub',iss:issuer,sub:request.sub}),
    binding_message:cibaBinding(request),scope:'openid purchase:approve',audience,
    requested_expiry:String(Math.min(300,request.expiresIn))});
   if(!ok)throw new Denial('ciba_start_failed',502);
   return {authReqId:body.auth_req_id,expiresIn:body.expires_in,interval:body.interval??5};
  },
  async poll(authReqId){
   const {ok,body,retryAfter}=await form('/oauth/token',{grant_type:'urn:openid:params:grant-type:ciba',auth_req_id:authReqId});
   if(ok){
    if(body.token_type?.toLowerCase()!=='bearer'||typeof body.access_token!=='string')throw new Denial('invalid_ciba_token_response',502);
    return {status:'approved',accessToken:body.access_token};
   }
   if(body.error==='authorization_pending')return {status:'pending',retryMs:Math.max(0,retryAfter*1000)};
   if(body.error==='slow_down')return {status:'pending',slowDown:true,retryMs:Math.max(10000,retryAfter*1000,Number(body.interval||0)*1000)};
   if(['access_denied','expired_token','invalid_grant'].includes(body.error))return {status:'not_approved'};
   throw new Denial('ciba_poll_failed',502);
  }
 };
}
