/**
 * Custom typed errors for structured error routing in route handlers.
 */

export class ConflictError extends Error {
  readonly statusCode = 409;
  readonly name = 'ConflictError';
  constructor(message: string) {
    super(message);
    Object.setPrototypeOf(this, ConflictError.prototype);
  }
}

export class ForbiddenTransitionError extends Error {
  readonly statusCode = 422;
  readonly name = 'ForbiddenTransitionError';
  constructor(message: string) {
    super(message);
    Object.setPrototypeOf(this, ForbiddenTransitionError.prototype);
  }
}
