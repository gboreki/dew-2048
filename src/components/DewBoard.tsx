import React, { useEffect, useRef, useState } from 'react';
import { applyMove } from '../../shared/engine.js';
import { getNumeralFontSize, getPigment } from '../palette';

export interface TileData {
  id: number;
  row: number;
  col: number;
  value: number;
}

export interface TileMovementData {
  id: number;
  value: number;
  fromRow: number;
  fromCol: number;
  toRow: number;
  toCol: number;
  absorbedIntoId: number | null;
}

export interface TileMergeData {
  id: number;
  row: number;
  col: number;
  fromValue: number;
  toValue: number;
  sourceIds: [number, number];
  axis: 'horizontal' | 'vertical';
  direction: 'up' | 'down' | 'left' | 'right';
}

export interface MoveAnimationPacket {
  seq: number;
  direction: 'up' | 'down' | 'left' | 'right';
  movements: TileMovementData[];
  merges: TileMergeData[];
}

export interface SpawnAnimationPacket {
  seq: number;
  tile: TileData;
}

type Direction = 'up' | 'down' | 'left' | 'right';

interface DewBoardProps {
  tiles: TileData[];
  movePacket: MoveAnimationPacket | null;
  spawnPacket: SpawnAnimationPacket | null;
  nudgeDirection: Direction | null;
  onSwipe: (dir: Direction) => void;
}

const BOARD_PX = 440;
const PADDING = 17;
const CELL = 94;
const GAP = 10;
const BASE_R = 32.5; // Core radius; orbiting organic lobes bring total visual radius to ~39px
const DRAG_DEADZONE_PX = 5;
const DRAG_COMMIT_PX = 76; // Generous travel so Stage 1 (pseudopods) and Stage 2 (hourglass) are both easy to feel & see

function cellCenter(row: number, col: number) {
  return {
    x: PADDING + col * (CELL + GAP) + CELL / 2,
    y: PADDING + row * (CELL + GAP) + CELL / 2,
  };
}

interface ActiveSlide {
  id: number;
  value: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  startTime: number;
  duration: number;
  absorbedIntoId: number | null;
  distanceCells: number;
}

interface ActiveMerge {
  id: number;
  x: number;
  y: number;
  fromValue: number;
  toValue: number;
  sourceA: { fromX: number; fromY: number };
  sourceB: { fromX: number; fromY: number };
  axis: 'horizontal' | 'vertical';
  startTime: number;
  slideDuration: number;
  wobbleDuration: number;
  fromDrag: boolean;
}

interface ActiveSpawn {
  id: number;
  x: number;
  y: number;
  value: number;
  startTime: number;
  duration: number;
}

interface WatercolorBloom {
  x: number;
  y: number;
  color: string;
  edgeColor: string;
  maxRadius: number;
  startTime: number;
  duration: number;
  seed: number;
  isSpawnRipple?: boolean;
  flecks: { angle: number; dist: number; size: number }[];
}

interface ScorePop {
  id: number;
  x: number;
  y: number;
  value: number;
  color: string;
  startTime: number;
  duration: number;
}

interface WetTrail {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  startTime: number;
  duration: number;
}

interface DragPreviewState {
  active: boolean;
  pointerId: number | null;
  startX: number;
  startY: number;
  startTime: number;
  direction: Direction | null;
  /** 0..1.18 continuous pull progress */
  progress: number;
  predicted: {
    changed: boolean;
    movements: TileMovementData[];
    merges: TileMergeData[];
  } | null;
  releasing: boolean;
  releaseStartTime: number;
  releaseFromProgress: number;
  releaseDuration: number;
}

function easeOutCubic(t: number) {
  return 1 - Math.pow(1 - t, 3);
}

function easeOutQuad(t: number) {
  return 1 - (1 - t) * (1 - t);
}

function easeInOutCubic(t: number) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function clamp01(v: number) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clamp(v: number, min: number, max: number) {
  return v < min ? min : v > max ? max : v;
}

function dirVector(dir: Direction) {
  switch (dir) {
    case 'left':
      return { dx: -1, dy: 0 };
    case 'right':
      return { dx: 1, dy: 0 };
    case 'up':
      return { dx: 0, dy: -1 };
    case 'down':
      return { dx: 0, dy: 1 };
  }
}

/**
 * Append a multi-lobe organic living watercolor droplet inside a filtered `<g>` group.
 * Because the parent `<g>` uses `#dew-lava-filter` (Gaussian blur + alpha threshold +
 * unified eroded watercolor rim + unified specular crescent), these overlapping soft circles
 * melt into a single genuinely asymmetrical, breathing amoeba/dewdrop silhouette!
 */
function appendOrganicDropletBody(
  parent: SVGGElement,
  svgNS: string,
  cx: number,
  cy: number,
  scaleX: number,
  scaleY: number,
  seed: number,
  now: number,
  fill: string,
  wobbleBoost = 1
) {
  // Core liquid mass
  const core = document.createElementNS(svgNS, 'ellipse');
  core.setAttribute('cx', cx.toFixed(2));
  core.setAttribute('cy', cy.toFixed(2));
  core.setAttribute('rx', (BASE_R * scaleX).toFixed(2));
  core.setAttribute('ry', (BASE_R * scaleY).toFixed(2));
  core.setAttribute('fill', fill);
  parent.appendChild(core);

  // 3 gently drifting asymmetrical lobes so every droplet feels like real resting fluid,
  // never a sterile geometric circle or rigid square
  const t = now * 0.0011;
  for (let i = 0; i < 3; i++) {
    const baseAng = seed * 2.13 + (i * Math.PI * 2) / 3;
    const ang = baseAng + Math.sin(t * (0.8 + i * 0.27) + seed + i * 1.7) * 0.42;
    const dist =
      (12.2 + 3.4 * Math.sin(t * (1.05 + i * 0.2) + seed * 1.9 + i * 2.4)) * wobbleBoost;
    const lobeR = 17.5 + 2.4 * Math.cos(t * 0.9 + seed + i * 1.3);

    const lx = cx + Math.cos(ang) * dist * scaleX;
    const ly = cy + Math.sin(ang) * dist * scaleY;

    const lobe = document.createElementNS(svgNS, 'circle');
    lobe.setAttribute('cx', lx.toFixed(2));
    lobe.setAttribute('cy', ly.toFixed(2));
    lobe.setAttribute('r', (lobeR * Math.min(scaleX, scaleY)).toFixed(2));
    lobe.setAttribute('fill', fill);
    parent.appendChild(lobe);
  }
}

