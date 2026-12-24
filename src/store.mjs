import {DatabaseSync} from 'node:sqlite';
import {randomUUID,createHash} from 'node:crypto';
import {Denial} from './authority.mjs';
import {CATALOG,MERCHANT,LIMIT_CENTS} from './catalog.mjs';
export const PROPOSAL_TTL=5*60_000, GRANT_TTL=2*60_000, CHECKOUT_LEASE=30_000;
export const digest=quote=>createHash('sha256').update(JSON.stringify(quote)).digest('hex');
const quoteOf=row=>JSON.parse(row.quote);
const safe=row=>({id:row.id,quote:quoteOf(row),digest:row.digest,state:row.state,
  proposalExpiresAt:row.expires,grantExpiresAt:row.grant_expires,sessionId:row.session_id??null,
  ...(row.state==='ciba_pending'?{nextPollAt:row.next_poll,approvalRequestExpiresAt:row.ciba_expires,pollIntervalMs:row.poll_interval}:{})});
export function openStore(path=':memory:',clock=()=>Date.now()){
 const db=new DatabaseSync(path);
 db.exec(`PRAGMA busy_timeout=4000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS orders(
 id TEXT PRIMARY KEY, buyer TEXT NOT NULL, agent TEXT NOT NULL,
 quote TEXT NOT NULL, digest TEXT NOT NULL, state TEXT NOT NULL
 CHECK(state IN ('proposed','ciba_starting','ciba_pending','approved','denied','expired','checkout_pending','checkout_created')),
 expires INTEGER NOT NULL, grant_expires INTEGER, approval_channel TEXT,
 session_id TEXT UNIQUE, session_url TEXT, checkout_nonce TEXT, lease_until INTEGER,
 auth_req_id TEXT UNIQUE, ciba_expires INTEGER, next_poll INTEGER, poll_interval INTEGER
 );
 CREATE TABLE IF NOT EXISTS history(
 seq INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL,
 action TEXT NOT NULL, happened INTEGER NOT NULL, FOREIGN KEY(order_id) REFERENCES orders(id)
 );`);
 const get=id=>db.prepare('SELECT * FROM orders WHERE id=?').get(id);
 const log=(id,action)=>db.prepare('INSERT INTO history(order_id,action,happened) VALUES(?,?,?)').run(id,action,clock());
 function tx(fn){db.exec('BEGIN IMMEDIATE');try{const v=fn();db.exec('COMMIT');return v;}catch(e){db.exec('ROLLBACK');throw e;}}
 function own(id,actor,agentOnly=true){
  const row=get(id);
  if(!row||row.buyer!==actor.sub||(agentOnly&&row.agent!==actor.client))throw new Denial('not_found',404);
  return row;
 }
 function timely(row){
  if(clock()>=row.expires)throw new Denial('proposal_expired',409);
 }
 function exact(row,hash){if(typeof hash!=='string'||hash!==row.digest)throw new Denial('quote_changed',409);}
 function transitionApproval(row,channel,approve,grantLimit){
  const g=approve?Math.min(row.expires,clock()+GRANT_TTL,grantLimit):null;
  if(approve&&g<=clock())throw new Denial('approval_expired',409);
  db.prepare('UPDATE orders SET state=?,grant_expires=?,approval_channel=? WHERE id=?').run(approve?'approved':'denied',g,channel,row.id);
  log(row.id,approve?'human_approved_exact_quote':'not_approved');
  return safe(get(row.id));
 }
 return {
  close:()=>db.close(),
  propose(actor,input){
   const {sku,quantity,maxCents}=input??{};
   if(Object.keys(input??{}).some(k=>!['sku','quantity','maxCents'].includes(k)))throw new Denial('unexpected_fields',400);
   const item=Object.hasOwn(CATALOG,sku)?CATALOG[sku]:null;
   if(!item||!Number.isInteger(quantity)||quantity<1||quantity>3||!Number.isInteger(maxCents)||maxCents<1||maxCents>LIMIT_CENTS)
    throw new Denial('invalid_purchase_bounds',400);
   if(item.cents*quantity>maxCents)throw new Denial('budget_exceeded');
   const id=randomUUID(), quote={orderId:id,merchant:MERCHANT,sku,label:item.label,quantity,
      unitCents:item.cents,totalCents:item.cents*quantity,currency:'usd',budgetCents:maxCents};
   return tx(()=>{db.prepare("INSERT INTO orders(id,buyer,agent,quote,digest,state,expires) VALUES(?,?,?,?,?,'proposed',?)")
    .run(id,actor.sub,actor.client,JSON.stringify(quote),digest(quote),clock()+PROPOSAL_TTL);
    log(id,'server_quote_created');return safe(get(id));});
  },
  view(id,actor,agentOnly=true){return safe(own(id,actor,agentOnly));},
  decide(id,buyer,hash,decision){
   return tx(()=>{const row=own(id,buyer,false);timely(row);exact(row,hash);
    if(row.state!=='proposed')throw new Denial('not_pending',409);
    if(!['approve','deny'].includes(decision))throw new Denial('invalid_decision',400);
    return transitionApproval(row,'independent_buyer_token',decision==='approve',buyer.tokenExpiresAt);});
  },
  startCiba(id,agent,hash){
   return tx(()=>{const row=own(id,agent);timely(row);exact(row,hash);
    if(row.state!=='proposed')throw new Denial('not_pending',409);
    db.prepare("UPDATE orders SET state='ciba_starting' WHERE id=?").run(id);
    log(id,'ciba_requested');return {id,sub:row.buyer,quote:quoteOf(row),digest:row.digest,
      expiresIn:Math.floor((row.expires-clock())/1000)};});
  },
  bindCiba(id,providerResult){
   return tx(()=>{const row=get(id);
    if(!row||row.state!=='ciba_starting')throw new Denial('not_pending',409);
    const {authReqId,expiresIn,interval}=providerResult;
    if(typeof authReqId!=='string'||!authReqId||authReqId.length>12000||
       !Number.isInteger(expiresIn)||expiresIn<1||!Number.isInteger(interval)||interval<1||interval>300)
     throw new Denial('invalid_ciba_response',502);
    db.prepare("UPDATE orders SET state='ciba_pending',auth_req_id=?,ciba_expires=?,next_poll=?,poll_interval=? WHERE id=?")
      .run(authReqId,Math.min(row.expires,clock()+expiresIn*1000),clock()+interval*1000,interval*1000,id);
    return safe(get(id));});
  },
  claimCibaPoll(id,agent,hash){
   return tx(()=>{const row=own(id,agent);exact(row,hash);
    if(row.state!=='ciba_pending')throw new Denial('not_pending',409);
    if(clock()>=row.ciba_expires||clock()>=row.expires){
      db.prepare("UPDATE orders SET state='expired' WHERE id=?").run(id);log(id,'approval_expired');
      return {expired:true};
    }
    if(clock()<row.next_poll)throw new Denial('poll_too_soon',429);
    db.prepare('UPDATE orders SET next_poll=? WHERE id=?').run(clock()+Math.max(row.poll_interval,15000),id);
    return {authReqId:row.auth_req_id,sub:row.buyer};});
  },
  finishCibaPoll(id,authReqId,result,approvalActor){
   return tx(()=>{const row=get(id);
    if(!row||row.state!=='ciba_pending'||row.auth_req_id!==authReqId)throw new Denial('not_pending',409);
    if(clock()>=row.ciba_expires||clock()>=row.expires){
     db.prepare("UPDATE orders SET state='expired' WHERE id=?").run(id);log(id,'approval_expired');return safe(get(id));}
    if(result.status==='pending'){
     const interval=Math.min(300000,Math.max(row.poll_interval+(result.slowDown?5000:0),result.retryMs??0));
     // Keep any outstanding lease and the provider's minimum interval.
     db.prepare('UPDATE orders SET next_poll=?,poll_interval=? WHERE id=?').run(clock()+interval,interval,id);
     return safe(get(id));
    }
    if(result.status==='not_approved'){
     return transitionApproval(row,'auth0_ciba',false,clock());
    }
    if(result.status!=='approved'||!approvalActor||approvalActor.sub!==row.buyer)throw new Denial('invalid_ciba_approval');
    return transitionApproval(row,'auth0_ciba',true,approvalActor.tokenExpiresAt);});
  },
  claimCheckout(id,agent,hash){
   return tx(()=>{const row=own(id,agent);exact(row,hash);
    if(row.state==='checkout_created')return {done:true,sessionId:row.session_id,url:row.session_url,reused:true};
    if(!['approved','checkout_pending'].includes(row.state))throw new Denial('approval_required');
    if(clock()>=row.grant_expires)throw new Denial('grant_expired',409);
    if(row.state==='checkout_pending'&&clock()<row.lease_until)throw new Denial('checkout_in_flight',409);
    const nonce=randomUUID();
    db.prepare("UPDATE orders SET state='checkout_pending',checkout_nonce=?,lease_until=? WHERE id=?")
      .run(nonce,clock()+CHECKOUT_LEASE,id);log(id,'checkout_grant_reserved');
    return {done:false,nonce,quote:quoteOf(row),key:'delegated-order:'+id};
   });
  },
  finishCheckout(id,nonce,result){
   return tx(()=>{const row=get(id);
    if(row?.state==='checkout_created')return {sessionId:row.session_id,url:row.session_url,reused:true};
    if(!row||row.state!=='checkout_pending'||row.checkout_nonce!==nonce)throw new Denial('checkout_claim_lost',409);
    if(typeof result.id!=='string'||!result.id.startsWith('cs_test_')||typeof result.url!=='string')throw new Denial('invalid_sandbox_session',502);
    db.prepare("UPDATE orders SET state='checkout_created',session_id=?,session_url=?,lease_until=NULL WHERE id=?")
     .run(result.id,result.url,id);log(id,'one_checkout_created');
    return {sessionId:result.id,url:result.url,reused:false};});
  },
  checkoutUncertain(id,nonce){
   return tx(()=>{const row=get(id);
    if(row?.state==='checkout_pending'&&row.checkout_nonce===nonce){
     db.prepare('UPDATE orders SET lease_until=? WHERE id=?').run(clock(),id);log(id,'checkout_uncertain_retry_same_key');
    }});
  },
  audit(id){return db.prepare('SELECT action,happened FROM history WHERE order_id=? ORDER BY seq').all(id);}
 };
}
