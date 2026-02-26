import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// We test the request function behavior by simulating fetch responses.
// Since api.ts uses a top-level function, we re-implement the key logic inline
// to test it in isolation without needing a running server.

// Mock localStorage
const store: Record<string, string> = {};
const localStorageMock = {
  getItem: vi.fn((key: string) => store[key] ?? null),
  setItem: vi.fn((key: string, val: string) => { store[key] = val; }),
  removeItem: vi.fn((key: string) => { delete store[key]; }),
  clear: vi.fn(() => { Object.keys(store).forEach(k => delete store[k]); }),
};
Object.defineProperty(globalThis, 'localStorage', { value: localStorageMock, writable: true });

// Mock fetch
const mockFetch = vi.fn();
globalThis.fetch = mockFetch;

// Now import the actual API module
const api = await import('./api.js');

beforeEach(() => {
  vi.clearAllMocks();
  localStorageMock.clear();
});

describe('auth', () => {
  describe('login', () => {
    it('stores token on successful login', async () => {
      const mockResponse = {
        ok: true,
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: vi.fn().mockResolvedValue({ user: { id: '1', name: 'Test' }, token: 'jwt-token' }),
      };
      mockFetch.mockResolvedValue(mockResponse);

      const result = await api.auth.login('test@test.com', 'password');

      expect(result.token).toBe('jwt-token');
      expect(localStorageMock.setItem).toHaveBeenCalledWith('ripple_token', 'jwt-token');
    });

    it('throws on failed login', async () => {
      const mockResponse = {
        ok: false,
        status: 401,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: vi.fn().mockResolvedValue({ error: 'Invalid credentials' }),
      };
      mockFetch.mockResolvedValue(mockResponse);

      await expect(api.auth.login('bad@test.com', 'wrong')).rejects.toThrow('Invalid credentials');
    });
  });

  describe('logout', () => {
    it('removes token from localStorage', () => {
      store['ripple_token'] = 'some-token';
      api.auth.logout();
      expect(localStorageMock.removeItem).toHaveBeenCalledWith('ripple_token');
    });
  });

  describe('isLoggedIn', () => {
    it('returns true when token exists', () => {
      store['ripple_token'] = 'some-token';
      expect(api.auth.isLoggedIn()).toBe(true);
    });

    it('returns false when no token', () => {
      expect(api.auth.isLoggedIn()).toBe(false);
    });
  });
});

describe('request behavior', () => {
  it('sends Authorization header when token is present', async () => {
    store['ripple_token'] = 'my-jwt';
    const mockResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ 'Content-Type': 'application/json' }),
      json: vi.fn().mockResolvedValue({ projects: [] }),
    };
    mockFetch.mockResolvedValue(mockResponse);

    await api.projects.list();

    const fetchCall = mockFetch.mock.calls[0];
    expect(fetchCall[1].headers['Authorization']).toBe('Bearer my-jwt');
  });

  it('does not send Authorization header when no token', async () => {
    const mockResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ 'Content-Type': 'application/json' }),
      json: vi.fn().mockResolvedValue({ projects: [] }),
    };
    mockFetch.mockResolvedValue(mockResponse);

    await api.projects.list();

    const fetchCall = mockFetch.mock.calls[0];
    expect(fetchCall[1].headers['Authorization']).toBeUndefined();
  });

  it('throws on non-OK response with error body', async () => {
    const mockResponse = {
      ok: false,
      status: 500,
      headers: new Headers({}),
      json: vi.fn().mockResolvedValue({ error: 'Internal server error' }),
    };
    mockFetch.mockResolvedValue(mockResponse);

    await expect(api.projects.list()).rejects.toThrow('Internal server error');
  });

  it('throws generic message when error body parsing fails', async () => {
    const mockResponse = {
      ok: false,
      status: 500,
      headers: new Headers({}),
      json: vi.fn().mockRejectedValue(new Error('bad json')),
    };
    mockFetch.mockResolvedValue(mockResponse);

    await expect(api.projects.list()).rejects.toThrow('Request failed: 500');
  });
});
