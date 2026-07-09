"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState, type ComponentType, type Ref } from "react";
import type {
  KnowledgeGraphEdgeView,
  KnowledgeGraphNodeView,
  KnowledgeGraphResponse
} from "../../lib/types";

interface ForceNode extends KnowledgeGraphNodeView {
  x?: number;
  y?: number;
}

interface ForceLink extends Omit<KnowledgeGraphEdgeView, "source" | "target"> {
  source: string | ForceNode;
  target: string | ForceNode;
}

interface ForceGraphProps {
  ref?: Ref<ForceGraphApi>;
  graphData: {
    nodes: ForceNode[];
    links: ForceLink[];
  };
  width: number;
  height: number;
  backgroundColor?: string;
  nodeId?: string;
  linkSource?: string;
  linkTarget?: string;
  linkLabel?: (link: ForceLink) => string;
  linkColor?: (link: ForceLink) => string;
  linkWidth?: (link: ForceLink) => number;
  linkDirectionalArrowLength?: number;
  linkDirectionalArrowRelPos?: number;
  linkDirectionalParticles?: (link: ForceLink) => number;
  linkDirectionalParticleSpeed?: number;
  linkDirectionalParticleWidth?: number;
  cooldownTicks?: number;
  d3AlphaDecay?: number;
  d3VelocityDecay?: number;
  enableNodeDrag?: boolean;
  onNodeClick?: (node: ForceNode) => void;
  onLinkClick?: (link: ForceLink) => void;
  onLinkHover?: (link: ForceLink | null) => void;
  nodeCanvasObject?: (node: ForceNode, ctx: CanvasRenderingContext2D, globalScale: number) => void;
  nodePointerAreaPaint?: (node: ForceNode, color: string, ctx: CanvasRenderingContext2D) => void;
}

interface ForceGraphApi {
  zoomToFit?: (duration?: number, padding?: number) => void;
}

const ForceGraph2D = dynamic(() => import("react-force-graph-2d"), {
  ssr: false,
  loading: () => <div className="knowledge-graph-loading">Loading graph</div>
}) as unknown as ComponentType<ForceGraphProps>;

