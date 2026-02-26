// ─── Shared Types ──────────────────────────────────────────────

export interface User {
  id: string;
  email: string;
  name: string;
  teamId: string | null;
  timezone: string;
}

export interface Team {
  id: string;
  name: string;
  timezone: string;
}

export interface Project {
  id: string;
  name: string;
  context: string | null;
  ownerId: string;
  requireDependentAck: boolean;
  preventPrematureStart: boolean;
  requireBlockerResolutionForDone: boolean;
  maxDependencyDepth: number;
  createdAt: string;
}

export type NodeType = 'project_root' | 'stream' | 'task';
export type NodeStatus = 'not_started' | 'in_progress' | 'blocked' | 'done';

export interface WorkNode {
  id: string;
  title: string;
  context: string | null;
  url: string | null;
  nodeType: NodeType;
  status: NodeStatus;
  projectId: string;
  parentId: string | null;
  ownerId: string;
  teamId: string | null;
  version: number;
  statusChangedAt: string;
  createdAt: string;
  updatedAt: string;
}

export type EdgeMode = 'pending' | 'active_blocker';
export type EdgeStatus = 'unresolved' | 'fulfilled' | 'ack_pending' | 'acknowledged';

export interface DependencyEdge {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  mode: EdgeMode;
  status: EdgeStatus;
  createdAt: string;
  resolvedAt: string | null;
  ackedAt: string | null;
}

// ─── View Types ────────────────────────────────────────────────

export interface BlockerChainItem {
  nodeId: string;
  nodeTitle: string;
  nodeStatus: string;
  ownerId: string;
  ownerName: string;
  teamId: string | null;
  teamName: string | null;
  depth: number;
}

export interface MyBlockerEntry {
  blockedNodeId: string;
  blockedNodeTitle: string;
  blockedNodeStatus: string;
  projectId: string;
  projectName: string;
  directBlockerId: string;
  directBlockerTitle: string;
  directBlockerStatus: string;
  directBlockerOwner: string;
  edgeId: string;
  edgeMode: string;
  edgeStatus: string;
  rootBlockerChain: BlockerChainItem[];
}

export interface WaitingOnMeEntry {
  myNodeId: string;
  myNodeTitle: string;
  myNodeStatus: string;
  projectId: string;
  projectName: string;
  waitingNodeId: string;
  waitingNodeTitle: string;
  waitingNodeOwner: string;
  waitingNodeOwnerName: string;
  edgeId: string;
  edgeMode: string;
  edgeStatus: string;
  downstreamCount: number;
  waitingSince: string;
  waitingDays: number;
}

export interface ProjectHealthNode {
  id: string;
  title: string;
  context: string | null;
  nodeType: string;
  status: string;
  parentId: string | null;
  ownerId: string;
  ownerName: string;
  teamId: string | null;
  teamName: string | null;
  version: number;
  statusChangedAt: string;
  effectiveStatus: string;
  statusDiscrepancy: boolean;
  unresolvedDependencies: {
    edgeId: string;
    blockerNodeId: string;
    blockerTitle: string;
    blockerStatus: string;
    blockerOwner: string;
    edgeMode: string;
    edgeStatus: string;
  }[];
  dependentsWaiting: number;
}

export interface Notification {
  id: string;
  userId: string;
  type: string;
  title: string;
  body: string | null;
  referenceNodeId: string | null;
  referenceEdgeId: string | null;
  read: boolean;
  createdAt: string;
}
