import { useEffect, useId, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ActionIcon, Tooltip } from '@mantine/core';
import { IconFocusCentered, IconZoomIn, IconZoomOut } from '@tabler/icons-react';
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force';
import type { GraphEdge, GraphNode, GraphNodeType } from '../../api/types';

export const GRAPH_NODE_TYPE_LABEL: Record<GraphNodeType, string> = {
  document: '资料',
  entity: '实体',
  collection: '分类',
  tag: '标签',
};

export const GRAPH_EDGE_TYPE_LABEL: Record<string, string> = {
  entity_relation: '实体关系',
  mentions: '资料提及',
  document_collection: '资料分类',
  document_tag: '资料标签',
  related_document: '相关资料',
  collection_parent: '分类层级',
};

export const GRAPH_NODE_COLORS: Record<GraphNodeType, string> = {
  document: '#1c9a82',
  entity: '#dfa13f',
  collection: '#5b8fe0',
  tag: '#9a82e8',
};

const NODE_BASE_RADIUS: Record<GraphNodeType, number> = {
  document: 11,
  entity: 8.5,
  collection: 9,
  tag: 6.5,
};

const EDGE_COLORS: Record<string, string> = {
  entity_relation: '#c99a55',
  mentions: '#9ba8a4',
  document_collection: '#6f9bd8',
  document_tag: '#a58fe0',
  related_document: '#4fb7a0',
  collection_parent: '#a8b3b0',
};

interface SimNode extends SimulationNodeDatum {
  id: string;
  label: string;
  type: GraphNodeType;
  radius: number;
}

interface SimLink extends SimulationLinkDatum<SimNode> {
  id: string;
  edge: GraphEdge;
}

export interface GraphCanvasProps {
  nodes: GraphNode[];
  edges: GraphEdge[];
  selectedNodeId: string | null;
  onSelectNode: (id: string) => void;
  /** Increment to rebuild the force layout and reset the viewport. */
  layoutNonce: number;
  height: number;
}

/**
 * Interactive SVG force graph driven by d3-force.
 * - drag nodes (pinned) / drag background to pan / wheel or buttons to zoom;
 * - selecting a node highlights its neighbourhood;
 * - keyboard: nodes are focusable buttons (Enter/Space); a full entity list
 *   view provides an accessible alternative for managing all entities.
 */
