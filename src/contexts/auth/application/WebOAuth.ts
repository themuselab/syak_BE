import { randomBytes, timingSafeEqual } from 'crypto';
import jwt from 'jsonwebtoken';
import { SocialProvider } from '../domain/User';
import { Errors } from '../../../shared/errors/AppError';

const ORIGINS = new Set(['https://www.themuselab.kr','https://themuselab.kr','https://app.themuselab.kr']);
export const OAUTH_COOKIE = 'syak_oauth_state';
export const OAUTH_PATH = '/api/v1/auth/web';
export function safeReturn(value: unknown): string {
  try {
    if(typeof value !== 'string' || value.length > 2000) throw new Error();
    const url = new URL(value);
    if (!ORIGINS.has(url.origin) || url.username || url.password) throw new Error();
    return url.href;
  } catch { throw Errors.validation({field:'returnTo'}); }
}
export function callbackUrl(provider: SocialProvider): string {
  return `https://api.themuselab.kr${OAUTH_PATH}/${provider}/callback`;
}
export function startOAuth(provider: SocialProvider, returnTo: unknown, env = process.env) {
  const clientId = {kakao:env.KAKAO_REST_API_KEY,naver:env.NAVER_CLIENT_ID,apple:env.APPLE_SERVICES_ID}[provider];
  if(!clientId || !env.JWT_SECRET) throw Errors.socialLoginFailed({reason:'provider_not_configured'});
  const nonce=randomBytes(32).toString('base64url');
  const state=jwt.sign({provider,returnTo:safeReturn(returnTo),nonce},env.JWT_SECRET,{algorithm:'HS256',expiresIn:'10m',audience:'consumer-web-oauth'});
  const url=new URL({kakao:'https://kauth.kakao.com/oauth/authorize',naver:'https://nid.naver.com/oauth2.0/authorize',apple:'https://appleid.apple.com/auth/authorize'}[provider]);
  url.search=new URLSearchParams({client_id:clientId,redirect_uri:callbackUrl(provider),response_type:'code',state}).toString();
  if(provider==='apple') {url.searchParams.set('response_mode','form_post');url.searchParams.set('scope','name');}
  return {url:url.href,nonce};
}
export function finishOAuth(provider: SocialProvider, state: unknown, nonce: unknown, secret=process.env.JWT_SECRET) {
  try {
    if(typeof state!=='string'||state.length>5000||typeof nonce!=='string'||!secret) throw new Error();
    const payload=jwt.verify(state,secret,{algorithms:['HS256'],audience:'consumer-web-oauth'}) as jwt.JwtPayload;
    const a=Buffer.from(nonce), b=Buffer.from(payload.nonce ?? '');
    if(payload.provider!==provider||a.length!==b.length||!timingSafeEqual(a,b)) throw new Error();
    return safeReturn(payload.returnTo);
  } catch {throw Errors.socialLoginFailed({reason:'invalid_oauth_state'});}
}

/**
 * 로그인을 마친 뒤 콜백 주소가 다시 열린 경우(뒤로 가기, 탭 복원)나 다른 브라우저로 돌아온 경우 되돌아갈 주소.
 * 서명은 확인하고 만료와 nonce는 보지 않는다. 로그인 처리에는 쓰지 말고 이동에만 쓴다.
 */
export function returnToFromState(provider: SocialProvider, state: unknown, secret=process.env.JWT_SECRET): string | undefined {
  try {
    if(typeof state!=='string'||state.length>5000||!secret) return undefined;
    const payload=jwt.verify(state,secret,{algorithms:['HS256'],audience:'consumer-web-oauth',ignoreExpiration:true}) as jwt.JwtPayload;
    return payload.provider===provider?safeReturn(payload.returnTo):undefined;
  } catch { return undefined; }
}
