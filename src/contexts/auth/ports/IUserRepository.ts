import { User, SocialProvider, SocialProfile } from '../domain/User';
import { RefreshTokenRecord } from '../domain/AuthToken';

export interface IUserRepository {
  /** 소셜 계정으로 연결된 유저 조회 */
  findBySocial(provider: SocialProvider, socialId: string): Promise<User | null>;

  /** 특정 소셜 계정이 어떤 userId에 연결되어 있는지 반환 (없으면 null) */
  findUserIdBySocial(provider: SocialProvider, socialId: string): Promise<string | null>;

  /** 신규 유저 생성 + 소셜 계정 연결 */
  createUser(profile: SocialProfile): Promise<User>;

  /** 기존 유저에 추가 소셜 계정 연결 */
  linkSocialAccount(userId: string, provider: SocialProvider, socialId: string): Promise<void>;

  /** 프로필 업데이트 (소셜 로그인 시 최신 정보 반영) */
  /** 소셜 로그인 때 호출. 닉네임은 비어 있을 때만 채우고, 사진은 값이 있으면 바꾼다 */
  syncSocialProfile(userId: string, nickname: string | null, profileImage: string | null): Promise<void>;

  updateStatus(userId: string, status: 'active' | 'banned'): Promise<void>;
  deleteById(userId: string): Promise<void>;

  saveRefreshToken(userId: string, token: string, expiresAt: Date): Promise<void>;
  findRefreshToken(token: string): Promise<RefreshTokenRecord | null>;
  deleteRefreshToken(token: string): Promise<void>;
  /** 교체된 토큰을 until까지만 유효하게 줄이고, 이 유저의 이미 만료된 토큰을 정리한다 */
  retireRefreshToken(userId: string, token: string, until: Date): Promise<void>;
  deleteAllRefreshTokens(userId: string): Promise<void>;
}
