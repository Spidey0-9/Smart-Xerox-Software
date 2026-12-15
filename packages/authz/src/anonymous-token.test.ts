import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ANONYMOUS_UPLOAD_TOKEN_MAX_TTL_SECONDS,
  issueAnonymousUploadToken,
  principalFromAnonymousUploadToken,
  verifyAnonymousUploadToken,
} from './anonymous-token.js';
import { AuthorizationError } from './errors.js';

const SECRET = 'test-only-secret-value-at-least-32-chars!';
const NOW = 1_700_000_000;

function expectTokenError(run: () => unknown, code: AuthorizationError['code']): void {
  try {
    run();
    expect.unreachable(`expected token error ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(AuthorizationError);
    expect((error as AuthorizationError).code).toBe(code);
  }
}

/** Signs an arbitrary payload the way the issuer would, for forgery tests. */
function forge(payload: Record<string, unknown>, secret: string = SECRET): string {
  const segment = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = createHmac('sha256', secret).update(segment).digest('base64url');
  return `v1.${segment}.${signature}`;
}

describe('anonymous upload tokens', () => {
  it('round-trips shop + submission bindings with the default TTL', () => {
    const token = issueAnonymousUploadToken(SECRET, {
      shopId: 'shop-a',
      submissionId: 'job-1',
      tokenId: 'tok-1',
      nowSeconds: NOW,
    });
    const claims = verifyAnonymousUploadToken(token, SECRET, { nowSeconds: NOW });
    expect(claims).toMatchObject({
      scope: 'anonymous-upload',
      shopId: 'shop-a',
      submissionId: 'job-1',
      jti: 'tok-1',
      iat: NOW,
      exp: NOW + 600,
    });
    expect(principalFromAnonymousUploadToken(token, SECRET, { nowSeconds: NOW })).toMatchObject({
      kind: 'anonymous',
      shopId: 'shop-a',
      submissionId: 'job-1',
      tokenId: 'tok-1',
    });
  });

  it('supports a pre-upload token with no submission yet', () => {
    const token = issueAnonymousUploadToken(SECRET, { shopId: 'shop-a', nowSeconds: NOW });
    expect(verifyAnonymousUploadToken(token, SECRET, { nowSeconds: NOW }).submissionId).toBeNull();
  });

  it('enforces expected shop/submission bindings at verification', () => {
    const token = issueAnonymousUploadToken(SECRET, {
      shopId: 'shop-a',
      submissionId: 'job-1',
      nowSeconds: NOW,
    });
    expectTokenError(
      () => verifyAnonymousUploadToken(token, SECRET, { nowSeconds: NOW, expectedShopId: 'shop-b' }),
      'TOKEN_SCOPE_MISMATCH',
    );
    expectTokenError(
      () =>
        verifyAnonymousUploadToken(token, SECRET, { nowSeconds: NOW, expectedSubmissionId: 'job-2' }),
      'TOKEN_SCOPE_MISMATCH',
    );
  });

  it('rejects expired tokens', () => {
    const token = issueAnonymousUploadToken(SECRET, { shopId: 'shop-a', nowSeconds: NOW });
    expectTokenError(
      () => verifyAnonymousUploadToken(token, SECRET, { nowSeconds: NOW + 601 }),
      'TOKEN_EXPIRED',
    );
  });

  it('rejects tampered payloads, wrong secrets and malformed tokens', () => {
    const token = issueAnonymousUploadToken(SECRET, { shopId: 'shop-a', nowSeconds: NOW });
    const [, payload, signature] = token.split('.') as [string, string, string];

    // Swap in a shop-b payload keeping the old signature.
    const evilPayload = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')), shopId: 'shop-b' }),
      'utf8',
    ).toString('base64url');
    expectTokenError(
      () => verifyAnonymousUploadToken(`v1.${evilPayload}.${signature}`, SECRET, { nowSeconds: NOW }),
      'TOKEN_INVALID',
    );

    expectTokenError(
      () => verifyAnonymousUploadToken(token, 'a-different-secret-that-is-also-32-chars', { nowSeconds: NOW }),
      'TOKEN_INVALID',
    );
    for (const malformed of ['', 'abc', 'v1.only-two', `v2.${payload}.${signature}`, `${payload}.${signature}`]) {
      expectTokenError(
        () => verifyAnonymousUploadToken(malformed, SECRET, { nowSeconds: NOW }),
        'TOKEN_INVALID',
      );
    }
  });

  it('caps lifetimes: issuing refuses over-long TTLs and verification rejects them even when signed', () => {
    expectTokenError(
      () =>
        issueAnonymousUploadToken(SECRET, {
          shopId: 'shop-a',
          ttlSeconds: ANONYMOUS_UPLOAD_TOKEN_MAX_TTL_SECONDS + 1,
          nowSeconds: NOW,
        }),
      'TOKEN_INVALID',
    );
    const overlong = forge({
      scope: 'anonymous-upload',
      shopId: 'shop-a',
      submissionId: null,
      jti: 'tok-x',
      iat: NOW,
      exp: NOW + ANONYMOUS_UPLOAD_TOKEN_MAX_TTL_SECONDS + 3600,
    });
    expectTokenError(
      () => verifyAnonymousUploadToken(overlong, SECRET, { nowSeconds: NOW }),
      'TOKEN_INVALID',
    );
  });

  it('rejects tokens with the wrong scope or missing bindings, even when correctly signed', () => {
    const base = { shopId: 'shop-a', submissionId: null, jti: 'tok-1', iat: NOW, exp: NOW + 600 };
    expectTokenError(
      () => verifyAnonymousUploadToken(forge({ ...base, scope: 'admin' }), SECRET, { nowSeconds: NOW }),
      'TOKEN_INVALID',
    );
    expectTokenError(
      () => verifyAnonymousUploadToken(forge({ ...base, shopId: '' }), SECRET, { nowSeconds: NOW }),
      'TOKEN_INVALID',
    );
    expectTokenError(
      () =>
        verifyAnonymousUploadToken(
          forge({ ...base, scope: 'anonymous-upload' }),
          SECRET,
          { nowSeconds: NOW + 3600 },
        ),
      'TOKEN_EXPIRED',
    );
  });

  it('requires a strong server secret and a shop binding at issuance', () => {
    expectTokenError(
      () => issueAnonymousUploadToken('too-short', { shopId: 'shop-a', nowSeconds: NOW }),
      'TOKEN_INVALID',
    );
    expectTokenError(
      () => issueAnonymousUploadToken(SECRET, { shopId: ' ', nowSeconds: NOW }),
      'TOKEN_INVALID',
    );
  });
});