export function GraphCanvas({
  nodes,
  edges,
  selectedNodeId,
  onSelectNode,
  layoutNonce,
  height,
}: GraphCanvasProps) {
  const rawId = useId();
  const arrowId = `kf-graph-arrow-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const simRef = useRef<Simulation<SimNode, SimLink> | null>(null);
  const simMapRef = useRef<Map<string, SimNode>>(new Map());
  const panRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const lastTickRef = useRef(0);
  const latestData = useRef({ nodes, edges });
  latestData.current = { nodes, edges };

  const [width, setWidth] = useState(800);
  const [transform, setTransform] = useState({ x: 0, y: 0, k: 1 });
  const [panning, setPanning] = useState(false);
  const [, setTick] = useState(0);

  const dataKey = useMemo(
    () => `${nodes.map((node) => node.id).join('|')}#${edges.map((edge) => edge.id).join('|')}`,
    [nodes, edges],
  );

  const neighborIds = useMemo(() => {
    const set = new Set<string>();
    if (!selectedNodeId) return set;
    for (const edge of edges) {
      if (edge.source === selectedNodeId) set.add(edge.target);
      if (edge.target === selectedNodeId) set.add(edge.source);
    }
    return set;
  }, [edges, selectedNodeId]);

  /* Measure the container so the simulation centers correctly. */
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const update = (): void => {
      setWidth(Math.max(280, Math.round(element.clientWidth)));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  /* Build / rebuild the force simulation. */
  useEffect(() => {
    const { nodes: ns, edges: es } = latestData.current;
    const centerX = width / 2;
    const centerY = height / 2;
    const degree = new Map<string, number>();
    for (const edge of es) {
      degree.set(edge.source, (degree.get(edge.source) ?? 0) + 1);
      degree.set(edge.target, (degree.get(edge.target) ?? 0) + 1);
    }
    const spread = Math.max(70, Math.min(width, height) * 0.34);
    const count = Math.max(1, ns.length);
    const simNodes: SimNode[] = ns.map((node, index) => {
      const angle = (index / count) * Math.PI * 2;
      const ring = spread * (0.55 + (index % 3) * 0.18);
      return {
        id: node.id,
        label: node.label,
        type: node.type,
        radius: (NODE_BASE_RADIUS[node.type] ?? 9) + Math.min(4, (degree.get(node.id) ?? 0) * 0.6),
        x: centerX + Math.cos(angle) * ring,
        y: centerY + Math.sin(angle) * ring,
      };
    });
    const map = new Map(simNodes.map((node) => [node.id, node]));
    simMapRef.current = map;
    const links: SimLink[] = es.flatMap((edge) => {
      const source = map.get(edge.source);
      const target = map.get(edge.target);
      return source && target ? [{ id: edge.id, edge, source, target }] : [];
    });

    const simulation = forceSimulation<SimNode>(simNodes)
      .force(
        'link',
        forceLink<SimNode, SimLink>(links)
          .id((node) => node.id)
          .distance(80)
          .strength(0.35),
      )
      .force('charge', forceManyBody<SimNode>().strength(-210))
      .force(
        'collide',
        forceCollide<SimNode>().radius((node) => node.radius + 16),
      )
      .force('center', forceCenter(centerX, centerY))
      .force('x', forceX<SimNode>(centerX).strength(0.055))
      .force('y', forceY<SimNode>(centerY).strength(0.055))
      .alphaDecay(0.035)
      .on('tick', () => {
        const now = performance.now();
        if (now - lastTickRef.current >= 40) {
          lastTickRef.current = now;
          setTick((value) => value + 1);
        }
      });

    simRef.current = simulation;
    setTick((value) => value + 1);
    return () => {
      simulation.stop();
    };
  }, [dataKey, width, height, layoutNonce]);

  /* Reset the viewport on an explicit relayout. */
  useEffect(() => {
    setTransform({ x: 0, y: 0, k: 1 });
  }, [layoutNonce]);

  /* Non-passive wheel zoom (React's wheel listener is passive). */
  useEffect(() => {
    const element = svgRef.current;
    if (!element) return;
    const handleWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      setTransform((prev) => {
        const nextK = Math.min(3, Math.max(0.3, prev.k * factor));
        const ratio = nextK / prev.k;
        return {
          k: nextK,
          x: px - (px - prev.x) * ratio,
          y: py - (py - prev.y) * ratio,
        };
      });
    };
    element.addEventListener('wheel', handleWheel, { passive: false });
    return () => element.removeEventListener('wheel', handleWheel);
  }, []);

  const zoomBy = (factor: number): void => {
    setTransform((prev) => {
      const nextK = Math.min(3, Math.max(0.3, prev.k * factor));
      const ratio = nextK / prev.k;
      const cx = width / 2;
      const cy = height / 2;
      return { k: nextK, x: cx - (cx - prev.x) * ratio, y: cy - (cy - prev.y) * ratio };
    });
  };

  const resetView = (): void => setTransform({ x: 0, y: 0, k: 1 });

  /* Background pan */
  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>): void => {
    if (event.button !== 0) return;
    panRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      origX: transform.x,
      origY: transform.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setPanning(true);
  };

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>): void => {
    const pan = panRef.current;
    if (!pan) return;
    setTransform((prev) => ({
      ...prev,
      x: pan.origX + (event.clientX - pan.startX),
      y: pan.origY + (event.clientY - pan.startY),
    }));
  };

  const handlePointerUp = (event: ReactPointerEvent<SVGSVGElement>): void => {
    if (!panRef.current) return;
    panRef.current = null;
    setPanning(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  /* Node drag (pins the node at its new position) */
  const startNodeDrag = (event: ReactPointerEvent<SVGGElement>, id: string): void => {
    event.stopPropagation();
    if (event.button !== 0) return;
    const simNode = simMapRef.current.get(id);
    const svg = svgRef.current;
    if (!simNode || !svg) return;
    const rect = svg.getBoundingClientRect();
    const view = transform;
    const move = (moveEvent: PointerEvent): void => {
      simNode.fx = (moveEvent.clientX - rect.left - view.x) / view.k;
      simNode.fy = (moveEvent.clientY - rect.top - view.y) / view.k;
      simRef.current?.alphaTarget(0.25).restart();
    };
    const end = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      simRef.current?.alphaTarget(0);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    simRef.current?.alphaTarget(0.25).restart();
  };

  const showLabels = transform.k >= 0.58;

  return (
    <div className="kf-graph-canvas" ref={containerRef} data-testid="graph-canvas">
      <svg
        ref={svgRef}
        width={width}
        height={height}
        className={`kf-graph-svg ${panning ? 'is-panning' : ''}`}
        role="group"
        aria-label={`知识图谱画布：${nodes.length} 个节点，${edges.length} 条边。可拖动节点、平移与缩放；也可在实体管理列表中进行键盘操作。`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        data-testid="graph-svg"
      >
        <defs>
          <marker
            id={arrowId}
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#8c9a96" />
          </marker>
        </defs>
        <g transform={`translate(${transform.x} ${transform.y}) scale(${transform.k})`}>
          {edges.map((edge) => {
            const source = simMapRef.current.get(edge.source);
            const target = simMapRef.current.get(edge.target);
            if (!source || !target) return null;
            const highlighted = Boolean(
              selectedNodeId && (edge.source === selectedNodeId || edge.target === selectedNodeId),
            );
            const dimmed = Boolean(selectedNodeId && !highlighted);
            const stroke = EDGE_COLORS[edge.type] ?? '#9aa8a4';
            const x1 = source.x ?? 0;
            const y1 = source.y ?? 0;
            const x2 = target.x ?? 0;
            const y2 = target.y ?? 0;
            const label = edge.label || GRAPH_EDGE_TYPE_LABEL[edge.type] || edge.type;
            return (
              <g key={edge.id} className="kf-graph-edge-group">
                <line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke={stroke}
                  strokeWidth={highlighted ? 2 : 1.1}
                  strokeOpacity={dimmed ? 0.1 : highlighted ? 0.95 : 0.42}
                  strokeDasharray={edge.type === 'mentions' || edge.type === 'related_document' ? '4 4' : undefined}
                  markerEnd={
                    edge.type === 'entity_relation' || edge.type === 'related_document'
                      ? `url(#${arrowId})`
                      : undefined
                  }
                />
                {highlighted && label ? (
                  <text
                    x={(x1 + x2) / 2}
                    y={(y1 + y2) / 2 - 4}
                    textAnchor="middle"
                    className="kf-graph-edge-label"
                  >
                    {label.length > 12 ? `${label.slice(0, 12)}…` : label}
                  </text>
                ) : null}
              </g>
            );
          })}

          {nodes.map((node) => {
            const simNode = simMapRef.current.get(node.id);
            const x = simNode?.x ?? 0;
            const y = simNode?.y ?? 0;
            const radius = simNode?.radius ?? NODE_BASE_RADIUS[node.type] ?? 9;
            const active = selectedNodeId === node.id;
            const neighbor = neighborIds.has(node.id);
            const dimmed = Boolean(selectedNodeId && !active && !neighbor);
            const shortLabel = node.label.length > 14 ? `${node.label.slice(0, 14)}…` : node.label;
            return (
              <g
                key={node.id}
                transform={`translate(${x} ${y})`}
                className={`kf-graph-node ${active ? 'is-active' : ''}`}
                opacity={dimmed ? 0.26 : 1}
                tabIndex={0}
                role="button"
                aria-label={`${GRAPH_NODE_TYPE_LABEL[node.type]}：${node.label}${active ? '（已选中）' : ''}`}
                aria-pressed={active}
                data-node-id={node.id}
                onPointerDown={(event) => startNodeDrag(event, node.id)}
                onClick={(event) => {
                  event.stopPropagation();
                  onSelectNode(node.id);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onSelectNode(node.id);
                  }
                }}
              >
                <circle
                  r={radius}
                  fill={GRAPH_NODE_COLORS[node.type] ?? '#7c8b87'}
                  stroke="var(--kf-surface)"
                  strokeWidth={2}
                />
                {active ? (
                  <circle
                    r={radius + 5}
                    fill="none"
                    stroke={GRAPH_NODE_COLORS[node.type] ?? '#7c8b87'}
                    strokeWidth={1.6}
                    opacity={0.75}
                  />
                ) : null}
                {showLabels || active || neighbor ? (
                  <text y={radius + 13} textAnchor="middle" className="kf-graph-node-label">
                    {shortLabel}
                  </text>
                ) : null}
              </g>
            );
          })}
        </g>
      </svg>

      <div className="kf-graph-controls">
        <Tooltip label="放大" withArrow>
          <ActionIcon variant="default" size="md" aria-label="放大图谱" onClick={() => zoomBy(1.2)}>
            <IconZoomIn size={17} />
          </ActionIcon>
        </Tooltip>
        <Tooltip label="缩小" withArrow>
          <ActionIcon variant="default" size="md" aria-label="缩小图谱" onClick={() => zoomBy(1 / 1.2)}>
            <IconZoomOut size={17} />
          </ActionIcon>
        </Tooltip>
        <Tooltip label="重置视图" withArrow>
          <ActionIcon variant="default" size="md" aria-label="重置缩放与平移" onClick={resetView}>
            <IconFocusCentered size={17} />
          </ActionIcon>
        </Tooltip>
      </div>
      <div className="kf-graph-hint" aria-hidden="true">
        拖动节点调整位置 · 拖动空白平移 · 滚轮缩放
      </div>
    </div>
  );
}