export function KnowledgeGraphCanvas({
  graph,
  selectedNode,
  selectedEdge,
  fitSignal,
  onSelectNode,
  onSelectEdge
}: {
  graph: KnowledgeGraphResponse | null;
  selectedNode: KnowledgeGraphNodeView | null;
  selectedEdge: KnowledgeGraphEdgeView | null;
  fitSignal: number;
  onSelectNode: (node: KnowledgeGraphNodeView) => void;
  onSelectEdge: (edge: KnowledgeGraphEdgeView) => void;
}) {
  const graphRef = useRef<ForceGraphApi | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<KnowledgeGraphEdgeView | null>(null);
  const [dimensions, setDimensions] = useState({ width: 820, height: 560 });

  useEffect(() => {
    const element = containerRef.current;
    if (!element) {
      return;
    }

    const observer = new ResizeObserver(([entry]) => {
      if (!entry) {
        return;
      }
      setDimensions({
        width: Math.max(360, Math.floor(entry.contentRect.width)),
        height: Math.max(440, Math.floor(entry.contentRect.height))
      });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!fitSignal) {
      return;
    }
    graphRef.current?.zoomToFit?.(420, 64);
  }, [fitSignal]);

  const graphData = useMemo(
    () => ({
      nodes: (graph?.nodes ?? []).map((node) => ({ ...node })),
      links: (graph?.edges ?? []).map((edge) => ({ ...edge }))
    }),
    [graph]
  );

  if (!graph || graph.nodes.length === 0) {
    return (
      <div className="knowledge-graph-empty">
        <span>No indexed graph nodes yet.</span>
      </div>
    );
  }

  return (
    <div className="knowledge-graph-canvas" ref={containerRef}>
      <ForceGraph2D
        ref={graphRef}
        backgroundColor="rgba(3, 7, 18, 0)"
        cooldownTicks={120}
        d3AlphaDecay={0.028}
        d3VelocityDecay={0.34}
        enableNodeDrag
        graphData={graphData}
        height={dimensions.height}
        linkColor={(link) => linkColor(link, selectedEdge)}
        linkDirectionalArrowLength={4}
        linkDirectionalArrowRelPos={1}
        linkDirectionalParticleSpeed={0.006}
        linkDirectionalParticleWidth={2}
        linkDirectionalParticles={(link) => (selectedEdge?.id === link.id || hoveredEdge?.id === link.id ? 3 : 0)}
        linkLabel={(link) => link.contextSummary || link.description || link.label}
        linkSource="source"
        linkTarget="target"
        linkWidth={(link) => (selectedEdge?.id === link.id || hoveredEdge?.id === link.id ? 2.8 : 1.25)}
        nodeCanvasObject={(node, ctx, globalScale) => drawNode(node, ctx, globalScale, selectedNode?.id === node.id)}
        nodeId="id"
        nodePointerAreaPaint={(node, color, ctx) => drawPointerArea(node, color, ctx)}
        onLinkClick={(link) => onSelectEdge(link as KnowledgeGraphEdgeView)}
        onLinkHover={(link) => setHoveredEdge(link ? (link as KnowledgeGraphEdgeView) : null)}
        onNodeClick={(node) => onSelectNode(node)}
        width={dimensions.width}
      />
      {hoveredEdge ? (
        <div className="knowledge-graph-tooltip">
          <strong>{hoveredEdge.label}</strong>
          <span>{hoveredEdge.contextSummary || hoveredEdge.description}</span>
        </div>
      ) : null}
    </div>
  );
}

function drawNode(node: ForceNode, ctx: CanvasRenderingContext2D, globalScale: number, selected: boolean) {
  const x = node.x ?? 0;
  const y = node.y ?? 0;
  const style = nodeStyle(node);
  const radius = selected ? 16 : 13;
  const label = node.label.length > 24 ? `${node.label.slice(0, 21)}...` : node.label;
  const fontSize = Math.max(9, 12 / globalScale);

  ctx.save();
  ctx.shadowColor = style.glow;
  ctx.shadowBlur = selected ? 24 : 13;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = style.fill;
  ctx.fill();
  ctx.lineWidth = selected ? 3.2 : 2;
  ctx.strokeStyle = statusStroke(node, style.stroke);
  ctx.stroke();

  if (node.type === "chat_session") {
    ctx.beginPath();
    ctx.arc(x, y, radius + 5, 0, Math.PI * 2);
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = "rgba(118, 228, 255, 0.58)";
    ctx.stroke();
  }

  ctx.shadowBlur = 0;
  ctx.font = `700 ${fontSize}px Inter, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillStyle = "#dbeafe";
  ctx.fillText(label, x, y + radius + 6, 116);
  ctx.restore();
}

function drawPointerArea(node: ForceNode, color: string, ctx: CanvasRenderingContext2D) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(node.x ?? 0, node.y ?? 0, 24, 0, Math.PI * 2);
  ctx.fill();
}

function nodeStyle(node: KnowledgeGraphNodeView) {
  if (node.type === "chat_session") {
    return { fill: "#0f3144", stroke: "#76e4ff", glow: "rgba(118, 228, 255, 0.72)" };
  }
  if (node.type === "run") {
    return { fill: "#123a72", stroke: "#5aa7ff", glow: "rgba(90, 167, 255, 0.7)" };
  }
  if (node.type === "tool") {
    const completed = String(node.payload.status ?? "").toLowerCase() === "completed";
    return completed
      ? { fill: "#123f34", stroke: "#64e7b2", glow: "rgba(100, 231, 178, 0.62)" }
      : { fill: "#473517", stroke: "#f7c85f", glow: "rgba(247, 200, 95, 0.58)" };
  }
  if (node.type === "repository" || node.type === "connected_resource" || node.type === "connected_account") {
    return { fill: "#0b3d40", stroke: "#4ee2be", glow: "rgba(78, 226, 190, 0.62)" };
  }
  if (node.type === "artifact") {
    return { fill: "#4a3510", stroke: "#f5bd4b", glow: "rgba(245, 189, 75, 0.58)" };
  }
  if (node.type === "memory" || node.type === "milestone" || node.type === "preference") {
    return { fill: "#183b2b", stroke: "#8af0a5", glow: "rgba(138, 240, 165, 0.5)" };
  }
  return { fill: "#202b3f", stroke: "#a8b5c7", glow: "rgba(168, 181, 199, 0.38)" };
}

function statusStroke(node: KnowledgeGraphNodeView, fallback: string) {
  const status = String(node.payload.status ?? node.status).toLowerCase();
  if (status.includes("failed") || status.includes("error")) {
    return "#ff8585";
  }
  if (status.includes("waiting") || status.includes("pending") || status.includes("queued")) {
    return "#ffd37a";
  }
  return fallback;
}

function linkColor(link: ForceLink, selectedEdge: KnowledgeGraphEdgeView | null) {
  if (selectedEdge?.id === link.id) {
    return "rgba(118, 228, 255, 0.95)";
  }
  if (link.type.includes("memory")) {
    return "rgba(138, 240, 165, 0.58)";
  }
  if (link.type.includes("artifact")) {
    return "rgba(245, 189, 75, 0.58)";
  }
  if (link.type.includes("resource") || link.type.includes("repository")) {
    return "rgba(78, 226, 190, 0.58)";
  }
  return "rgba(125, 159, 205, 0.52)";
}
