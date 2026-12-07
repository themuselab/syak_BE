import { finishOAuth, safeReturn, startOAuth } from './WebOAuth';
const env={JWT_SECRET:'test-secret',KAKAO_REST_API_KEY:'test-client'};
test('binds short-lived state to provider, browser nonce and allowed return destination',()=>{
  const start=startOAuth('kakao','https://www.themuselab.kr/?photo=123',env);
  const state=new URL(start.url).searchParams.get('state');
  expect(finishOAuth('kakao',state,start.nonce,env.JWT_SECRET)).toBe('https://www.themuselab.kr/?photo=123');
  expect(()=>finishOAuth('naver',state,start.nonce,env.JWT_SECRET)).toThrow();
  expect(()=>finishOAuth('kakao',state,'attacker',env.JWT_SECRET)).toThrow();
  expect(()=>finishOAuth('kakao',state+'x',start.nonce,env.JWT_SECRET)).toThrow();
});
test.each(['https://evil.example','https://themuselab.kr.evil.example','https://user:pass@www.themuselab.kr/','javascript:alert(1)','//evil.example'])('rejects open redirect %s',url=>expect(()=>safeReturn(url)).toThrow());
