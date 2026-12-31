import { RefreshTokenUseCase } from '../application/RefreshTokenUseCase';
import { IUserRepository } from '../ports/IUserRepository';
import { ITokenService } from '../ports/ITokenService';
import { AppError } from '../../../shared/errors/AppError';
import { AuthToken } from '../domain/AuthToken';

const mockToken: AuthToken = { accessToken: 'new-access', refreshToken: 'new-refresh', expiresIn: 3600 };

function makeRepo(overrides: Partial<IUserRepository> = {}): IUserRepository {
  return {
    findBySocial: jest.fn(),
    findUserIdBySocial: jest.fn(),
    createUser: jest.fn(),
    linkSocialAccount: jest.fn(),
    syncSocialProfile: jest.fn(),
    updateStatus: jest.fn(),
    deleteById: jest.fn(),
    saveRefreshToken: jest.fn().mockResolvedValue(undefined),
    findRefreshToken: jest.fn().mockResolvedValue({
      id: 'rt-1', userId: 'user-1', token: 'old-refresh', expiresAt: new Date(Date.now() + 86400000),
    }),
    deleteRefreshToken: jest.fn().mockResolvedValue(undefined),
    retireRefreshToken: jest.fn().mockResolvedValue(undefined),
    deleteAllRefreshTokens: jest.fn(),
    ...overrides,
  };
}

function makeTokenService(): ITokenService {
  return {
    issueTokens: jest.fn().mockReturnValue(mockToken),
    generateRefreshToken: jest.fn().mockReturnValue('new-refresh'),
    getRefreshExpiry: jest.fn().mockReturnValue(new Date(Date.now() + 86400000)),
  };
}

describe('RefreshTokenUseCase', () => {
  it('유효한 refresh token으로 새 토큰을 발급한다', async () => {
    const useCase = new RefreshTokenUseCase(makeRepo(), makeTokenService());
    const token = await useCase.execute('old-refresh');
    expect(token.accessToken).toBe('new-access');
  });

  it('존재하지 않는 refresh token이면 refreshInvalid 에러를 던진다', async () => {
    const repo = makeRepo({ findRefreshToken: jest.fn().mockResolvedValue(null) });
    const useCase = new RefreshTokenUseCase(repo, makeTokenService());
    await expect(useCase.execute('unknown')).rejects.toBeInstanceOf(AppError);
  });

  it('만료된 refresh token이면 삭제 후 refreshInvalid 에러를 던진다', async () => {
    const repo = makeRepo({
      findRefreshToken: jest.fn().mockResolvedValue({
        id: 'rt-1', userId: 'user-1', token: 'expired', expiresAt: new Date(Date.now() - 1000),
      }),
    });
    const useCase = new RefreshTokenUseCase(repo, makeTokenService());
    await expect(useCase.execute('expired')).rejects.toBeInstanceOf(AppError);
    expect(repo.deleteRefreshToken).toHaveBeenCalledWith('expired');
  });

  it('새 토큰을 먼저 저장한 뒤 기존 토큰은 60초 유예 후 만료시킨다', async () => {
    const repo = makeRepo();
    const useCase = new RefreshTokenUseCase(repo, makeTokenService());
    const before = Date.now();
    await useCase.execute('old-refresh');
    expect(repo.saveRefreshToken).toHaveBeenCalledWith('user-1', 'new-refresh', expect.any(Date));
    expect(repo.retireRefreshToken).toHaveBeenCalledWith('user-1', 'old-refresh', expect.any(Date));
    expect(repo.deleteRefreshToken).not.toHaveBeenCalled();
    const until = (repo.retireRefreshToken as jest.Mock).mock.calls[0][2].getTime();
    expect(until).toBeGreaterThanOrEqual(before + 60_000);
    expect(until).toBeLessThanOrEqual(Date.now() + 60_000);
  });

  it('새 토큰 저장이 실패하면 기존 토큰을 건드리지 않는다', async () => {
    const repo = makeRepo({ saveRefreshToken: jest.fn().mockRejectedValue(new Error('db')) });
    await expect(new RefreshTokenUseCase(repo, makeTokenService()).execute('old-refresh')).rejects.toThrow('db');
    expect(repo.retireRefreshToken).not.toHaveBeenCalled();
    expect(repo.deleteRefreshToken).not.toHaveBeenCalled();
  });

  it('두 탭이 같은 토큰으로 동시에, 또는 응답 유실 뒤 갱신해도 유예 안이면 성공하고 이후엔 거절한다', async () => {
    const rows = new Map([['old-refresh', new Date(Date.now() + 86400000)]]);
    let serial = 0;
    const repo = makeRepo({
      findRefreshToken: jest.fn(async (token: string) => {
        const expiresAt = rows.get(token);
        return expiresAt ? { id: token, userId: 'user-1', token, expiresAt } : null;
      }),
      saveRefreshToken: jest.fn(async (_user: string, token: string, expiresAt: Date) => { rows.set(token, expiresAt); }),
      retireRefreshToken: jest.fn(async (_user: string, token: string, until: Date) => {
        const current = rows.get(token)!;
        rows.set(token, current < until ? current : until);
      }),
      deleteRefreshToken: jest.fn(async (token: string) => { rows.delete(token); }),
    });
    const tokens = { ...makeTokenService(), issueTokens: jest.fn(() => ({ ...mockToken, refreshToken: `new-${++serial}` })) };
    const useCase = new RefreshTokenUseCase(repo, tokens);
    await Promise.all([useCase.execute('old-refresh'), useCase.execute('old-refresh')]);
    await expect(useCase.execute('old-refresh')).resolves.toBeDefined();
    rows.set('old-refresh', new Date(Date.now() - 1)); // 유예 종료
    await expect(useCase.execute('old-refresh')).rejects.toBeInstanceOf(AppError);
  });
});
