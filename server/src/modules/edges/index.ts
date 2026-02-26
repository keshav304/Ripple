export { edgeRoutes } from './edges.routes.js';
export { registerEdgeEventHandlers } from './edges.handlers.js';
export {
  createProactiveEdge,
  markBlockedBy,
  acknowledgeDependency,
  rejectCompletion,
  resolveEdgesForCompletedNode,
  autoAcknowledgeStaleEdges,
  changeBlocker,
  findStaleEdges,
  getOutgoingEdges,
  getIncomingEdges,
  getEdgesByProject,
  removeEdge,
  archiveFulfilledEdges,
} from './edges.service.js';
export type { DependencyEdge, EdgeMode, EdgeStatus } from './edges.service.js';
