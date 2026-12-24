import {generateKeyPair,exportJWK,createLocalJWKSet,SignJWT} from 'jose';
import {makeAuthority} from './authority.mjs';
export async function fixtureIdentity(clock=()=>Date.now()){
 const issuer='https://issuer.fixture.invalid/',audience='https://purchase.fixture.invalid/',buyer='fixture|buyer';
 const agentClient='fixture-agent',buyerClient='fixture-buyer-app',cibaClient='fixture-ciba';
 const {publicKey,privateKey}=await generateKeyPair('RS256');
 const pub=await exportJWK(publicKey);pub.kid='fixture-generated';pub.alg='RS256';
 const authorize=makeAuthority({issuer,audience,agentClient,buyerClient,cibaClient,allowedBuyer:buyer,keySet:createLocalJWKSet({keys:[pub]})});
 async function token(role='agent',overrides={},signingKey=privateKey){
  const scopes=role==='agent'?'purchase:propose purchase:redeem':'purchase:approve';
  const azp=role==='agent'?agentClient:role==='ciba'?cibaClient:buyerClient;
  const now=Math.floor(clock()/1000);
  return new SignJWT({iss:issuer,aud:audience,sub:buyer,azp,scope:scopes,iat:now,exp:now+600,...overrides})
   .setProtectedHeader({alg:'RS256',kid:pub.kid}).sign(signingKey);
 }
 return {authorize,token,buyer,agentClient,buyerClient,cibaClient,issuer,audience};
}
