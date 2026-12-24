import {makeAuthority} from './authority.mjs';
import {openStore} from './store.mjs';
import {makeCiba,makeStripeSandbox} from './providers.mjs';
import {makeServer} from './server.mjs';
import {CATALOG} from './catalog.mjs';
const e=process.env,port=Number(e.PORT||4262);
if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Choose a local non-privileged port.');
for(const name of ['AUTH0_ISSUER','AUTH0_AUDIENCE','AUTH0_AGENT_CLIENT_ID','AUTH0_CIBA_CLIENT_ID','AUTH0_CIBA_CLIENT_SECRET','AUTH0_TEST_BUYER_SUB','STRIPE_SECRET_KEY'])
 if(!e[name]||e[name].includes('YOUR_')||e[name].includes('REPLACE'))throw Error('Missing authorized development configuration: '+name);
const authorize=makeAuthority({issuer:e.AUTH0_ISSUER,audience:e.AUTH0_AUDIENCE,agentClient:e.AUTH0_AGENT_CLIENT_ID,
 cibaClient:e.AUTH0_CIBA_CLIENT_ID,allowedBuyer:e.AUTH0_TEST_BUYER_SUB});
const ciba=makeCiba({issuer:e.AUTH0_ISSUER,audience:e.AUTH0_AUDIENCE,clientId:e.AUTH0_CIBA_CLIENT_ID,clientSecret:e.AUTH0_CIBA_CLIENT_SECRET});
const priceIds=Object.fromEntries(Object.entries(CATALOG).map(([sku,item])=>[sku,e[item.env]]));
const checkout=makeStripeSandbox({key:e.STRIPE_SECRET_KEY,priceIds,origin:'http://127.0.0.1:'+port});
const store=openStore(e.SQLITE_PATH||'./sandbox-orders.sqlite');
const server=makeServer({store,authorize,ciba,checkout});
server.listen(port,'127.0.0.1',()=>console.log('Development-only API ready on loopback port '+port));
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close(()=>store.close()));
