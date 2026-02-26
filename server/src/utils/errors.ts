/**
 * Custom typed errors for structured error routing in route handlers.
 */

export class ConflictError extends Error {
  readonly statusCode = 409;
  readonly name = 'ConflictError';
  constructor(message: string) {
    super(message);
  }
}

export class ForbiddenTransitionError extends Error {
  readonly statusCode = 422;
  readonly name = 'ForbiddenTransitionError';
  constructor(message: string) {
    super(message);
  }
}
