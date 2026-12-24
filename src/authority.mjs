import {createRemoteJWKSet,jwtVerify} from 'jose';
export class Denial extends Error {
 constructor(code,status=403){super(code);this.code=code;this.status=status;}
}
export function makeAuthority({issuer,audience,agentClient,buyerClient,cibaClient,allowedBuyer,keySet}){
 const url=new URL(issuer);
 if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/')throw Error('Issuer must be the configured HTTPS tenant origin with trailing slash.');
 if(!audience||!agentClient||!allowedBuyer||new Set([agentClient,buyerClient,cibaClient].filter(Boolean)).size!==[agentClient,buyerClient,cibaClient].filter(Boolean).length)
  throw Error('Configure distinct actor client IDs and one authorized test buyer.');
 const keys=keySet??createRemoteJWKSet(new URL('.well-known/jwks.json',issuer));
 const roles={
  propose:[agentClient,'purchase:propose'],redeem:[agentClient,'purchase:redeem'],
  buyer:[buyerClient,'purchase:approve'],ciba:[cibaClient,'purchase:approve']
 };
 return async function authorize(token,role,now=Date.now()){
  const expected=roles[role];
  if(!expected?.[0])throw new Denial('role_disabled');
  if(typeof token!=='string'||!token||token.length>16000)throw new Denial('invalid_token',401);
  let payload;
  try{
   ({payload}=await jwtVerify(token,keys,{issuer,audience,algorithms:['RS256'],
    requiredClaims:['sub','exp','iat','azp','scope'],maxTokenAge:'15m',currentDate:new Date(now)}));
  }catch{throw new Denial('invalid_token',401);}
  // azp identifies the authorized OAuth application, not a unique AI model instance.
  if(payload.azp!==expected[0]||payload.sub!==allowedBuyer||typeof payload.scope!=='string'||
     !payload.scope.split(/\s+/).includes(expected[1]))throw new Denial('insufficient_grant');
  return Object.freeze({sub:payload.sub,client:payload.azp,scope:expected[1],tokenExpiresAt:payload.exp*1000});
 };
}