/**
 * Append a pronounced, chunky rounded pseudopod / ferrofluid tongue reaching out
 * from (cx, cy) along unit vector (ux, uy).
 * Produces the exact pear/mushroom reaching silhouette (Stage 1) and naturally snaps
 * into a cinched concave hourglass waist when two opposing pseudopods meet (Stage 2)!
 */
function appendPseudopod(
  parent: SVGGElement,
  svgNS: string,
  cx: number,
  cy: number,
  ux: number,
  uy: number,
  reachDist: number,
  tipRadius: number,
  stemRadius: number,
  fill: string
) {
  if (reachDist <= 2 || tipRadius <= 2) return;

  // Slightly pinched stem connecting main droplet body to the bulbous reaching tip
  const stem = document.createElementNS(svgNS, 'circle');
  stem.setAttribute('cx', (cx + ux * reachDist * 0.56).toFixed(2));
  stem.setAttribute('cy', (cy + uy * reachDist * 0.56).toFixed(2));
  stem.setAttribute('r', stemRadius.toFixed(2));
  stem.setAttribute('fill', fill);
  parent.appendChild(stem);

  // Chunky rounded pseudopod tip reaching across the gap toward the twin droplet
  const tip = document.createElementNS(svgNS, 'circle');
  tip.setAttribute('cx', (cx + ux * reachDist).toFixed(2));
  tip.setAttribute('cy', (cy + uy * reachDist).toFixed(2));
  tip.setAttribute('r', tipRadius.toFixed(2));
  tip.setAttribute('fill', fill);
  parent.appendChild(tip);
}

function appendCrispNumeral(
  overlayRoot: SVGGElement,
  svgNS: string,
  x: number,
  y: number,
  value: number,
  alpha: number,
  scale = 1
) {
  if (alpha <= 0.02) return;
  const pig = getPigment(value);
  const txt = document.createElementNS(svgNS, 'text');
  txt.setAttribute('x', x.toFixed(2));
  txt.setAttribute('y', (y + 1).toFixed(2));
  txt.setAttribute('text-anchor', 'middle');
  txt.setAttribute('dominant-baseline', 'central');
  txt.setAttribute('fill', pig.ink);
  txt.setAttribute('opacity', clamp01(alpha).toFixed(2));
  txt.setAttribute('class', 'dew-numeral');
  txt.setAttribute('font-size', (getNumeralFontSize(value) * scale).toFixed(1));
  txt.textContent = String(value);
  overlayRoot.appendChild(txt);
}

