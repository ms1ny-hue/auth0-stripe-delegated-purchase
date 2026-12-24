import {fixtureIdentity} from '../src/fixture.mjs';
import {openStore} from '../src/store.mjs';
import {makeServer} from '../src/server.mjs';
const identity=await fixtureIdentity();
const store=openStore();
let effects=0;
const checkout=async()=>{effects++;return {id:'cs_test_fixture_only',url:'https://checkout.fixture.invalid/session'};};
const server=makeServer({store,authorize:identity.authorize,checkout,fixtureBuyerApproval:true});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const root='http://127.0.0.1:'+server.address().port;
const agent=await identity.token('agent'),buyer=await identity.token('buyer');
async function call(route,body,token=agent){
 const result=await fetch(root+route,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
 return {status:result.status,...await result.json()};
}
try{
 console.log('LOCAL FIXTURE: actual RS256 token verification and SQLite grants; synthetic checkout, no payment.');
 const order=await call('/proposals',{sku:'workshop-seat',quantity:1,maxCents:3000});
 console.log('Server quote:',order.quote.label,order.quote.totalCents+' cents',order.state);
 const path='/proposals/'+order.id;
 console.log('Checkout before approval:',(await call(path+'/checkout',{digest:order.digest})).error);
 console.log('Agent attempting buyer approval:',(await call(path+'/decision',{digest:order.digest,decision:'approve'})).error);
 console.log('Independent buyer approval:',(await call(path+'/decision',{digest:order.digest,decision:'approve'},buyer)).state);
 console.log('Changed quote rejected:',(await call(path+'/checkout',{digest:'different-quote'})).error);
 console.log('Checkout created:',(await call(path+'/checkout',{digest:order.digest})).sessionId);
 console.log('Repeated redemption reuses session:',(await call(path+'/checkout',{digest:order.digest})).reused);
 console.log('Checkout adapter effects:',effects);
}finally{await new Promise(r=>server.close(r));store.close();}
