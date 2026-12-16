import { Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';

export type NodeType =
  | 'IDENTITY_USER'
  | 'IAM_ROLE'
  | 'COMPUTE_INSTANCE'
  | 'STORAGE_BUCKET'
  | 'DATABASE';

export interface GraphNode {
  id: string;
  name: string;
  type: NodeType;
  isCrownJewel?: boolean;
}

export interface GraphEdge {
  sourceId: string;
  targetId: string;
  relationship:
    | 'ASSUMES_ROLE'
    | 'CAN_EXECUTE'
    | 'HAS_READ_ACCESS'
    | 'NETWORK_PEERED'
    | 'KEY_DECRYPT_PERMISSION';
  weight: number;
}

export interface DiscoveredAttackPath {
  pathId: string;
  startNode: GraphNode;
  targetCrownJewel: GraphNode;
  pathHops: { from: string; to: string; relationship: string }[];
  totalRiskScore: number;
  criticalChokePointNodeId: string;
  remediationRecommendation: string;
  analysisDigest: string;
}

/**
 * Graph-Based Lateral Movement & Attack Path Discovery Engine
 * Specification: ZS-AI-SEC-001 §7 & ZS-SOC-FEED-001 §8
 */
@Injectable()
export class AttackPathDiscoveryService {
  private readonly logger = new Logger(AttackPathDiscoveryService.name);

  // E06 / E01: Scope graph nodes and adjacency edges strictly by tenantId
  // so no cross-tenant lateral path traversal or node leakage is possible.
  private readonly tenantGraphs = new Map<
    string,
    { nodes: Map<string, GraphNode>; adjacencyList: Map<string, GraphEdge[]> }
  >();

  private getTenantGraph(tenantId?: string) {
    const scope = tenantId?.trim() || '__default__';
    let graph = this.tenantGraphs.get(scope);
    if (!graph) {
      graph = {
        nodes: new Map<string, GraphNode>(),
        adjacencyList: new Map<string, GraphEdge[]>(),
      };
      this.tenantGraphs.set(scope, graph);
    }
    return graph;
  }

  addNode(node: GraphNode, tenantId?: string): void {
    const graph = this.getTenantGraph(
      tenantId ?? (node as GraphNode & { tenantId?: string }).tenantId,
    );
    graph.nodes.set(node.id, node);
    if (!graph.adjacencyList.has(node.id)) {
      graph.adjacencyList.set(node.id, []);
    }
  }

  addEdge(edge: GraphEdge, tenantId?: string): void {
    const graph = this.getTenantGraph(
      tenantId ?? (edge as GraphEdge & { tenantId?: string }).tenantId,
    );
    if (!graph.adjacencyList.has(edge.sourceId)) {
      graph.adjacencyList.set(edge.sourceId, []);
    }
    graph.adjacencyList.get(edge.sourceId)!.push(edge);
  }

  /**
   * Finds the shortest lateral movement path from compromised initial entry point to crown jewel asset.
   * Strictly bounded to the caller's tenant graph when tenantId is supplied.
   */
  findShortestAttackPath(
    startNodeId: string,
    targetCrownJewelId: string,
    tenantId?: string,
  ): DiscoveredAttackPath | null {
    const graph = this.getTenantGraph(tenantId);
    const startNode = graph.nodes.get(startNodeId);
    const targetNode = graph.nodes.get(targetCrownJewelId);

    if (!startNode || !targetNode) {
      throw new Error(
        `Invalid graph nodes: Start '${startNodeId}' or Target '${targetCrownJewelId}' not registered`,
      );
    }

    const queue: {
      nodeId: string;
      path: { from: string; to: string; relationship: string }[];
    }[] = [{ nodeId: startNodeId, path: [] }];
    const visited = new Set<string>([startNodeId]);

    while (queue.length > 0) {
      const current = queue.shift()!;

      if (current.nodeId === targetCrownJewelId) {
        // Path found!
        const pathId = `path-${crypto.randomUUID().slice(0, 8)}`;
        const totalRiskScore = 95 - current.path.length * 5;
        // Choke point is intermediate hop 1 or 2
        const chokePointIndex = Math.max(
          0,
          Math.floor(current.path.length / 2),
        );
        const criticalChokePointNodeId =
          current.path[chokePointIndex]?.from || startNodeId;

        const analysisDigest = crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              pathId,
              tenantId: tenantId ?? null,
              startNodeId,
              targetCrownJewelId,
              hops: current.path,
            }),
          )
          .digest('hex');

        const remediationRecommendation = `Sever relationship '${current.path[chokePointIndex]?.relationship || 'ACCESS'}' at node '${criticalChokePointNodeId}' to eliminate lateral progression.`;

        this.logger.warn(
          `🚨 [ATTACK PATH DISCOVERED] Path from ${startNode.name} to Crown Jewel ${targetNode.name} (${current.path.length} hops)! Choke point: ${criticalChokePointNodeId}`,
        );

        return {
          pathId,
          startNode,
          targetCrownJewel: targetNode,
          pathHops: current.path,
          totalRiskScore,
          criticalChokePointNodeId,
          remediationRecommendation,
          analysisDigest,
        };
      }

      const neighbors = graph.adjacencyList.get(current.nodeId) || [];
      for (const edge of neighbors) {
        if (!visited.has(edge.targetId)) {
          visited.add(edge.targetId);
          queue.push({
            nodeId: edge.targetId,
            path: [
              ...current.path,
              {
                from: edge.sourceId,
                to: edge.targetId,
                relationship: edge.relationship,
              },
            ],
          });
        }
      }
    }

    return null; // No path exists
  }
}
