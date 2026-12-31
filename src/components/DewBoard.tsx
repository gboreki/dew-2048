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
const DROP_R = 39.5;
const DRAG_DEADZONE_PX = 6;
const DRAG_COMMIT_PX = 54;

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
  /** Cached deterministic move prediction for current direction */
  predicted: {
    changed: boolean;
    movements: TileMovementData[];
    merges: TileMergeData[];
  } | null;
  /** Smooth spring snap-back when user releases before commit threshold */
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

function easeInOutQuart(t: number) {
  return t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2;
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
 * Render an organic rounded-droplet superellipse path with optional ferromagnetic
 * directional pull (creating a magnetic protruding tip pointing toward a merge partner).
 */
function buildOrganicBlobPath(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  phase: number,
  organicAmp: number,
  pullAngle?: number,
  pullStrength = 0
): string {
  const pts = 20;
  const coords: { x: number; y: number }[] = [];
  for (let i = 0; i < pts; i++) {
    const theta = (i / pts) * Math.PI * 2;
    const harmonic =
      1 +
      organicAmp * 0.56 * Math.sin(theta * 3 + phase) +
      organicAmp * 0.44 * Math.cos(theta * 2 - phase * 1.3);

    // Ferromagnetic lobe protrusion facing the merge twin!
    let magneticBoost = 1;
    if (pullAngle !== undefined && pullStrength > 0.01) {
      const cosDelta = Math.cos(theta - pullAngle);
      if (cosDelta > 0) {
        // Sharp cosine^4 spike/nose reaching toward the partner droplet
        magneticBoost += pullStrength * Math.pow(cosDelta, 3.6);
      } else {
        // Subtle volume conservation pinch on the far side
        magneticBoost -= pullStrength * 0.14 * Math.pow(-cosDelta, 2);
      }
    }

    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const signX = cosT < 0 ? -1 : 1;
    const signY = sinT < 0 ? -1 : 1;
    const px = cx + signX * Math.pow(Math.abs(cosT), 0.85) * rx * harmonic * magneticBoost;
    const py = cy + signY * Math.pow(Math.abs(sinT), 0.85) * ry * harmonic * magneticBoost;
    coords.push({ x: px, y: py });
  }

  let d = '';
  for (let i = 0; i < pts; i++) {
    const p0 = coords[(i - 1 + pts) % pts];
    const p1 = coords[i];
    const p2 = coords[(i + 1) % pts];
    const mx1 = (p0.x + p1.x) / 2;
    const my1 = (p0.y + p1.y) / 2;
    const mx2 = (p1.x + p2.x) / 2;
    const my2 = (p1.y + p2.y) / 2;
    if (i === 0) {
      d += `M ${mx1.toFixed(2)} ${my1.toFixed(2)} `;
    }
    d += `Q ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} ${mx2.toFixed(2)} ${my2.toFixed(2)} `;
  }
  return d + 'Z';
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

  // Live rendered positions of every tile ID, used so committed drags continue
  // seamlessly from their pulled/reaching positions with zero jump-back!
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
    releaseDuration: 210,
  });

  const lastMoveSeqRef = useRef(0);
  const lastSpawnSeqRef = useRef(0);

  // Ingest committed move packet into spring/metaball physics queues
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

    // Track non-merged slides (continuing from dragged position if committed via drag!)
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
          duration: dragStarts ? Math.max(115, 130 + pixelDist * 0.22) : 155 + dist * 20,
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
          duration: 280,
        });
      }
    }

    // Track organic liquid merges (continuing seamlessly from stretched ferromagnetic positions!)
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
      const slideDuration = dragStarts
        ? clamp(105 + maxPx * 0.38, 110, 195)
        : 165 + Math.round(maxPx / 104) * 18;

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
        wobbleDuration: 420,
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
        maxRadius: merge.toValue >= 128 ? 72 : 58,
        startTime: now + slideDuration * 0.52,
        duration: 920,
        seed: merge.id * 13.7,
        flecks,
      });

      if (merge.toValue >= 8) {
        popsRef.current.push({
          id: popIdRef.current++,
          x: dest.x,
          y: dest.y - 16,
          value: merge.toValue,
          color: targetPig.edge,
          startTime: now + slideDuration * 0.6,
          duration: 680,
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
      duration: 280,
    });

    const pig = getPigment(tile.value);
    bloomsRef.current.push({
      x: pos.x,
      y: pos.y,
      color: pig.bleed,
      edgeColor: pig.edge,
      maxRadius: 46,
      startTime: now,
      duration: 520,
      seed: tile.id * 7.1,
      isSpawnRipple: true,
      flecks: [],
    });
  }, [spawnPacket]);

  // 60fps Hybrid Render Loop (Watercolor Bleed Canvas + Ferromagnetic Drag Preview + SVG Metaballs)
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

      // Compute active or elastic-recoil drag progress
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
          // Elastic spring snap-back recoil
          const decay = Math.exp(-5.2 * rp);
          const bounce = Math.cos(rp * Math.PI * 2.2);
          effectiveDragP = Math.max(0, drag.releaseFromProgress * decay * (0.65 + 0.35 * bounce));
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

          // Damp slide brush trails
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

          // Subtle magnetic paper aura under impending merges during drag
          if (effectiveDragP > 0.18 && drag.predicted && drag.predicted.merges.length > 0) {
            const auraP = clamp01((effectiveDragP - 0.18) / 0.82);
            const tileMap = new Map(tilesRef.current.map((t) => [t.id, t]));
            for (const merge of drag.predicted.merges) {
              const tA = tileMap.get(merge.sourceIds[0]);
              const tB = tileMap.get(merge.sourceIds[1]);
              if (!tA || !tB) continue;
              const pA = cellCenter(tA.row, tA.col);
              const pB = cellCenter(tB.row, tB.col);
              const mx = (pA.x + pB.x) / 2;
              const my = (pA.y + pB.y) / 2;
              const nextPig = getPigment(merge.toValue);
              const r = 24 + 34 * easeOutQuad(auraP);
              const grad = ctx.createRadialGradient(mx, my, 4, mx, my, r);
              grad.addColorStop(0, nextPig.bleed);
              grad.addColorStop(1, 'rgba(255,255,255,0)');
              ctx.save();
              ctx.globalAlpha = 0.52 * auraP;
              ctx.fillStyle = grad;
              ctx.beginPath();
              ctx.arc(mx, my, r, 0, Math.PI * 2);
              ctx.fill();
              ctx.restore();
            }
          }

          // Watercolor capillary blooms & spawn dew ripples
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

              ctx.globalAlpha = fade * 0.78;
              ctx.fillStyle = grad;
              ctx.beginPath();
              const lobes = 24;
              for (let i = 0; i <= lobes; i++) {
                const ang = (i / lobes) * Math.PI * 2;
                const wobble =
                  1 +
                  0.09 * Math.sin(ang * 5 + b.seed) +
                  0.06 * Math.cos(ang * 3 - b.seed * 0.7);
                const px = b.x + Math.cos(ang) * r * wobble;
                const py = b.y + Math.sin(ang) * r * wobble;
                if (i === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
              }
              ctx.closePath();
              ctx.fill();

              ctx.globalAlpha = fade * 0.34;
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

      // 3. Render Layer 1 (SVG Gooey Metaballs) & Layer 2 (Crisp Rim, Specular, Numerals)
      const gooRoot = svgGooRootRef.current;
      const overlayRoot = svgOverlayRootRef.current;
      if (gooRoot && overlayRoot) {
        while (gooRoot.firstChild) gooRoot.removeChild(gooRoot.firstChild);
        while (overlayRoot.firstChild) overlayRoot.removeChild(overlayRoot.firstChild);

        const currentTiles = tilesRef.current;
        const nextRenderedPos = new Map<number, { x: number; y: number }>();

        // Check if we're currently in live interactive ferromagnetic drag-preview mode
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
          const pullEase = easeOutQuad(pNorm);
          const overPull = Math.max(0, effectiveDragP - 1);

          const tileById = new Map(currentTiles.map((t) => [t.id, t]));
          const moveById = new Map(drag.predicted.movements.map((m) => [m.id, m]));
          const mergeHandledIds = new Set<number>();

          // 3A. Render every predicted MERGING PAIR inside its own isolated gooey metaball group
          //     so they reach toward each other like ferrofluid and bridge across the gap!
          for (const merge of drag.predicted.merges) {
            const idA = merge.sourceIds[0];
            const idB = merge.sourceIds[1];
            const tA = tileById.get(idA);
            const tB = tileById.get(idB);
            if (!tA || !tB) continue;
            mergeHandledIds.add(idA);
            mergeHandledIds.add(idB);

            const mA = moveById.get(idA);
            const mB = moveById.get(idB);
            const startA = cellCenter(tA.row, tA.col);
            const startB = cellCenter(tB.row, tB.col);
            const dest = cellCenter(merge.row, merge.col);

            // Both droplets travel partway toward their merge destination AND lean slightly toward each other
            const travelFraction = 0.44 * pullEase + 0.1 * overPull;
            let ax = startA.x + (dest.x - startA.x) * travelFraction;
            let ay = startA.y + (dest.y - startA.y) * travelFraction;
            let bx = startB.x + (dest.x - startB.x) * travelFraction;
            let by = startB.y + (dest.y - startB.y) * travelFraction;

            // Even if leading droplet A is already at the wall (`dest`), give it a subtle magnetic pull BACK toward B!
            const aAtDest = Math.hypot(dest.x - startA.x, dest.y - startA.y) < 1;
            const bAtDest = Math.hypot(dest.x - startB.x, dest.y - startB.y) < 1;
            const dxAB = bx - ax;
            const dyAB = by - ay;
            const distAB = Math.hypot(dxAB, dyAB) || 1;
            const ux = dxAB / distAB;
            const uy = dyAB / distAB;

            if (aAtDest) {
              const magPull = 7.5 * pullEase;
              ax += ux * magPull;
              ay += uy * magPull;
            }
            if (bAtDest) {
              const magPull = 7.5 * pullEase;
              bx -= ux * magPull;
              by -= uy * magPull;
            }

            // Extra mutual attraction as drag nears commit threshold
            const attract = 11 * Math.pow(pNorm, 1.35);
            ax += ux * attract;
            ay += uy * attract;
            bx -= ux * attract;
            by -= uy * attract;

            nextRenderedPos.set(idA, { x: ax, y: ay });
            nextRenderedPos.set(idB, { x: bx, y: by });

            const angleAtoB = Math.atan2(by - ay, bx - ax);
            const angleBtoA = angleAtoB + Math.PI;
            const curDist = Math.hypot(bx - ax, by - ay);

            const fromPig = getPigment(merge.fromValue);
            const toPig = getPigment(merge.toValue);
            const phaseA = now * 0.0028 + idA * 1.9;
            const phaseB = now * 0.0028 + idB * 1.9;

            // Ferromagnetic nose protrusion strength scales aggressively with drag progress
            const reachStrength = 0.42 * pullEase + 0.12 * overPull;
            const axisStretch = 1 + 0.14 * pullEase;
            const axisSquish = 1 - 0.07 * pullEase;
            const rx = DROP_R * (merge.axis === 'horizontal' ? axisStretch : axisSquish);
            const ry = DROP_R * (merge.axis === 'vertical' ? axisStretch : axisSquish);

            const pairGroup = document.createElementNS(svgNS, 'g');
            pairGroup.setAttribute('filter', 'url(#dew-metaball)');

            const pathA = document.createElementNS(svgNS, 'path');
            pathA.setAttribute(
              'd',
              buildOrganicBlobPath(ax, ay, rx, ry, phaseA, 0.024, angleAtoB, reachStrength)
            );
            pathA.setAttribute('fill', fromPig.base);
            pairGroup.appendChild(pathA);

            const pathB = document.createElementNS(svgNS, 'path');
            pathB.setAttribute(
              'd',
              buildOrganicBlobPath(bx, by, rx, ry, phaseB, 0.024, angleBtoA, reachStrength)
            );
            pathB.setAttribute('fill', fromPig.base);
            pairGroup.appendChild(pathB);

            // Reaching ferromagnetic liquid tendril / meniscus filament bridging the two droplets!
            if (pNorm > 0.14 && curDist > 10) {
              const bridgeP = clamp01((pNorm - 0.14) / 0.86);
              const mx = (ax + bx) / 2;
              const my = (ay + by) / 2;

              // Two reaching droplets traveling out from A and B toward the midpoint to kiss & connect
              const reachFrac = 0.22 + 0.28 * easeOutQuad(bridgeP);
              const tipR = 13 + 12 * bridgeP;

              for (const tip of [
                {
                  x: ax + (bx - ax) * reachFrac,
                  y: ay + (by - ay) * reachFrac,
                },
                {
                  x: bx + (ax - bx) * reachFrac,
                  y: by + (ay - by) * reachFrac,
                },
              ]) {
                const tendril = document.createElementNS(svgNS, 'circle');
                tendril.setAttribute('cx', tip.x.toFixed(2));
                tendril.setAttribute('cy', tip.y.toFixed(2));
                tendril.setAttribute('r', tipR.toFixed(2));
                tendril.setAttribute('fill', fromPig.base);
                pairGroup.appendChild(tendril);
              }

              // Once past 38% drag, snap a continuous liquid meniscus bridge across the midpoint
              if (bridgeP > 0.26) {
                const neckP = clamp01((bridgeP - 0.26) / 0.74);
                const neckLen = curDist * 0.42;
                const neckThick = 9 + 16 * easeOutQuad(neckP);
                const neck = document.createElementNS(svgNS, 'ellipse');
                neck.setAttribute('cx', mx.toFixed(2));
                neck.setAttribute('cy', my.toFixed(2));
                neck.setAttribute(
                  'rx',
                  (merge.axis === 'horizontal' ? neckLen : neckThick).toFixed(2)
                );
                neck.setAttribute(
                  'ry',
                  (merge.axis === 'vertical' ? neckLen : neckThick).toFixed(2)
                );
                neck.setAttribute('fill', fromPig.base);
                pairGroup.appendChild(neck);

                // Hint of the next higher-tier pigment blooming softly right in the heart of the bridge!
                if (neckP > 0.35) {
                  const heartP = clamp01((neckP - 0.35) / 0.65);
                  const heart = document.createElementNS(svgNS, 'ellipse');
                  heart.setAttribute('cx', mx.toFixed(2));
                  heart.setAttribute('cy', my.toFixed(2));
                  heart.setAttribute(
                    'rx',
                    ((merge.axis === 'horizontal' ? 16 : 11) * heartP).toFixed(2)
                  );
                  heart.setAttribute(
                    'ry',
                    ((merge.axis === 'vertical' ? 16 : 11) * heartP).toFixed(2)
                  );
                  heart.setAttribute('fill', toPig.base);
                  heart.setAttribute('opacity', (0.72 * heartP).toFixed(2));
                  pairGroup.appendChild(heart);
                }
              }
            }

            gooRoot.appendChild(pairGroup);

            // Crisp unfiltered details & numerals for both reaching droplets
            const detailScale = 1 - 0.04 * pullEase;
            renderDropletDetails(
              overlayRoot,
              svgNS,
              ax,
              ay,
              rx,
              ry,
              phaseA,
              0.024,
              tA.value,
              1,
              detailScale,
              angleAtoB,
              reachStrength * 0.72
            );
            renderDropletDetails(
              overlayRoot,
              svgNS,
              bx,
              by,
              rx,
              ry,
              phaseB,
              0.024,
              tB.value,
              1,
              detailScale,
              angleBtoA,
              reachStrength * 0.72
            );

            // Unused-var guard for mA/mB
            void mA;
            void mB;
          }

          // 3B. Render non-merging tiles with anticipatory slide lean (or subtle blocked tension)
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
            let scaleX = 1;
            let scaleY = 1;

            if (canSlide) {
              const frac = 0.34 * pullEase + 0.06 * overPull;
              x = rest.x + travelX * frac;
              y = rest.y + travelY * frac;
              const isHoriz = Math.abs(travelX) > Math.abs(travelY);
              const stretch = 0.09 * pullEase;
              scaleX = isHoriz ? 1 + stretch : 1 - stretch * 0.45;
              scaleY = isHoriz ? 1 - stretch * 0.45 : 1 + stretch;
            } else {
              // Subtle tactile resistance lean for blocked tiles
              const resist = 3.2 * pullEase;
              x = rest.x + vec.dx * resist;
              y = rest.y + vec.dy * resist;
            }

            nextRenderedPos.set(tile.id, { x, y });

            const pig = getPigment(tile.value);
            const rx = DROP_R * scaleX;
            const ry = DROP_R * scaleY;
            const breathPhase = now * 0.0017 + tile.id * 1.9;

            const dropPath = document.createElementNS(svgNS, 'path');
            dropPath.setAttribute('d', buildOrganicBlobPath(x, y, rx, ry, breathPhase, 0.018));
            dropPath.setAttribute('fill', pig.base);
            gooRoot.appendChild(dropPath);

            renderDropletDetails(overlayRoot, svgNS, x, y, rx, ry, breathPhase, 0.018, tile.value, 1, 1);
          }

          lastRenderedPosRef.current = nextRenderedPos;
          rafId = requestAnimationFrame(renderFrame);
          return;
        }

        // 3C. Standard resting / committed slide / organic merge coalescence rendering
        for (const tile of currentTiles) {
          const merge = mergesRef.current.get(tile.id);
          const slide = slidesRef.current.get(tile.id);
          const spawn = spawnsRef.current.get(tile.id);
          const restPos = cellCenter(tile.row, tile.col);
          const breathPhase = now * 0.0017 + tile.id * 1.9;

          if (merge) {
            nextRenderedPos.set(tile.id, { x: merge.x, y: merge.y });
            const elapsed = now - merge.startTime;
            const slideP = clamp01(elapsed / merge.slideDuration);
            const wobbleP = clamp01((elapsed - merge.slideDuration * 0.58) / merge.wobbleDuration);

            const fromPig = getPigment(merge.fromValue);
            const toPig = getPigment(merge.toValue);

            const pairGroup = document.createElementNS(svgNS, 'g');
            pairGroup.setAttribute('filter', 'url(#dew-metaball)');

            if (slideP < 0.92) {
              const moveT = easeInOutQuart(clamp01(slideP / 0.84));
              const ax = merge.sourceA.fromX + (merge.x - merge.sourceA.fromX) * moveT;
              const ay = merge.sourceA.fromY + (merge.y - merge.sourceA.fromY) * moveT;
              const bx = merge.sourceB.fromX + (merge.x - merge.sourceB.fromX) * moveT;
              const by = merge.sourceB.fromY + (merge.y - merge.sourceB.fromY) * moveT;

              const dist = Math.hypot(bx - ax, by - ay);
              const stretchAmt = Math.sin(moveT * Math.PI) * 0.24;
              const rx = DROP_R * (merge.axis === 'horizontal' ? 1 + stretchAmt : 1 - stretchAmt * 0.45);
              const ry = DROP_R * (merge.axis === 'vertical' ? 1 + stretchAmt : 1 - stretchAmt * 0.45);

              const blobA = document.createElementNS(svgNS, 'ellipse');
              blobA.setAttribute('cx', ax.toFixed(2));
              blobA.setAttribute('cy', ay.toFixed(2));
              blobA.setAttribute('rx', rx.toFixed(2));
              blobA.setAttribute('ry', ry.toFixed(2));
              blobA.setAttribute('fill', fromPig.base);
              pairGroup.appendChild(blobA);

              const blobB = document.createElementNS(svgNS, 'ellipse');
              blobB.setAttribute('cx', bx.toFixed(2));
              blobB.setAttribute('cy', by.toFixed(2));
              blobB.setAttribute('rx', rx.toFixed(2));
              blobB.setAttribute('ry', ry.toFixed(2));
              blobB.setAttribute('fill', fromPig.base);
              pairGroup.appendChild(blobB);

              if (dist < 130 && dist > 6) {
                const bridgeStrength = clamp01(1 - dist / 130);
                const mx = (ax + bx) / 2;
                const my = (ay + by) / 2;
                const neck = document.createElementNS(svgNS, 'ellipse');
                const neckMajor = dist * 0.44 + 12;
                const neckMinor = 14 + 22 * bridgeStrength;
                neck.setAttribute('cx', mx.toFixed(2));
                neck.setAttribute('cy', my.toFixed(2));
                neck.setAttribute(
                  'rx',
                  (merge.axis === 'horizontal' ? neckMajor : neckMinor).toFixed(2)
                );
                neck.setAttribute(
                  'ry',
                  (merge.axis === 'vertical' ? neckMajor : neckMinor).toFixed(2)
                );
                neck.setAttribute('fill', fromPig.base);
                pairGroup.appendChild(neck);
              }

              const srcAlpha = clamp01(1 - moveT * 1.45);
              if (srcAlpha > 0.02) {
                for (const pt of [
                  { x: ax, y: ay },
                  { x: bx, y: by },
                ]) {
                  const txt = document.createElementNS(svgNS, 'text');
                  txt.setAttribute('x', pt.x.toFixed(2));
                  txt.setAttribute('y', pt.y.toFixed(2));
                  txt.setAttribute('text-anchor', 'middle');
                  txt.setAttribute('dominant-baseline', 'central');
                  txt.setAttribute('fill', fromPig.ink);
                  txt.setAttribute('opacity', srcAlpha.toFixed(2));
                  txt.setAttribute('class', 'dew-numeral');
                  txt.setAttribute('font-size', String(getNumeralFontSize(merge.fromValue)));
                  txt.textContent = String(merge.fromValue);
                  overlayRoot.appendChild(txt);
                }
              }
            }

            if (wobbleP > 0) {
              const decay = Math.exp(-5.4 * wobbleP);
              const osc = Math.cos(wobbleP * Math.PI * 3.4);
              const impactSquash = -0.24 * decay * osc;
              const volumePop = 1 + 0.14 * Math.sin(clamp01(wobbleP * 2.2) * Math.PI) * decay;

              const scaleX =
                volumePop * (merge.axis === 'horizontal' ? 1 + impactSquash : 1 - impactSquash * 0.85);
              const scaleY =
                volumePop * (merge.axis === 'vertical' ? 1 + impactSquash : 1 - impactSquash * 0.85);

              const rx = DROP_R * scaleX;
              const ry = DROP_R * scaleY;
              const bloomFillP = easeOutCubic(clamp01(wobbleP / 0.42));
              const organicAmp = 0.025 + 0.045 * decay;

              if (bloomFillP < 0.98) {
                const outerPath = document.createElementNS(svgNS, 'path');
                outerPath.setAttribute(
                  'd',
                  buildOrganicBlobPath(merge.x, merge.y, rx, ry, breathPhase, organicAmp)
                );
                outerPath.setAttribute('fill', fromPig.base);
                pairGroup.appendChild(outerPath);
              }

              const newPigPath = document.createElementNS(svgNS, 'path');
              newPigPath.setAttribute(
                'd',
                buildOrganicBlobPath(
                  merge.x,
                  merge.y,
                  rx * (0.28 + 0.72 * bloomFillP),
                  ry * (0.28 + 0.72 * bloomFillP),
                  breathPhase + 0.8,
                  organicAmp
                )
              );
              newPigPath.setAttribute('fill', toPig.base);
              pairGroup.appendChild(newPigPath);

              const overlayAlpha = easeOutCubic(clamp01(wobbleP / 0.25));
              renderDropletDetails(
                overlayRoot,
                svgNS,
                merge.x,
                merge.y,
                rx,
                ry,
                breathPhase,
                organicAmp,
                tile.value,
                overlayAlpha,
                0.76 + 0.24 * easeOutCubic(clamp01(wobbleP / 0.35))
              );
            }

            gooRoot.appendChild(pairGroup);
            continue;
          }

          let x = restPos.x;
          let y = restPos.y;
          let scaleX = 1;
          let scaleY = 1;
          let alpha = 1;

          if (slide) {
            const p = clamp01((now - slide.startTime) / slide.duration);
            const t = easeOutCubic(p);
            x = slide.fromX + (slide.toX - slide.fromX) * t;
            y = slide.fromY + (slide.toY - slide.fromY) * t;

            const vel = Math.sin(p * Math.PI) * Math.min(0.16, 0.06 * slide.distanceCells);
            const horiz = Math.abs(slide.toX - slide.fromX) > Math.abs(slide.toY - slide.fromY);
            scaleX = horiz ? 1 + vel : 1 - vel * 0.4;
            scaleY = horiz ? 1 - vel * 0.4 : 1 + vel;
          } else if (spawn) {
            const p = clamp01((now - spawn.startTime) / spawn.duration);
            const bounce =
              p < 0.65
                ? easeOutCubic(p / 0.65) * 1.09
                : 1.09 - 0.09 * easeOutCubic((p - 0.65) / 0.35);
            scaleX = Math.max(0.08, bounce);
            scaleY = Math.max(0.08, bounce);
            alpha = clamp01(p * 2.2);
          }

          nextRenderedPos.set(tile.id, { x, y });

          const pig = getPigment(tile.value);
          const rx = DROP_R * scaleX;
          const ry = DROP_R * scaleY;
          const organicAmp = 0.018;

          const dropPath = document.createElementNS(svgNS, 'path');
          dropPath.setAttribute('d', buildOrganicBlobPath(x, y, rx, ry, breathPhase, organicAmp));
          dropPath.setAttribute('fill', pig.base);
          dropPath.setAttribute('opacity', alpha.toFixed(2));
          gooRoot.appendChild(dropPath);

          renderDropletDetails(
            overlayRoot,
            svgNS,
            x,
            y,
            rx,
            ry,
            breathPhase,
            organicAmp,
            tile.value,
            alpha,
            Math.min(scaleX, scaleY)
          );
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

  // Unified Pointer Drag Handlers (Mouse + Touch) for Live Ferromagnetic Reaching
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
      releaseDuration: 210,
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
    // Allow slight rubbery overpull past 1.0 (capped at 1.18)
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
    const velocity = dist / dt; // px per ms

    const dir = drag.direction;
    const predicted = drag.predicted;
    const progress = drag.progress;

    drag.active = false;
    drag.pointerId = null;

    // Commit if dragged past 68% threshold OR a crisp intentional flick (>0.42 px/ms & >=20px)
    const shouldCommit =
      !cancelled &&
      dir !== null &&
      (progress >= 0.68 || (velocity >= 0.42 && dist >= 20));

    if (shouldCommit && dir) {
      if (predicted && predicted.changed) {
        // Snapshot the current stretched ferromagnetic positions so the committed
        // merge animation continues seamlessly from right where the user pulled!
        pendingDragStartPositionsRef.current = new Map(lastRenderedPosRef.current);
      }
      drag.releasing = false;
      drag.direction = null;
      drag.predicted = null;
      drag.progress = 0;
      onSwipe(dir);
    } else if (dir && predicted && progress > 0.03) {
      // Elastic spring snap-back recoil if released early
      drag.releasing = true;
      drag.releaseStartTime = performance.now();
      drag.releaseFromProgress = progress;
      drag.releaseDuration = 220;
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
      {/* Recessed ceramic palette wells */}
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

      {/* Layer 1 & Layer 2: Organic metaball pigment droplets + crisp specular & serif numerals */}
      <svg
        className="dew-svg-stage"
        viewBox={`0 0 ${BOARD_PX} ${BOARD_PX}`}
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <filter
            id="dew-metaball"
            x="-26%"
            y="-26%"
            width="152%"
            height="152%"
            colorInterpolationFilters="sRGB"
          >
            <feGaussianBlur in="SourceGraphic" stdDeviation="9.5" result="blur" />
            <feColorMatrix
              in="blur"
              mode="matrix"
              values="
                1 0 0 0 0
                0 1 0 0 0
                0 0 1 0 0
                0 0 0 24 -10.5"
              result="goo"
            />
          </filter>

          <radialGradient id="dew-specular-grad" cx="35%" cy="28%" r="60%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.85" />
            <stop offset="55%" stopColor="#ffffff" stopOpacity="0.18" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
          </radialGradient>
        </defs>

        <g ref={svgGooRootRef} />
        <g ref={svgOverlayRootRef} />
      </svg>
    </div>
  );
};

