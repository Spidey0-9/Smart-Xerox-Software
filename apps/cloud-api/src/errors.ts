import { AuthorizationError } from '@smart-xerox/authz';

/** HTTP-layer error. AuthorizationError from @smart-xerox/authz is mapped
 *  to this shape at the error-handling boundary (see app.ts). */
export class HttpError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

export function badRequest(message: string, details?: unknown): HttpError {
  return new HttpError(400, 'BAD_REQUEST', message, details);
}

export function notFound(what = 'Resource'): HttpError {
  return new HttpError(404, 'NOT_FOUND', `${what} not found.`);
}

export function conflict(message: string): HttpError {
  return new HttpError(409, 'CONFLICT', message);
}

export function unauthorized(message = 'Authentication is required.'): HttpError {
  return new HttpError(401, 'UNAUTHENTICATED', message);
}

/** Maps an authz AuthorizationError to an HttpError preserving status/code. */
export function fromAuthorizationError(error: AuthorizationError): HttpError {
  return new HttpError(error.status, error.code, error.message);
}

export function isAuthorizationError(error: unknown): error is AuthorizationError {
  return error instanceof AuthorizationError;
}
