import { describe, it, expect } from 'vitest';
import { ConflictError, ForbiddenTransitionError } from './errors.js';

describe('ConflictError', () => {
  it('creates an instance with correct message', () => {
    const err = new ConflictError('resource conflict');
    expect(err.message).toBe('resource conflict');
  });

  it('has statusCode 409', () => {
    const err = new ConflictError('conflict');
    expect(err.statusCode).toBe(409);
  });

  it('has name "ConflictError"', () => {
    const err = new ConflictError('conflict');
    expect(err.name).toBe('ConflictError');
  });

  it('is instanceof Error', () => {
    const err = new ConflictError('conflict');
    expect(err).toBeInstanceOf(Error);
  });

  it('is instanceof ConflictError (prototype chain)', () => {
    const err = new ConflictError('conflict');
    expect(err).toBeInstanceOf(ConflictError);
  });

  it('has a stack trace', () => {
    const err = new ConflictError('conflict');
    expect(err.stack).toBeDefined();
  });
});

describe('ForbiddenTransitionError', () => {
  it('creates an instance with correct message', () => {
    const err = new ForbiddenTransitionError('bad transition');
    expect(err.message).toBe('bad transition');
  });

  it('has statusCode 422', () => {
    const err = new ForbiddenTransitionError('bad transition');
    expect(err.statusCode).toBe(422);
  });

  it('has name "ForbiddenTransitionError"', () => {
    const err = new ForbiddenTransitionError('bad transition');
    expect(err.name).toBe('ForbiddenTransitionError');
  });

  it('is instanceof Error', () => {
    const err = new ForbiddenTransitionError('bad transition');
    expect(err).toBeInstanceOf(Error);
  });

  it('is instanceof ForbiddenTransitionError (prototype chain)', () => {
    const err = new ForbiddenTransitionError('bad transition');
    expect(err).toBeInstanceOf(ForbiddenTransitionError);
  });

  it('catch blocks can discriminate via instanceof', () => {
    try {
      throw new ForbiddenTransitionError('nope');
    } catch (err) {
      expect(err).toBeInstanceOf(ForbiddenTransitionError);
      expect(err).not.toBeInstanceOf(ConflictError);
    }
  });
});
