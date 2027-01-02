import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { OriginCsrfGuard } from './origin-csrf.guard';

function makeContext(headers: Record<string, string>, method = 'POST') {
  return {
    switchToHttp: () => ({
      getRequest: () => ({
        method,
        header: (name: string) => headers[name.toLowerCase()],
      }),
    }),
  } as unknown as ExecutionContext;
}

describe('OriginCsrfGuard', () => {
  const originalEnv = process.env.PUBLIC_ASSISTANT_ALLOWED_ORIGINS;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.PUBLIC_ASSISTANT_ALLOWED_ORIGINS;
    } else {
      process.env.PUBLIC_ASSISTANT_ALLOWED_ORIGINS = originalEnv;
    }
  });

  it('allows POST requests from https://app.zoikoshield.com with CSRF header', () => {
    delete process.env.PUBLIC_ASSISTANT_ALLOWED_ORIGINS;
    const guard = new OriginCsrfGuard();
    expect(
      guard.canActivate(
        makeContext({
          'x-zs-assistant': '1',
          origin: 'https://app.zoikoshield.com',
        }),
      ),
    ).toBe(true);
  });

  it('rejects POST requests from disallowed origins with ORIGIN_NOT_ALLOWED', () => {
    delete process.env.PUBLIC_ASSISTANT_ALLOWED_ORIGINS;
    const guard = new OriginCsrfGuard();
    expect(() =>
      guard.canActivate(
        makeContext({
          'x-zs-assistant': '1',
          origin: 'https://evil.example',
        }),
      ),
    ).toThrow(ForbiddenException);
  });

  it('allows GET requests without CSRF header', () => {
    const guard = new OriginCsrfGuard();
    expect(guard.canActivate(makeContext({}, 'GET'))).toBe(true);
  });
});
