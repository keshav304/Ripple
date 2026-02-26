const API_BASE = '/api';

function getToken(): string | null {
  return localStorage.getItem('ripple_token');
}

async function request<T>(path: string, options?: RequestInit, allowEmpty?: false): Promise<T>;
async function request<T>(path: string, options: RequestInit, allowEmpty: true): Promise<T | undefined>;
async function request<T>(path: string, options: RequestInit = {}, allowEmpty = false): Promise<T | undefined> {
  const token = getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> || {}),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Request failed: ${res.status}`);
  }

  if (res.status === 204 || res.headers.get('Content-Length') === '0') {
    if (!allowEmpty) {
      throw new Error(`Expected JSON response but received empty body (status ${res.status}) from ${path}`);
    }
    return undefined;
  }

  const contentType = res.headers.get('Content-Type');
  if (!contentType || !contentType.includes('application/json')) {
    if (!allowEmpty) {
      throw new Error(`Expected JSON response but received Content-Type "${contentType || 'none'}" from ${path}`);
    }
    return undefined;
  }

  return res.json();
}

/** Helper for endpoints that return no body (DELETE, mark-read, etc.) */
async function requestVoid(path: string, options: RequestInit = {}): Promise<void> {
  await request<unknown>(path, options, true);
}

// ─── Auth ───────────────────────────────────────────────────────

export const auth = {
  async login(email: string, password: string) {
    const data = await request<{ user: any; token: string }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    localStorage.setItem('ripple_token', data.token);
    return data;
  },

  async register(email: string, name: string, password: string) {
    const data = await request<{ user: any; token: string }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, name, password }),
    });
    localStorage.setItem('ripple_token', data.token);
    return data;
  },

  async me() {
    return request<{ user: any }>('/auth/me');
  },

  logout() {
    localStorage.removeItem('ripple_token');
  },

  isLoggedIn() {
    return !!getToken();
  },
};

// ─── Projects ───────────────────────────────────────────────────

export const projects = {
  list: () => request<{ projects: any[] }>('/projects'),
  get: (id: string) => request<{ project: any }>(`/projects/${id}`),
  create: (data: { name: string; context?: string }) =>
    request<{ project: any; rootNodeId: string }>('/projects', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateSettings: (id: string, settings: any) =>
    request<{ project: any }>(`/projects/${id}/settings`, {
      method: 'PATCH',
      body: JSON.stringify(settings),
    }),
  getMembers: (id: string) => request<{ members: any[] }>(`/projects/${id}/members`),
  addMember: (id: string, userId: string, role?: string) =>
    request(`/projects/${id}/members`, {
      method: 'POST',
      body: JSON.stringify({ userId, role }),
    }),
};

// ─── Nodes ──────────────────────────────────────────────────────

export const nodes = {
  get: (id: string) => request<{ node: any }>(`/nodes/${id}`),
  getByProject: (projectId: string) => request<{ nodes: any[] }>(`/projects/${projectId}/nodes`),
  getChildren: (id: string) => request<{ children: any[] }>(`/nodes/${id}/children`),
  create: (data: any) =>
    request<{ node: any }>('/nodes', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  update: (id: string, data: any) =>
    request<{ node: any }>(`/nodes/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  changeStatus: (id: string, status: string) =>
    request<{ node: any }>(`/nodes/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  myNodes: () => request<{ nodes: any[] }>('/my/nodes'),
};

// ─── Edges ──────────────────────────────────────────────────────

export const edges = {
  create: (fromNodeId: string, toNodeId: string) =>
    request<{ edge: any }>('/edges', {
      method: 'POST',
      body: JSON.stringify({ fromNodeId, toNodeId }),
    }),
  markBlocked: (blockedNodeId: string, blockerNodeId: string, context?: string) =>
    request<{ edge: any; nodeUpdated: boolean }>('/edges/block', {
      method: 'POST',
      body: JSON.stringify({ blockedNodeId, blockerNodeId, ...(context ? { context } : {}) }),
    }),
  acknowledge: (edgeId: string) =>
    request<{ edge: any }>(`/edges/${edgeId}/ack`, { method: 'POST' }),
  reject: (edgeId: string) =>
    request<{ edge: any }>(`/edges/${edgeId}/reject`, { method: 'POST' }),
  changeBlocker: (edgeId: string, newBlockerNodeId: string) =>
    request<{ edge: any }>(`/edges/${edgeId}/blocker`, {
      method: 'PATCH',
      body: JSON.stringify({ newBlockerNodeId }),
    }),
  getOutgoing: (nodeId: string) => request<{ edges: any[] }>(`/nodes/${nodeId}/edges/outgoing`),
  getIncoming: (nodeId: string) => request<{ edges: any[] }>(`/nodes/${nodeId}/edges/incoming`),
  stale: (projectId?: string) =>
    request<{ edges: any[] }>(`/edges/stale${projectId ? `?projectId=${projectId}` : ''}`),
  remove: (id: string) => requestVoid(`/edges/${id}`, { method: 'DELETE' }),
};

// ─── Views ──────────────────────────────────────────────────────

export const views = {
  myBlockers: () => request<{ blockers: any[]; count: number }>('/views/my-blockers'),
  waitingOnMe: () => request<{ waiting: any[]; count: number }>('/views/waiting-on-me'),
  projectHealth: (projectId: string) =>
    request<{ nodes: any[]; summary: any }>(`/views/project-health/${projectId}`),
};

// ─── Notifications ──────────────────────────────────────────────

export const notifications = {
  unread: () => request<{ notifications: any[]; count: number }>('/notifications/unread'),
  recent: () => request<{ notifications: any[] }>('/notifications'),
  markRead: (id: string) => requestVoid(`/notifications/${id}/read`, { method: 'PATCH' }),
  markAllRead: () => requestVoid('/notifications/read-all', { method: 'POST' }),
};

// ─── Teams ──────────────────────────────────────────────────────

export const teams = {
  list: () => request<{ teams: any[] }>('/teams'),
  create: (name: string, timezone?: string) =>
    request<{ team: any }>('/teams', {
      method: 'POST',
      body: JSON.stringify({ name, timezone }),
    }),
};

// ─── Users ──────────────────────────────────────────────────────

export const users = {
  list: () => request<{ users: any[] }>('/users'),
};
