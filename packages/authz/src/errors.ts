export type AuthorizationErrorCode =
  | 'UNAUTHENTICATED'
  | 'INVALID_CLAIMS'
  | 'FORBIDDEN'
  | 'MFA_REQUIRED'
  | 'ACCOUNT_NOT_ACTIVE'
  | 'SHOP_NOT_ACTIVE'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_INVALID'
  | 'TOKEN_SCOPE_MISMATCH';

const STATUS_BY_CODE: Readonly<Record<AuthorizationErrorCode, number>> = {
  UNAUTHENTICATED: 401,
  INVALID_CLAIMS: 401,
  TOKEN_EXPIRED: 401,
  TOKEN_INVALID: 401,
  FORBIDDEN: 403,
  MFA_REQUIRED: 403,
  ACCOUNT_NOT_ACTIVE: 403,
  SHOP_NOT_ACTIVE: 403,
  TOKEN_SCOPE_MISMATCH: 403,
};

/**
 * Thrown by every `assert*` helper in this package. The backend maps
 * `status` to the HTTP response and should return a generic message to
 * the client: cross-tenant denials in particular must not reveal whether
 * another shop's job or file exists.
 */
export class AuthorizationError extends Error {
  public readonly code: AuthorizationErrorCode;
  public readonly status: number;

  constructor(code: AuthorizationErrorCode, message: string) {
    super(message);
    this.name = 'AuthorizationError';
    this.code = code;
    this.status = STATUS_BY_CODE[code];
  }
}

export function invalidClaims(message: string): AuthorizationError {
  return new AuthorizationError('INVALID_CLAIMS', message);
}

export function forbidden(message = 'Forbidden.'): AuthorizationError {
  return new AuthorizationError('FORBIDDEN', message);
}