function renderDropletDetails(
  overlayRoot: SVGGElement,
  svgNS: string,
  x: number,
  y: number,
  rx: number,
  ry: number,
  phase: number,
  organicAmp: number,
  value: number,
  alpha: number,
  textScale: number,
  pullAngle?: number,
  pullStrength = 0
) {
  const pig = getPigment(value);

  // Subtle luminous halo for 256+ rare pigments
  if (pig.glow) {
    const halo = document.createElementNS(svgNS, 'ellipse');
    halo.setAttribute('cx', x.toFixed(2));
    halo.setAttribute('cy', y.toFixed(2));
    halo.setAttribute('rx', (rx * 1.12).toFixed(2));
    halo.setAttribute('ry', (ry * 1.12).toFixed(2));
    halo.setAttribute('fill', pig.glow);
    halo.setAttribute('opacity', (alpha * 0.55).toFixed(2));
    overlayRoot.appendChild(halo);
  }

  // Soft watercolor core translucency
  const core = document.createElementNS(svgNS, 'ellipse');
  core.setAttribute('cx', (x - rx * 0.08).toFixed(2));
  core.setAttribute('cy', (y - ry * 0.08).toFixed(2));
  core.setAttribute('rx', (rx * 0.68).toFixed(2));
  core.setAttribute('ry', (ry * 0.65).toFixed(2));
  core.setAttribute('fill', pig.core);
  core.setAttribute('opacity', (alpha * 0.42).toFixed(2));
  overlayRoot.appendChild(core);

  // Watercolor backrun edge pooling rim (follows ferromagnetic nose when reaching!)
  const rim = document.createElementNS(svgNS, 'path');
  rim.setAttribute(
    'd',
    buildOrganicBlobPath(x, y, rx * 0.96, ry * 0.96, phase, organicAmp, pullAngle, pullStrength)
  );
  rim.setAttribute('fill', 'none');
  rim.setAttribute('stroke', pig.edge);
  rim.setAttribute('stroke-width', '2.1');
  rim.setAttribute('opacity', (alpha * 0.34).toFixed(2));
  overlayRoot.appendChild(rim);

  // Dewdrop sunlit specular crescent highlight
  const sheen = document.createElementNS(svgNS, 'ellipse');
  sheen.setAttribute('cx', (x - rx * 0.28).toFixed(2));
  sheen.setAttribute('cy', (y - ry * 0.3).toFixed(2));
  sheen.setAttribute('rx', (rx * 0.26).toFixed(2));
  sheen.setAttribute('ry', (ry * 0.14).toFixed(2));
  sheen.setAttribute(
    'transform',
    `rotate(-28 ${(x - rx * 0.28).toFixed(1)} ${(y - ry * 0.3).toFixed(1)})`
  );
  sheen.setAttribute('fill', 'url(#dew-specular-grad)');
  sheen.setAttribute('opacity', (alpha * pig.highlightOpacity).toFixed(2));
  overlayRoot.appendChild(sheen);

  // Crisp editorial serif numeral
  const txt = document.createElementNS(svgNS, 'text');
  txt.setAttribute('x', x.toFixed(2));
  txt.setAttribute('y', (y + 1).toFixed(2));
  txt.setAttribute('text-anchor', 'middle');
  txt.setAttribute('dominant-baseline', 'central');
  txt.setAttribute('fill', pig.ink);
  txt.setAttribute('opacity', alpha.toFixed(2));
  txt.setAttribute('class', 'dew-numeral');
  txt.setAttribute('font-size', (getNumeralFontSize(value) * textScale).toFixed(1));
  txt.textContent = String(value);
  overlayRoot.appendChild(txt);
}
