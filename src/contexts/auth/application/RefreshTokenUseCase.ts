import { IUserRepository } from '../ports/IUserRepository';
import { ITokenService } from '../ports/ITokenService';
import { AuthToken } from '../domain/AuthToken';
import { Errors } from '../../../shared/errors/AppError';

// 교체된 토큰을 잠깐 더 받아 준다. 즉시 지우면 (1) 다른 탭·웹뷰가 같은 쿠키로 동시에 갱신하거나
// (2) 서버는 교체했는데 앱이 백그라운드로 가며 응답(새 쿠키)을 못 받은 경우, 정상 사용자가 로그아웃된다.
const ROTATION_GRACE_MS = 60_000;

export class RefreshTokenUseCase {
  constructor(
    private readonly userRepo: IUserRepository,
    private readonly tokenService: ITokenService,
  ) {}

  async execute(refreshToken: string): Promise<AuthToken> {
    const record = await this.userRepo.findRefreshToken(refreshToken);
    if (!record) throw Errors.refreshInvalid();
    if (record.expiresAt < new Date()) {
      await this.userRepo.deleteRefreshToken(refreshToken);
      throw Errors.refreshInvalid();
    }

    const token = this.tokenService.issueTokens(record.userId);
    const newExpiry = this.tokenService.getRefreshExpiry();

    // 새 토큰을 먼저 저장한다 — 저장이 실패해도 기존 세션은 남아야 한다.
    await this.userRepo.saveRefreshToken(record.userId, token.refreshToken, newExpiry);
    await this.userRepo.retireRefreshToken(record.userId, refreshToken, new Date(Date.now() + ROTATION_GRACE_MS));

    return token;
  }
}