export const DewBoard: React.FC<DewBoardProps> = ({
  tiles,
  movePacket,
  spawnPacket,
  nudgeDirection,
  onSwipe,
}) => {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const svgGooRootRef = useRef<SVGGElement | null>(null);
  const svgOverlayRootRef = useRef<SVGGElement | null>(null);
  const [isDraggingUI, setIsDraggingUI] = useState(false);

  const tilesRef = useRef<TileData[]>(tiles);
  tilesRef.current = tiles;

  const slidesRef = useRef<Map<number, ActiveSlide>>(new Map());
  const mergesRef = useRef<Map<number, ActiveMerge>>(new Map());
  const spawnsRef = useRef<Map<number, ActiveSpawn>>(new Map());
  const bloomsRef = useRef<WatercolorBloom[]>([]);
  const trailsRef = useRef<WetTrail[]>([]);
  const popsRef = useRef<ScorePop[]>([]);
  const popIdRef = useRef(1);

  const lastRenderedPosRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pendingDragStartPositionsRef = useRef<Map<number, { x: number; y: number }> | null>(null);

  const dragRef = useRef<DragPreviewState>({
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    startTime: 0,
    direction: null,
    progress: 0,
    predicted: null,
    releasing: false,
    releaseStartTime: 0,
    releaseFromProgress: 0,
    releaseDuration: 230,
  });

  const lastMoveSeqRef = useRef(0);
  const lastSpawnSeqRef = useRef(0);

  // Ingest committed move packet into liquid coalescence physics
  useEffect(() => {
    if (!movePacket || movePacket.seq === lastMoveSeqRef.current) return;
    lastMoveSeqRef.current = movePacket.seq;

    const now = performance.now();
    const dragStarts = pendingDragStartPositionsRef.current;
    pendingDragStartPositionsRef.current = null;

    const moveById = new Map<number, TileMovementData>();
    for (const m of movePacket.movements) {
      moveById.set(m.id, m);
    }

    for (const m of movePacket.movements) {
      if (m.absorbedIntoId !== null) continue;
      const cellFrom = cellCenter(m.fromRow, m.fromCol);
      const from = dragStarts?.get(m.id) ?? cellFrom;
      const to = cellCenter(m.toRow, m.toCol);
      const pixelDist = Math.hypot(to.x - from.x, to.y - from.y);
      const dist = Math.abs(m.toRow - m.fromRow) + Math.abs(m.toCol - m.fromCol);

      if (dist > 0 || pixelDist > 2) {
        slidesRef.current.set(m.id, {
          id: m.id,
          value: m.value,
          fromX: from.x,
          fromY: from.y,
          toX: to.x,
          toY: to.y,
          startTime: now,
          duration: dragStarts ? Math.max(125, 135 + pixelDist * 0.24) : 175 + dist * 20,
          absorbedIntoId: null,
          distanceCells: Math.max(1, dist),
        });
        const pig = getPigment(m.value);
        trailsRef.current.push({
          x1: from.x,
          y1: from.y,
          x2: to.x,
          y2: to.y,
          color: pig.bleed,
          startTime: now,
          duration: 300,
        });
      }
    }

    for (const merge of movePacket.merges) {
      const mA = moveById.get(merge.sourceIds[0]);
      const mB = moveById.get(merge.sourceIds[1]);
      const dest = cellCenter(merge.row, merge.col);
      const cellSrcA = mA ? cellCenter(mA.fromRow, mA.fromCol) : dest;
      const cellSrcB = mB ? cellCenter(mB.fromRow, mB.fromCol) : dest;
      const srcA = dragStarts?.get(merge.sourceIds[0]) ?? cellSrcA;
      const srcB = dragStarts?.get(merge.sourceIds[1]) ?? cellSrcB;

      const distA = Math.hypot(dest.x - srcA.x, dest.y - srcA.y);
      const distB = Math.hypot(dest.x - srcB.x, dest.y - srcB.y);
      const maxPx = Math.max(distA, distB);
      // Give keyboard merges enough beat time to show the reaching pseudopod + pinched hourglass snap
      const slideDuration = dragStarts
        ? clamp(130 + maxPx * 0.42, 135, 220)
        : clamp(210 + maxPx * 0.28, 220, 300);

      mergesRef.current.set(merge.id, {
        id: merge.id,
        x: dest.x,
        y: dest.y,
        fromValue: merge.fromValue,
        toValue: merge.toValue,
        sourceA: { fromX: srcA.x, fromY: srcA.y },
        sourceB: { fromX: srcB.x, fromY: srcB.y },
        axis: merge.axis,
        startTime: now,
        slideDuration,
        wobbleDuration: 460,
        fromDrag: Boolean(dragStarts),
      });

      const targetPig = getPigment(merge.toValue);
      const fleckCount = merge.toValue >= 64 ? 9 : 6;
      const flecks = Array.from({ length: fleckCount }, (_, i) => ({
        angle: (i / fleckCount) * Math.PI * 2 + ((merge.id * 1.37) % 1.2),
        dist: 34 + ((merge.id * 17 + i * 29) % 28),
        size: 2.2 + ((merge.id + i * 7) % 4) * 1.1,
      }));

      bloomsRef.current.push({
        x: dest.x,
        y: dest.y,
        color: targetPig.bleed,
        edgeColor: targetPig.edge,
        maxRadius: merge.toValue >= 128 ? 76 : 62,
        startTime: now + slideDuration * 0.62,
        duration: 960,
        seed: merge.id * 13.7,
        flecks,
      });

      if (merge.toValue >= 8) {
        popsRef.current.push({
          id: popIdRef.current++,
          x: dest.x,
          y: dest.y - 18,
          value: merge.toValue,
          color: targetPig.edge,
          startTime: now + slideDuration * 0.68,
          duration: 700,
        });
      }
    }
  }, [movePacket]);

  // Ingest authoritative server-spawned dewdrop
  useEffect(() => {
    if (!spawnPacket || spawnPacket.seq === lastSpawnSeqRef.current) return;
    lastSpawnSeqRef.current = spawnPacket.seq;

    const now = performance.now();
    const { tile } = spawnPacket;
    const pos = cellCenter(tile.row, tile.col);

    spawnsRef.current.set(tile.id, {
      id: tile.id,
      x: pos.x,
      y: pos.y,
      value: tile.value,
      startTime: now,
      duration: 300,
    });

    const pig = getPigment(tile.value);
    bloomsRef.current.push({
      x: pos.x,
      y: pos.y,
      color: pig.bleed,
      edgeColor: pig.edge,
      maxRadius: 46,
      startTime: now,
      duration: 540,
      seed: tile.id * 7.1,
      isSpawnRipple: true,
      flecks: [],
    });
  }, [spawnPacket]);

  // 60fps Hybrid Render Loop
  useEffect(() => {
    let rafId = 0;
    const svgNS = 'http://www.w3.org/2000/svg';

    const renderFrame = (now: number) => {
      // 1. Prune expired animations
      for (const [id, s] of slidesRef.current) {
        if (now - s.startTime >= s.duration) slidesRef.current.delete(id);
      }
      for (const [id, m] of mergesRef.current) {
        if (now - m.startTime >= m.slideDuration + m.wobbleDuration) {
          mergesRef.current.delete(id);
        }
      }
      for (const [id, sp] of spawnsRef.current) {
        if (now - sp.startTime >= sp.duration) spawnsRef.current.delete(id);
      }
      bloomsRef.current = bloomsRef.current.filter((b) => now - b.startTime < b.duration);
      trailsRef.current = trailsRef.current.filter((tr) => now - tr.startTime < tr.duration);
      popsRef.current = popsRef.current.filter((p) => now - p.startTime < p.duration);

      const drag = dragRef.current;
      let effectiveDragP = 0;
      if (drag.active && drag.direction && drag.predicted) {
        effectiveDragP = drag.progress;
      } else if (drag.releasing && drag.direction && drag.predicted) {
        const rp = clamp01((now - drag.releaseStartTime) / drag.releaseDuration);
        if (rp >= 1) {
          drag.releasing = false;
          drag.direction = null;
          drag.predicted = null;
          drag.progress = 0;
          effectiveDragP = 0;
        } else {
          // Elastic liquid snap-back wobble when released before commit
          const decay = Math.exp(-5.0 * rp);
          const bounce = Math.cos(rp * Math.PI * 2.4);
          effectiveDragP = Math.max(0, drag.releaseFromProgress * decay * (0.68 + 0.32 * bounce));
        }
      }

      // 2. Render Layer 0: Watercolor Paper Bleed Canvas
      const canvas = canvasRef.current;
      if (canvas) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const targetW = BOARD_PX * dpr;
        const targetH = BOARD_PX * dpr;
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, BOARD_PX, BOARD_PX);

          for (const tr of trailsRef.current) {
            const p = clamp01((now - tr.startTime) / tr.duration);
            const alpha = (1 - easeOutCubic(p)) * 0.28;
            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.strokeStyle = tr.color;
            ctx.lineCap = 'round';
            ctx.lineWidth = 34 * (1 - p * 0.35);
            ctx.beginPath();
            ctx.moveTo(tr.x1, tr.y1);
            ctx.lineTo(tr.x2, tr.y2);
            ctx.stroke();
            ctx.restore();
          }

          // Subtle paper wash glow under hourglass merges once waist snaps together (Stage 2)
          if (effectiveDragP > 0.42 && drag.predicted && drag.predicted.merges.length > 0) {
            const auraP = clamp01((effectiveDragP - 0.42) / 0.58);
            const tileMap = new Map(tilesRef.current.map((t) => [t.id, t]));
            for (const merge of drag.predicted.merges) {
              const tA = tileMap.get(merge.sourceIds[0]);
              const tB = tileMap.get(merge.sourceIds[1]);
              if (!tA || !tB) continue;
              const pA = lastRenderedPosRef.current.get(tA.id) || cellCenter(tA.row, tA.col);
              const pB = lastRenderedPosRef.current.get(tB.id) || cellCenter(tB.row, tB.col);
              const mx = (pA.x + pB.x) / 2;
              const my = (pA.y + pB.y) / 2;
              const nextPig = getPigment(merge.toValue);
              const r = 24 + 34 * easeOutQuad(auraP);
              const grad = ctx.createRadialGradient(mx, my, 4, mx, my, r);
              grad.addColorStop(0, nextPig.bleed);
              grad.addColorStop(1, 'rgba(255,255,255,0)');
              ctx.save();
              ctx.globalAlpha = 0.56 * auraP;
              ctx.fillStyle = grad;
              ctx.beginPath();
              ctx.arc(mx, my, r, 0, Math.PI * 2);
              ctx.fill();
              ctx.restore();
            }
          }

          for (const b of bloomsRef.current) {
            if (now < b.startTime) continue;
            const p = clamp01((now - b.startTime) / b.duration);
            const eased = easeOutCubic(p);
            const fade = Math.pow(1 - p, 1.45);
            const r = 14 + (b.maxRadius - 14) * eased;

            ctx.save();
            if (b.isSpawnRipple) {
              ctx.globalAlpha = fade * 0.45;
              ctx.strokeStyle = b.edgeColor;
              ctx.lineWidth = 2.2 * (1 - p * 0.6);
              ctx.beginPath();
              ctx.arc(b.x, b.y, r, 0, Math.PI * 2);
              ctx.stroke();
            } else {
              const grad = ctx.createRadialGradient(b.x, b.y, r * 0.12, b.x, b.y, r);
              grad.addColorStop(0, 'rgba(255,255,255,0)');
              grad.addColorStop(0.55, b.color);
              grad.addColorStop(0.88, b.color);
              grad.addColorStop(1, 'rgba(255,255,255,0)');

              ctx.globalAlpha = fade * 0.8;
              ctx.fillStyle = grad;
              ctx.beginPath();
              const lobes = 24;
              for (let i = 0; i <= lobes; i++) {
                const ang = (i / lobes) * Math.PI * 2;
                const wobble =
                  1 +
                  0.1 * Math.sin(ang * 5 + b.seed) +
                  0.06 * Math.cos(ang * 3 - b.seed * 0.7);
                const px = b.x + Math.cos(ang) * r * wobble;
                const py = b.y + Math.sin(ang) * r * wobble;
                if (i === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
              }
              ctx.closePath();
              ctx.fill();

              ctx.globalAlpha = fade * 0.36;
              ctx.strokeStyle = b.edgeColor;
              ctx.lineWidth = 1.6;
              ctx.stroke();

              for (const fl of b.flecks) {
                const d = fl.dist * (0.45 + 0.62 * eased);
                const fx = b.x + Math.cos(fl.angle) * d;
                const fy = b.y + Math.sin(fl.angle) * d;
                ctx.globalAlpha = fade * 0.62;
                ctx.fillStyle = b.edgeColor;
                ctx.beginPath();
                ctx.arc(fx, fy, fl.size * (1 - p * 0.35), 0, Math.PI * 2);
                ctx.fill();
              }
            }
            ctx.restore();
          }
        }
      }

      // 3. Render Layer 1 (Unified Filtered Organic Lava/Watercolor Blobs) & Layer 2 (Crisp Numerals)
      const gooRoot = svgGooRootRef.current;
      const overlayRoot = svgOverlayRootRef.current;
      if (gooRoot && overlayRoot) {
        while (gooRoot.firstChild) gooRoot.removeChild(gooRoot.firstChild);
        while (overlayRoot.firstChild) overlayRoot.removeChild(overlayRoot.firstChild);

        const currentTiles = tilesRef.current;
        const nextRenderedPos = new Map<number, { x: number; y: number }>();

        const showFerroDrag =
          effectiveDragP > 0.01 &&
          drag.direction !== null &&
          drag.predicted !== null &&
          mergesRef.current.size === 0 &&
          slidesRef.current.size === 0;

        if (showFerroDrag && drag.direction && drag.predicted) {
          const dir = drag.direction;
          const vec = dirVector(dir);
          const pNorm = clamp01(effectiveDragP);
          const overPull = Math.max(0, effectiveDragP - 1);

          // Stage 1 (0.0 -> 0.48): Separate droplets sprout chunky reaching pseudopods across air gap!
          const stage1P = clamp01(pNorm / 0.48);
          // Stage 2 (0.46 -> 1.0): Surface-tension snap into ONE cinched hourglass peanut contour!
          const stage2P = clamp01((pNorm - 0.46) / 0.54);

          const tileById = new Map(currentTiles.map((t) => [t.id, t]));
          const moveById = new Map(drag.predicted.movements.map((m) => [m.id, m]));
          const mergeHandledIds = new Set<number>();

          // 3A. Predicted MERGING PAIRS — unified `#dew-lava-filter` group!
          for (const merge of drag.predicted.merges) {
            const idA = merge.sourceIds[0];
            const idB = merge.sourceIds[1];
            const tA = tileById.get(idA);
            const tB = tileById.get(idB);
            if (!tA || !tB) continue;
            mergeHandledIds.add(idA);
            mergeHandledIds.add(idB);

            const startA = cellCenter(tA.row, tA.col);
            const startB = cellCenter(tB.row, tB.col);
            const dest = cellCenter(merge.row, merge.col);

            const initDist = Math.hypot(startB.x - startA.x, startB.y - startA.y);
            // If tiles are separated by empty cells (>120px), slide the trailing tile closer
            // during Stage 1/2 so they actually close the distance and snap into the hourglass!
            const farGapFactor = initDist > 120 ? 0.68 : 0.28;
            const travelFrac =
              0.08 * easeOutQuad(stage1P) + (farGapFactor * easeOutQuad(stage2P) + 0.08 * overPull);

            let ax = startA.x + (dest.x - startA.x) * travelFrac;
            let ay = startA.y + (dest.y - startA.y) * travelFrac;
            let bx = startB.x + (dest.x - startB.x) * travelFrac;
            let by = startB.y + (dest.y - startB.y) * travelFrac;

            // Direction vector from A to B
            const dxAB = bx - ax;
            const dyAB = by - ay;
            const distAB = Math.hypot(dxAB, dyAB) || 1;
            const ux = dxAB / distAB;
            const uy = dyAB / distAB;

            // Subtle mutual magnetic lean once Stage 2 hourglass snaps
            if (stage2P > 0) {
              const pullIn = Math.min(11, distAB * 0.14) * easeOutQuad(stage2P);
              ax += ux * pullIn;
              ay += uy * pullIn;
              bx -= ux * pullIn;
              by -= uy * pullIn;
            }

            nextRenderedPos.set(idA, { x: ax, y: ay });
            nextRenderedPos.set(idB, { x: bx, y: by });

            const curDist = Math.hypot(bx - ax, by - ay);
            const fromPig = getPigment(merge.fromValue);
            const toPig = getPigment(merge.toValue);

            const pairGroup = document.createElementNS(svgNS, 'g');
            pairGroup.setAttribute('filter', 'url(#dew-lava-filter)');

            // Organic fluid bodies of A and B (slightly narrower perpendicular as mass flows into pseudopod!)
            const stretchAlong = 1 + 0.06 * stage1P + 0.07 * stage2P;
            const narrowPerp = 1 - 0.05 * stage1P - 0.05 * stage2P;
            const sx = merge.axis === 'horizontal' ? stretchAlong : narrowPerp;
            const sy = merge.axis === 'vertical' ? stretchAlong : narrowPerp;

            appendOrganicDropletBody(pairGroup, svgNS, ax, ay, sx, sy, idA, now, fromPig.base, 1.12);
            appendOrganicDropletBody(pairGroup, svgNS, bx, by, sx, sy, idB, now, fromPig.base, 1.12);

            // Stage 1: Pronounced chunky rounded pseudopods reaching out from BOTH droplets!
            // At stage1P = 1.0 (before stage2), tips extend ~28px from center (leaving a clear ~16px air gap for adjacent cells!)
            // During Stage 2, tips surge forward from 28px -> curDist*0.47, snapping the metaball waist shut into the pinched hourglass!
            const maxStage1Reach = Math.min(28.5, curDist * 0.28);
            const stage2Reach = Math.min(curDist * 0.46, maxStage1Reach + 24);
            const reachDist =
              maxStage1Reach * easeOutCubic(stage1P) +
              (stage2Reach - maxStage1Reach) * easeOutQuad(stage2P);

            const tipR = 13.5 + 3.2 * easeOutQuad(stage1P) + 2.5 * stage2P;
            const stemR = 11.2 + 2.0 * stage1P + 3.0 * stage2P;

            appendPseudopod(pairGroup, svgNS, ax, ay, ux, uy, reachDist, tipR, stemR, fromPig.base);
            appendPseudopod(pairGroup, svgNS, bx, by, -ux, -uy, reachDist, tipR, stemR, fromPig.base);

            // Stage 2 Hourglass cinched waist bridge (ONLY appears past stage2P > 0.08 so Stage 1 stays cleanly separated!)
            if (stage2P > 0.08 && curDist > 12) {
              const waistP = clamp01((stage2P - 0.08) / 0.92);
              const mx = (ax + bx) / 2;
              const my = (ay + by) / 2;

              // Concave pinched waist — intentionally narrower than the two main bulbs so it creates
              // the iconic hourglass/peanut silhouette from the sketch!
              const waistLen = Math.max(14, curDist * 0.34);
              const waistThick = 10.5 + 6.5 * easeOutQuad(waistP) + 2.5 * overPull;
              const waist = document.createElementNS(svgNS, 'ellipse');
              waist.setAttribute('cx', mx.toFixed(2));
              waist.setAttribute('cy', my.toFixed(2));
              waist.setAttribute(
                'rx',
                (merge.axis === 'horizontal' ? waistLen : waistThick).toFixed(2)
              );
              waist.setAttribute(
                'ry',
                (merge.axis === 'vertical' ? waistLen : waistThick).toFixed(2)
              );
              waist.setAttribute('fill', fromPig.base);
              pairGroup.appendChild(waist);

              // Subtle next-tier pigment bloom glowing right inside the pinched hourglass neck!
              if (waistP > 0.35) {
                const heartP = clamp01((waistP - 0.35) / 0.65);
                const heart = document.createElementNS(svgNS, 'ellipse');
                heart.setAttribute('cx', mx.toFixed(2));
                heart.setAttribute('cy', my.toFixed(2));
                heart.setAttribute(
                  'rx',
                  ((merge.axis === 'horizontal' ? 14 : 9.5) * heartP).toFixed(2)
                );
                heart.setAttribute(
                  'ry',
                  ((merge.axis === 'vertical' ? 14 : 9.5) * heartP).toFixed(2)
                );
                heart.setAttribute('fill', toPig.base);
                heart.setAttribute('opacity', (0.68 * heartP).toFixed(2));
                pairGroup.appendChild(heart);
              }
            }

            gooRoot.appendChild(pairGroup);

            // Crisp unfiltered numerals floating cleanly over the unified hourglass blob (no seam!)
            appendCrispNumeral(overlayRoot, svgNS, ax, ay, tA.value, 1, 1);
            appendCrispNumeral(overlayRoot, svgNS, bx, by, tB.value, 1, 1);
          }

          // 3B. Non-merging tiles: individual filtered organic droplets leaning subtly with the drag
          for (const tile of currentTiles) {
            if (mergeHandledIds.has(tile.id)) continue;
            const m = moveById.get(tile.id);
            const rest = cellCenter(tile.row, tile.col);
            const dest = m ? cellCenter(m.toRow, m.toCol) : rest;
            const travelX = dest.x - rest.x;
            const travelY = dest.y - rest.y;
            const canSlide = Math.hypot(travelX, travelY) > 1;

            let x = rest.x;
            let y = rest.y;
            let sx = 1;
            let sy = 1;

            if (canSlide) {
              const frac = 0.28 * easeOutQuad(pNorm) + 0.06 * overPull;
              x = rest.x + travelX * frac;
              y = rest.y + travelY * frac;
              const isHoriz = Math.abs(travelX) > Math.abs(travelY);
              const stretch = 0.08 * easeOutQuad(pNorm);
              sx = isHoriz ? 1 + stretch : 1 - stretch * 0.4;
              sy = isHoriz ? 1 - stretch * 0.4 : 1 + stretch;
            } else {
              const resist = 3.0 * easeOutQuad(pNorm);
              x = rest.x + vec.dx * resist;
              y = rest.y + vec.dy * resist;
            }

            nextRenderedPos.set(tile.id, { x, y });

            const pig = getPigment(tile.value);
            const soloGroup = document.createElementNS(svgNS, 'g');
            soloGroup.setAttribute('filter', 'url(#dew-lava-filter)');
            appendOrganicDropletBody(soloGroup, svgNS, x, y, sx, sy, tile.id, now, pig.base, 1.0);
            gooRoot.appendChild(soloGroup);

            appendCrispNumeral(overlayRoot, svgNS, x, y, tile.value, 1, 1);
          }

          lastRenderedPosRef.current = nextRenderedPos;
          rafId = requestAnimationFrame(renderFrame);
          return;
        }

        // 3C. Standard resting / committed slide / organic hourglass merge coalescence rendering
        for (const tile of currentTiles) {
          const merge = mergesRef.current.get(tile.id);
          const slide = slidesRef.current.get(tile.id);
          const spawn = spawnsRef.current.get(tile.id);
          const restPos = cellCenter(tile.row, tile.col);

          if (merge) {
            nextRenderedPos.set(tile.id, { x: merge.x, y: merge.y });
            const elapsed = now - merge.startTime;
            const slideP = clamp01(elapsed / merge.slideDuration);
            const wobbleP = clamp01((elapsed - merge.slideDuration * 0.62) / merge.wobbleDuration);

            const fromPig = getPigment(merge.fromValue);
            const toPig = getPigment(merge.toValue);

            const pairGroup = document.createElementNS(svgNS, 'g');
            pairGroup.setAttribute('filter', 'url(#dew-lava-filter)');

            if (slideP < 0.94) {
              const moveT = easeInOutCubic(clamp01(slideP / 0.88));
              const ax = merge.sourceA.fromX + (merge.x - merge.sourceA.fromX) * moveT;
              const ay = merge.sourceA.fromY + (merge.y - merge.sourceA.fromY) * moveT;
              const bx = merge.sourceB.fromX + (merge.x - merge.sourceB.fromX) * moveT;
              const by = merge.sourceB.fromY + (merge.y - merge.sourceB.fromY) * moveT;

              const dx = bx - ax;
              const dy = by - ay;
              const dist = Math.hypot(dx, dy);
              const ux = dist > 0.5 ? dx / dist : 1;
              const uy = dist > 0.5 ? dy / dist : 0;

              const stretchAmt = Math.sin(moveT * Math.PI) * 0.16;
              const sx = merge.axis === 'horizontal' ? 1 + stretchAmt : 1 - stretchAmt * 0.4;
              const sy = merge.axis === 'vertical' ? 1 + stretchAmt : 1 - stretchAmt * 0.4;

              appendOrganicDropletBody(pairGroup, svgNS, ax, ay, sx, sy, merge.id * 2, now, fromPig.base, 1.05);
              appendOrganicDropletBody(pairGroup, svgNS, bx, by, sx, sy, merge.id * 2 + 1, now, fromPig.base, 1.05);

              // Show pseudopods -> hourglass bridge during committed slide too!
              if (dist > 8) {
                const reach = Math.min(dist * 0.46, 36);
                appendPseudopod(pairGroup, svgNS, ax, ay, ux, uy, reach, 17, 13.5, fromPig.base);
                appendPseudopod(pairGroup, svgNS, bx, by, -ux, -uy, reach, 17, 13.5, fromPig.base);

                if (dist < 118) {
                  const mx = (ax + bx) / 2;
                  const my = (ay + by) / 2;
                  const bridgeStrength = clamp01(1 - dist / 118);
                  const waist = document.createElementNS(svgNS, 'ellipse');
                  waist.setAttribute('cx', mx.toFixed(2));
                  waist.setAttribute('cy', my.toFixed(2));
                  waist.setAttribute(
                    'rx',
                    (merge.axis === 'horizontal' ? dist * 0.38 : 12 + 15 * bridgeStrength).toFixed(2)
                  );
                  waist.setAttribute(
                    'ry',
                    (merge.axis === 'vertical' ? dist * 0.38 : 12 + 15 * bridgeStrength).toFixed(2)
                  );
                  waist.setAttribute('fill', fromPig.base);
                  pairGroup.appendChild(waist);
                }
              }

              const srcAlpha = clamp01(1 - moveT * 1.4);
              appendCrispNumeral(overlayRoot, svgNS, ax, ay, merge.fromValue, srcAlpha, 1);
              appendCrispNumeral(overlayRoot, svgNS, bx, by, merge.fromValue, srcAlpha, 1);
            }

            if (wobbleP > 0) {
              // Juicy surface-tension gulp & damped harmonic wobble
              const decay = Math.exp(-5.0 * wobbleP);
              const osc = Math.cos(wobbleP * Math.PI * 3.2);
              const impactSquash = -0.25 * decay * osc;
              const volumePop = 1 + 0.16 * Math.sin(clamp01(wobbleP * 2.1) * Math.PI) * decay;

              const sx =
                volumePop * (merge.axis === 'horizontal' ? 1 + impactSquash : 1 - impactSquash * 0.82);
              const sy =
                volumePop * (merge.axis === 'vertical' ? 1 + impactSquash : 1 - impactSquash * 0.82);

              const bloomFillP = easeOutCubic(clamp01(wobbleP / 0.42));

              if (bloomFillP < 0.96) {
                appendOrganicDropletBody(
                  pairGroup,
                  svgNS,
                  merge.x,
                  merge.y,
                  sx,
                  sy,
                  merge.id,
                  now,
                  fromPig.base,
                  1 + 0.35 * decay
                );
              }

              const newScale = 0.32 + 0.68 * bloomFillP;
              appendOrganicDropletBody(
                pairGroup,
                svgNS,
                merge.x,
                merge.y,
                sx * newScale,
                sy * newScale,
                merge.id + 7,
                now,
                toPig.base,
                1 + 0.35 * decay
              );

              const txtAlpha = easeOutCubic(clamp01(wobbleP / 0.25));
              const txtScale = 0.75 + 0.25 * easeOutCubic(clamp01(wobbleP / 0.36));
              appendCrispNumeral(overlayRoot, svgNS, merge.x, merge.y, tile.value, txtAlpha, txtScale);
            }

            gooRoot.appendChild(pairGroup);
            continue;
          }

          let x = restPos.x;
          let y = restPos.y;
          let sx = 1;
          let sy = 1;
          let alpha = 1;

          if (slide) {
            const p = clamp01((now - slide.startTime) / slide.duration);
            const t = easeOutCubic(p);
            x = slide.fromX + (slide.toX - slide.fromX) * t;
            y = slide.fromY + (slide.toY - slide.fromY) * t;

            const vel = Math.sin(p * Math.PI) * Math.min(0.18, 0.065 * slide.distanceCells);
            const horiz = Math.abs(slide.toX - slide.fromX) > Math.abs(slide.toY - slide.fromY);
            sx = horiz ? 1 + vel : 1 - vel * 0.42;
            sy = horiz ? 1 - vel * 0.42 : 1 + vel;
          } else if (spawn) {
            const p = clamp01((now - spawn.startTime) / spawn.duration);
            const bounce =
              p < 0.62
                ? easeOutCubic(p / 0.62) * 1.12
                : 1.12 - 0.12 * easeOutCubic((p - 0.62) / 0.38);
            sx = Math.max(0.12, bounce);
            sy = Math.max(0.12, bounce);
            alpha = clamp01(p * 2.2);
          }

          nextRenderedPos.set(tile.id, { x, y });

          const pig = getPigment(tile.value);
          const soloGroup = document.createElementNS(svgNS, 'g');
          soloGroup.setAttribute('filter', 'url(#dew-lava-filter)');
          soloGroup.setAttribute('opacity', alpha.toFixed(2));

          // Rare high-tier luminous aura (256+)
          if (pig.glow) {
            const halo = document.createElementNS(svgNS, 'circle');
            halo.setAttribute('cx', x.toFixed(2));
            halo.setAttribute('cy', y.toFixed(2));
            halo.setAttribute('r', (44 * Math.max(sx, sy)).toFixed(2));
            halo.setAttribute('fill', pig.glow);
            halo.setAttribute('opacity', (alpha * 0.52).toFixed(2));
            gooRoot.appendChild(halo);
          }

          appendOrganicDropletBody(soloGroup, svgNS, x, y, sx, sy, tile.id, now, pig.base, 1.0);
          gooRoot.appendChild(soloGroup);

          appendCrispNumeral(overlayRoot, svgNS, x, y, tile.value, alpha, Math.min(sx, sy));
        }

        lastRenderedPosRef.current = nextRenderedPos;

        // Floating "+score" ink callouts
        for (const pop of popsRef.current) {
          if (now < pop.startTime) continue;
          const p = clamp01((now - pop.startTime) / pop.duration);
          const yOff = -24 * easeOutCubic(p);
          const op = p < 0.2 ? p / 0.2 : 1 - (p - 0.2) / 0.8;
          const txt = document.createElementNS(svgNS, 'text');
          txt.setAttribute('x', pop.x.toFixed(1));
          txt.setAttribute('y', (pop.y + yOff).toFixed(1));
          txt.setAttribute('text-anchor', 'middle');
          txt.setAttribute('fill', pop.color);
          txt.setAttribute('opacity', clamp01(op).toFixed(2));
          txt.setAttribute('class', 'dew-score-pop');
          txt.textContent = `+${pop.value}`;
          overlayRoot.appendChild(txt);
        }
      }

      rafId = requestAnimationFrame(renderFrame);
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(rafId);
  }, []);

  // Unified Pointer Drag Handlers (Mouse + Touch)
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDraggingUI(true);

    dragRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startTime: performance.now(),
      direction: null,
      progress: 0,
      predicted: null,
      releasing: false,
      releaseStartTime: 0,
      releaseFromProgress: 0,
      releaseDuration: 230,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;

    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    const primaryDist = Math.max(absX, absY);

    if (primaryDist < DRAG_DEADZONE_PX) {
      drag.progress = 0;
      drag.direction = null;
      drag.predicted = null;
      return;
    }

    const nextDir: Direction =
      absX >= absY ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';

    if (nextDir !== drag.direction || !drag.predicted) {
      drag.direction = nextDir;
      const sim = applyMove(tilesRef.current, nextDir, 900000);
      drag.predicted = {
        changed: sim.changed,
        movements: sim.movements as TileMovementData[],
        merges: sim.merges as TileMergeData[],
      };
    }

    const rawP = (primaryDist - DRAG_DEADZONE_PX) / DRAG_COMMIT_PX;
    drag.progress = rawP <= 1 ? rawP : 1 + Math.min(0.18, (rawP - 1) * 0.25);
  };

  const finishPointerDrag = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const drag = dragRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;
    setIsDraggingUI(false);

    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    const dist = Math.max(Math.abs(dx), Math.abs(dy));
    const dt = Math.max(16, performance.now() - drag.startTime);
    const velocity = dist / dt;

    const dir = drag.direction;
    const predicted = drag.predicted;
    const progress = drag.progress;

    drag.active = false;
    drag.pointerId = null;

    // Commit if dragged into Stage 2 hourglass (>= 64%) OR quick intentional flick
    const shouldCommit =
      !cancelled &&
      dir !== null &&
      (progress >= 0.64 || (velocity >= 0.42 && dist >= 22));

    if (shouldCommit && dir) {
      if (predicted && predicted.changed) {
        pendingDragStartPositionsRef.current = new Map(lastRenderedPosRef.current);
      }
      drag.releasing = false;
      drag.direction = null;
      drag.predicted = null;
      drag.progress = 0;
      onSwipe(dir);
    } else if (dir && predicted && progress > 0.03) {
      drag.releasing = true;
      drag.releaseStartTime = performance.now();
      drag.releaseFromProgress = progress;
      drag.releaseDuration = 230;
    } else {
      drag.releasing = false;
      drag.direction = null;
      drag.predicted = null;
      drag.progress = 0;
    }
  };

  const nudgeClass = nudgeDirection ? `nudge-${nudgeDirection}` : '';

  return (
    <div
      ref={frameRef}
      className={`dew-board-frame ${nudgeClass} ${isDraggingUI ? 'is-dragging' : ''}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => finishPointerDrag(e, false)}
      onPointerCancel={(e) => finishPointerDrag(e, true)}
      role="application"
      aria-label="Dew 2048 game board — drag or swipe to pull and fuse pigments"
    >
      {/* Recessed ceramic watercolor palette dimples */}
      <div className="dew-wells-grid" aria-hidden="true">
        {Array.from({ length: 16 }).map((_, idx) => (
          <div key={idx} className="dew-well" />
        ))}
      </div>

      {/* Layer 0: Watercolor paper bleed & dew ripple canvas */}
      <canvas
        ref={canvasRef}
        className="dew-bleed-canvas"
        width={BOARD_PX}
        height={BOARD_PX}
        aria-hidden="true"
      />

      {/* Layer 1 & Layer 2: Unified organic lava-lamp/watercolor blobs + crisp serif numerals */}
      <svg
        className="dew-svg-stage"
        viewBox={`0 0 ${BOARD_PX} ${BOARD_PX}`}
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          {/*
            Unified Organic Watercolor Dew Filter:
            1. Gaussian blur + alpha threshold melts multi-lobe drops & reaching pseudopods
               into ONE continuous organic silhouette (single blob, pear-reaching pair, or cinched hourglass).
            2. Erode creates an unbroken darker watercolor backrun rim around the ENTIRE fused contour (zero seam!).
            3. Shifted inner mask creates a soft top-left sunlit dew crescent across the fused shape.
            4. Soft drop shadow grounds the living liquid droplet on the cotton-rag paper tray.
          */}
          <filter
            id="dew-lava-filter"
            x="-40%"
            y="-40%"
            width="180%"
            height="180%"
            colorInterpolationFilters="sRGB"
          >
            {/* 1. Metaball threshold */}
            <feGaussianBlur in="SourceGraphic" stdDeviation="8.5" result="blur" />
            <feColorMatrix
              in="blur"
              mode="matrix"
              values="
                1 0 0 0 0
                0 1 0 0 0
                0 0 1 0 0
                0 0 0 26 -11.5"
              result="goo"
            />

            {/* 2. Soft grounded shadow on watercolor paper */}
            <feOffset in="goo" dx="0" dy="3.2" result="shadowOff" />
            <feGaussianBlur in="shadowOff" stdDeviation="3.2" result="shadowBlur" />
            <feColorMatrix
              in="shadowBlur"
              type="matrix"
              values="
                0.22 0 0 0 0
                0 0.18 0 0 0
                0 0 0.13 0 0
                0 0 0 0.22 0"
              result="softShadow"
            />

            {/* 3. Continuous watercolor backrun edge rim around unified silhouette */}
            <feMorphology in="goo" operator="erode" radius="3.0" result="eroded" />
            <feGaussianBlur in="eroded" stdDeviation="2.0" result="softEroded" />
            <feComposite in="goo" in2="softEroded" operator="out" result="rimBand" />
            <feColorMatrix
              in="rimBand"
              type="matrix"
              values="
                0.62 0 0 0 0
                0 0.62 0 0 0
                0 0 0.62 0 0
                0 0 0 0.68 0"
              result="darkRim"
            />

            {/* 4. Continuous top-left dewdrop specular sheen */}
            <feOffset in="eroded" dx="3.2" dy="4.2" result="shiftedEroded" />
            <feComposite in="eroded" in2="shiftedEroded" operator="out" result="crescentRaw" />
            <feGaussianBlur in="crescentRaw" stdDeviation="1.9" result="crescentBlur" />
            <feColorMatrix
              in="crescentBlur"
              type="matrix"
              values="
                0 0 0 0 1
                0 0 0 0 0.99
                0 0 0 0 0.96
                0 0 0 0.44 0"
              result="glossSheen"
            />

            <feMerge>
              <feMergeNode in="softShadow" />
              <feMergeNode in="goo" />
              <feMergeNode in="darkRim" />
              <feMergeNode in="glossSheen" />
            </feMerge>
          </filter>
        </defs>

        <g ref={svgGooRootRef} />
        <g ref={svgOverlayRootRef} />
      </svg>
    </div>
  );
};
