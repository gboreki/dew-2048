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
// Compact high-speed scalar metaball grid (240x240) upscaled smoothly with GPU bilinear filtering;
// crisp Retina numerals render on the full-DPR display canvas above it!
const FIELD_SIZE = 240;
const FIELD_SCALE = FIELD_SIZE / BOARD_PX;
const PADDING = 17;
const CELL = 94;
const GAP = 10;
const DRAG_DEADZONE_PX = 5;
const DRAG_COMMIT_PX = 74;

// Wyvill t^3 metaball iso-threshold (t^3 = 0.36 -> visual radius = 0.538 * influenceR)
const ISO_THRESHOLD = 0.36;
const ISO_AA_LOW = 0.31;
const ISO_AA_SPAN = 0.085;

function cellCenter(row: number, col: number) {
  return {
    x: PADDING + col * (CELL + GAP) + CELL / 2,
    y: PADDING + row * (CELL + GAP) + CELL / 2,
  };
}

interface RGB {
  r: number;
  g: number;
  b: number;
}

const hexCache = new Map<string, RGB>();
function parseHex(hex: string): RGB {
  const cached = hexCache.get(hex);
  if (cached) return cached;
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  const rgb = { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  hexCache.set(hex, rgb);
  return rgb;
}

interface MetaSphere {
  x: number; // in FIELD_SIZE space
  y: number; // in FIELD_SIZE space
  R: number; // influence radius in FIELD_SIZE space
  invR2: number;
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

interface NumeralDraw {
  x: number;
  y: number;
  value: number;
  alpha: number;
  scale: number;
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

function pushSphere(list: MetaSphere[], boardX: number, boardY: number, visualRadiusBoard: number) {
  if (visualRadiusBoard <= 1.5) return;
  // Wyvill t^3 = 0.36 => visual radius ≈ 0.538 * R  => R ≈ visualRadius / 0.538
  const R = (visualRadiusBoard * FIELD_SCALE) / 0.538;
  list.push({
    x: boardX * FIELD_SCALE,
    y: boardY * FIELD_SCALE,
    R,
    invR2: 1 / (R * R),
  });
}

/**
 * Push a multi-lobe organic watercolor droplet (core + 3 gently orbiting lobes)
 * into a metaball sphere list. Because Wyvill t^3 sums smoothly across all spheres in a group,
 * the droplet breathes and flows organically without ever looking like a rigid circle.
 */
function pushOrganicDroplet(
  list: MetaSphere[],
  cx: number,
  cy: number,
  scaleX: number,
  scaleY: number,
  seed: number,
  now: number,
  wobbleBoost = 1
) {
  const avgScale = (scaleX + scaleY) * 0.5;
  pushSphere(list, cx, cy, 31.5 * avgScale);

  // Add subtle directional elongation spheres when squashing/stretching
  const stretchDelta = scaleX - scaleY;
  if (Math.abs(stretchDelta) > 0.03) {
    const off = Math.min(14, Math.abs(stretchDelta) * 42);
    const r = 24 * avgScale;
    if (stretchDelta > 0) {
      pushSphere(list, cx - off, cy, r);
      pushSphere(list, cx + off, cy, r);
    } else {
      pushSphere(list, cx, cy - off, r);
      pushSphere(list, cx, cy + off, r);
    }
  }

  // 3 gently drifting asymmetrical organic lobes
  const t = now * 0.0011;
  for (let i = 0; i < 3; i++) {
    const baseAng = seed * 2.13 + (i * Math.PI * 2) / 3;
    const ang = baseAng + Math.sin(t * (0.82 + i * 0.27) + seed + i * 1.7) * 0.44;
    const dist =
      (12.8 + 3.4 * Math.sin(t * (1.05 + i * 0.22) + seed * 1.9 + i * 2.4)) * wobbleBoost;
    const lobeR = (17.5 + 2.4 * Math.cos(t * 0.9 + seed + i * 1.3)) * avgScale;

    pushSphere(list, cx + Math.cos(ang) * dist * scaleX, cy + Math.sin(ang) * dist * scaleY, lobeR);
  }
}

/**
 * Push a chunky rounded pseudopod / ferrofluid tongue reaching from (cx, cy) along (ux, uy).
 */
function pushPseudopod(
  list: MetaSphere[],
  cx: number,
  cy: number,
  ux: number,
  uy: number,
  reachDist: number,
  tipRadius: number,
  stemRadius: number
) {
  if (reachDist <= 2 || tipRadius <= 2) return;
  pushSphere(list, cx + ux * reachDist * 0.56, cy + uy * reachDist * 0.56, stemRadius);
  pushSphere(list, cx + ux * reachDist, cy + uy * reachDist, tipRadius);
}

/**
 * Ultra-fast tight-bbox Wyvill t^3 metaball rasterizer with analytical 3D normal shading:
 *  - Continuous darker watercolor backrun edge rim around the ENTIRE fused silhouette (zero seam!)
 *  - Soft luminous watercolor core tint
 *  - Real 3D top-left sunlit dewdrop specular sheen hugging every lobe, pseudopod, and pinched waist
 *  - Warm soft contact shadow along bottom-right edge
 *  - Optional pigment-bloom tinting in the core or pinched hourglass waist!
 */
function rasterizeMetaballGroup(
  buf32: Uint32Array,
  spheres: MetaSphere[],
  baseRGB: RGB,
  coreRGB: RGB,
  edgeRGB: RGB,
  highlightOpacity: number,
  groupAlpha: number,
  heartBlend?: {
    x: number; // FIELD space
    y: number;
    radius: number;
    strength: number;
    rgb: RGB;
    edgeRgb: RGB;
  }
) {
  const count = spheres.length;
  if (count === 0 || groupAlpha <= 0.02) return;

  // Compute tight pixel bounding box across all spheres in this group
  let minX = FIELD_SIZE;
  let minY = FIELD_SIZE;
  let maxX = 0;
  let maxY = 0;
  for (let i = 0; i < count; i++) {
    const s = spheres[i];
    const r = s.R * 0.88; // beyond 0.88R, t^3 < 0.011 (visually zero)
    if (s.x - r < minX) minX = s.x - r;
    if (s.y - r < minY) minY = s.y - r;
    if (s.x + r > maxX) maxX = s.x + r;
    if (s.y + r > maxY) maxY = s.y + r;
  }

  const x0 = Math.max(0, Math.floor(minX));
  const y0 = Math.max(0, Math.floor(minY));
  const x1 = Math.min(FIELD_SIZE - 1, Math.ceil(maxX));
  const y1 = Math.min(FIELD_SIZE - 1, Math.ceil(maxY));

  const br = baseRGB.r;
  const bg = baseRGB.g;
  const bb = baseRGB.b;
  const cr = coreRGB.r;
  const cg = coreRGB.g;
  const cb = coreRGB.b;
  const er = edgeRGB.r;
  const eg = edgeRGB.g;
  const eb = edgeRGB.b;

  const hasHeart = Boolean(heartBlend && heartBlend.strength > 0.01);
  const hx = heartBlend ? heartBlend.x : 0;
  const hy = heartBlend ? heartBlend.y : 0;
  const hInvR2 = heartBlend && heartBlend.radius > 0 ? 1 / (heartBlend.radius * heartBlend.radius) : 0;
  const hStr = heartBlend ? heartBlend.strength : 0;
  const hr = heartBlend ? heartBlend.rgb.r : br;
  const hg = heartBlend ? heartBlend.rgb.g : bg;
  const hb = heartBlend ? heartBlend.rgb.b : bb;

  for (let py = y0; py <= y1; py++) {
    const rowOff = py * FIELD_SIZE;
    for (let px = x0; px <= x1; px++) {
      let f = 0;
      let gx = 0;
      let gy = 0;

      for (let i = 0; i < count; i++) {
        const s = spheres[i];
        const dx = px - s.x;
        const dy = py - s.y;
        const d2 = dx * dx + dy * dy;
        const u = 1 - d2 * s.invR2;
        if (u > 0) {
          const u2 = u * u;
          f += u2 * u;
          // Analytical inward gradient of Wyvill t^3 (pointing uphill toward droplet center)
          const k = 6 * u2 * s.invR2;
          gx -= k * dx;
          gy -= k * dy;
        }
      }

      if (f < 0.14) continue;

      let outR: number;
      let outG: number;
      let outB: number;
      let outA: number;

      if (f < ISO_AA_LOW) {
        // Soft warm contact shadow only on the bottom-right outer skirt (gy < 0 means below droplet)
        if (gy >= -0.002 && gx >= -0.002) continue;
        const shadowT = (f - 0.14) / (ISO_AA_LOW - 0.14);
        const dirFactor = clamp01((-gy * 18 - gx * 6) * 0.5);
        outA = shadowT * shadowT * 0.2 * dirFactor * groupAlpha;
        if (outA < 0.01) continue;
        outR = 68;
        outG = 54;
        outB = 36;
      } else {
        // Inside or on the anti-aliased boundary of the unified organic droplet!
        const edgeAA = f >= ISO_AA_LOW + ISO_AA_SPAN ? 1 : (f - ISO_AA_LOW) / ISO_AA_SPAN;
        outA = edgeAA * groupAlpha;

        // 1. Watercolor pigment gradient: darker backrun pooling at the outer rim, translucent core inside
        const rimT = f < 0.62 ? 1 - (f - ISO_AA_LOW) / (0.62 - ISO_AA_LOW) : 0;
        const coreT = f > 0.62 ? clamp01((f - 0.62) / 0.9) * 0.42 : 0;

        let r = br + (cr - br) * coreT + (er - br) * (rimT * rimT * 0.52);
        let g = bg + (cg - bg) * coreT + (eg - bg) * (rimT * rimT * 0.52);
        let b = bb + (cb - bb) * coreT + (eb - bb) * (rimT * rimT * 0.52);

        // 2. Optional next-tier pigment bloom (in pinched hourglass waist or merge center)
        if (hasHeart) {
          const hdx = px - hx;
          const hdy = py - hy;
          const hu = 1 - (hdx * hdx + hdy * hdy) * hInvR2;
          if (hu > 0) {
            const blend = hu * hu * hStr;
            r += (hr - r) * blend;
            g += (hg - g) * blend;
            b += (hb - b) * blend;
          }
        }

        // 3. Analytical 3D dewdrop specular crescent along upper-left facing curves
        if (f > 0.4 && f < 1.15) {
          const gLen = Math.hypot(gx, gy);
          if (gLen > 0.001) {
            // Inward normal pointing down-right means surface faces TOP-LEFT toward the light!
            const lightDot = (gx * 0.64 + gy * 0.77) / gLen;
            if (lightDot > 0.42) {
              const band = 1 - Math.abs(f - 0.68) / 0.42;
              if (band > 0) {
                const s = (lightDot - 0.42) / 0.58;
                const spec = s * s * s * band * highlightOpacity * 0.72;
                r += (255 - r) * spec;
                g += (253 - g) * spec;
                b += (247 - b) * spec;
              }
            }
          }
        }

        outR = r;
        outG = g;
        outB = b;
      }

      // Straight-alpha Porter-Duff source-over compositing
      const dst = buf32[rowOff + px];
      const fa = clamp01(outA);
      const aByte = Math.round(fa * 255);
      if (aByte <= 0) continue;

      const sr = outR < 0 ? 0 : outR > 255 ? 255 : Math.round(outR);
      const sg = outG < 0 ? 0 : outG > 255 ? 255 : Math.round(outG);
      const sb = outB < 0 ? 0 : outB > 255 ? 255 : Math.round(outB);

      if (dst === 0 || aByte >= 254) {
        buf32[rowOff + px] = (aByte << 24) | (sb << 16) | (sg << 8) | sr;
      } else {
        const dstFa = ((dst >>> 24) & 255) / 255;
        const dstB = (dst >>> 16) & 255;
        const dstG = (dst >>> 8) & 255;
        const dstR = dst & 255;
        const inv = 1 - fa;
        const combA = fa + dstFa * inv;
        const invComb = combA > 0.001 ? 1 / combA : 0;
        const newA = Math.min(255, Math.round(combA * 255));
        const nr = Math.min(255, Math.round((sr * fa + dstR * dstFa * inv) * invComb));
        const ng = Math.min(255, Math.round((sg * fa + dstG * dstFa * inv) * invComb));
        const nb = Math.min(255, Math.round((sb * fa + dstB * dstFa * inv) * invComb));
        buf32[rowOff + px] = (newA << 24) | (nb << 16) | (ng << 8) | nr;
      }
    }
  }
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
    releaseDuration: 220,
  });

  const lastMoveSeqRef = useRef(0);
  const lastSpawnSeqRef = useRef(0);

  // Ingest committed move packet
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
          duration: dragStarts ? Math.max(115, 125 + pixelDist * 0.22) : 165 + dist * 18,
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
        ? clamp(120 + maxPx * 0.36, 125, 200)
        : clamp(190 + maxPx * 0.26, 200, 275);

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
        maxRadius: merge.toValue >= 128 ? 74 : 60,
        startTime: now + slideDuration * 0.6,
        duration: 900,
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
          startTime: now + slideDuration * 0.66,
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
      duration: 500,
      seed: tile.id * 7.1,
      isSpawnRipple: true,
      flecks: [],
    });
  }, [spawnPacket]);

  // Locked 120fps Single-Canvas Analytical Metaball Render Loop (Zero SVG filter / DOM churn!)
  useEffect(() => {
    let rafId = 0;

    // Reusable offscreen metaball buffer (allocated once!)
    const offCanvas = document.createElement('canvas');
    offCanvas.width = FIELD_SIZE;
    offCanvas.height = FIELD_SIZE;
    const offCtx = offCanvas.getContext('2d', { willReadFrequently: false });
    const imgData = offCtx ? offCtx.createImageData(FIELD_SIZE, FIELD_SIZE) : null;
    const buf32 = imgData ? new Uint32Array(imgData.data.buffer) : null;

    // Reusable scratch arrays to avoid GC pressure on 120Hz iOS ProMotion
    const spheres: MetaSphere[] = [];
    const numerals: NumeralDraw[] = [];

    const renderFrame = (now: number) => {
      const displayCanvas = canvasRef.current;
      if (!displayCanvas || !offCtx || !imgData || !buf32) {
        rafId = requestAnimationFrame(renderFrame);
        return;
      }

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
          const decay = Math.exp(-5.0 * rp);
          const bounce = Math.cos(rp * Math.PI * 2.4);
          effectiveDragP = Math.max(0, drag.releaseFromProgress * decay * (0.68 + 0.32 * bounce));
        }
      }

      // Size display canvas to crisp native Retina DPR (capped at 3 for iPhone 17 Pro!)
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const targetW = Math.round(BOARD_PX * dpr);
      const targetH = Math.round(BOARD_PX * dpr);
      if (displayCanvas.width !== targetW || displayCanvas.height !== targetH) {
        displayCanvas.width = targetW;
        displayCanvas.height = targetH;
      }
      const ctx = displayCanvas.getContext('2d');
      if (!ctx) {
        rafId = requestAnimationFrame(renderFrame);
        return;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, BOARD_PX, BOARD_PX);

      // 2. Layer 0: Watercolor Paper Bleed, Damp Trails, & Stage-2 Magnetic Aura
      for (const tr of trailsRef.current) {
        const p = clamp01((now - tr.startTime) / tr.duration);
        ctx.save();
        ctx.globalAlpha = (1 - easeOutCubic(p)) * 0.28;
        ctx.strokeStyle = tr.color;
        ctx.lineCap = 'round';
        ctx.lineWidth = 34 * (1 - p * 0.35);
        ctx.beginPath();
        ctx.moveTo(tr.x1, tr.y1);
        ctx.lineTo(tr.x2, tr.y2);
        ctx.stroke();
        ctx.restore();
      }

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
          const lobes = 20;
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

      // 3. Layer 1: Rasterize Organic Metaball Liquid Blobs into 240x240 Uint32Array
      buf32.fill(0);
      numerals.length = 0;

      const currentTiles = tilesRef.current;
      const nextRenderedPos = new Map<number, { x: number; y: number }>();

      // Instant drag responsiveness: never locked out by residual merge wobble!
      // Only defer drag during active slide flight; user touch immediately cancels residual wobble.
      const showFerroDrag =
        effectiveDragP > 0.01 && drag.direction !== null && drag.predicted !== null;

      if (showFerroDrag && drag.direction && drag.predicted) {
        const dir = drag.direction;
        const vec = dirVector(dir);
        const pNorm = clamp01(effectiveDragP);
        const overPull = Math.max(0, effectiveDragP - 1);

        // Stage 1 (0 -> 0.48): Chunky reaching pseudopods across open air gap
        const stage1P = clamp01(pNorm / 0.48);
        // Stage 2 (0.46 -> 1.0): Surface-tension snap into ONE cinched hourglass peanut contour
        const stage2P = clamp01((pNorm - 0.46) / 0.54);

        const tileById = new Map(currentTiles.map((t) => [t.id, t]));
        const moveById = new Map(drag.predicted.movements.map((m) => [m.id, m]));
        const mergeHandledIds = new Set<number>();

        // 3A. Predicted MERGING PAIRS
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
          const farGapFactor = initDist > 120 ? 0.68 : 0.26;
          const travelFrac =
            0.07 * easeOutQuad(stage1P) + (farGapFactor * easeOutQuad(stage2P) + 0.08 * overPull);

          let ax = startA.x + (dest.x - startA.x) * travelFrac;
          let ay = startA.y + (dest.y - startA.y) * travelFrac;
          let bx = startB.x + (dest.x - startB.x) * travelFrac;
          let by = startB.y + (dest.y - startB.y) * travelFrac;

          const dxAB = bx - ax;
          const dyAB = by - ay;
          const distAB = Math.hypot(dxAB, dyAB) || 1;
          const ux = dxAB / distAB;
          const uy = dyAB / distAB;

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

          spheres.length = 0;
          const stretchAlong = 1 + 0.06 * stage1P + 0.07 * stage2P;
          const narrowPerp = 1 - 0.05 * stage1P - 0.05 * stage2P;
          const sx = merge.axis === 'horizontal' ? stretchAlong : narrowPerp;
          const sy = merge.axis === 'vertical' ? stretchAlong : narrowPerp;

          pushOrganicDroplet(spheres, ax, ay, sx, sy, idA, now, 1.12);
          pushOrganicDroplet(spheres, bx, by, sx, sy, idB, now, 1.12);

          // Stage 1: Pronounced chunky pseudopods reaching across air gap ->
          // Stage 2: Surge together & snap into cinched hourglass waist!
          const maxStage1Reach = Math.min(28.5, curDist * 0.27);
          const stage2Reach = Math.min(curDist * 0.44, maxStage1Reach + 24);
          const reachDist =
            maxStage1Reach * easeOutCubic(stage1P) +
            (stage2Reach - maxStage1Reach) * easeOutQuad(stage2P);

          const tipR = 13.5 + 3.2 * easeOutQuad(stage1P) + 2.4 * stage2P;
          const stemR = 11.2 + 2.0 * stage1P + 2.8 * stage2P;

          pushPseudopod(spheres, ax, ay, ux, uy, reachDist, tipR, stemR);
          pushPseudopod(spheres, bx, by, -ux, -uy, reachDist, tipR, stemR);

          let heartBlend:
            | { x: number; y: number; radius: number; strength: number; rgb: RGB; edgeRgb: RGB }
            | undefined;

          if (stage2P > 0.08 && curDist > 12) {
            const waistP = clamp01((stage2P - 0.08) / 0.92);
            const mx = (ax + bx) / 2;
            const my = (ay + by) / 2;
            // Pinched concave hourglass waist bead(s)
            const waistR = 13.5 + 5.5 * easeOutQuad(waistP) + 2.0 * overPull;
            pushSphere(spheres, mx, my, waistR);
            if (curDist > 92) {
              pushSphere(spheres, mx - ux * curDist * 0.16, my - uy * curDist * 0.16, waistR * 0.88);
              pushSphere(spheres, mx + ux * curDist * 0.16, my + uy * curDist * 0.16, waistR * 0.88);
            }

            if (waistP > 0.35) {
              const heartP = clamp01((waistP - 0.35) / 0.65);
              heartBlend = {
                x: mx * FIELD_SCALE,
                y: my * FIELD_SCALE,
                radius: 20 * FIELD_SCALE * (0.6 + 0.5 * heartP),
                strength: 0.72 * heartP,
                rgb: parseHex(toPig.base),
                edgeRgb: parseHex(toPig.edge),
              };
            }
          }

          rasterizeMetaballGroup(
            buf32,
            spheres,
            parseHex(fromPig.base),
            parseHex(fromPig.core),
            parseHex(fromPig.edge),
            fromPig.highlightOpacity,
            1,
            heartBlend
          );

          numerals.push({ x: ax, y: ay, value: tA.value, alpha: 1, scale: 1 });
          numerals.push({ x: bx, y: by, value: tB.value, alpha: 1, scale: 1 });
        }

        // 3B. Non-merging tiles during drag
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
          spheres.length = 0;
          pushOrganicDroplet(spheres, x, y, sx, sy, tile.id, now, 1.0);
          rasterizeMetaballGroup(
            buf32,
            spheres,
            parseHex(pig.base),
            parseHex(pig.core),
            parseHex(pig.edge),
            pig.highlightOpacity,
            1
          );
          numerals.push({ x, y, value: tile.value, alpha: 1, scale: 1 });
        }
      } else {
        // 3C. Standard resting / committed slide / organic hourglass merge coalescence
        for (const tile of currentTiles) {
          const merge = mergesRef.current.get(tile.id);
          const slide = slidesRef.current.get(tile.id);
          const spawn = spawnsRef.current.get(tile.id);
          const restPos = cellCenter(tile.row, tile.col);

          if (merge) {
            nextRenderedPos.set(tile.id, { x: merge.x, y: merge.y });
            const elapsed = now - merge.startTime;
            const slideP = clamp01(elapsed / merge.slideDuration);
            const wobbleP = clamp01((elapsed - merge.slideDuration * 0.6) / merge.wobbleDuration);

            const fromPig = getPigment(merge.fromValue);
            const toPig = getPigment(merge.toValue);

            if (slideP < 0.92) {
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

              spheres.length = 0;
              pushOrganicDroplet(spheres, ax, ay, sx, sy, merge.id * 2, now, 1.05);
              pushOrganicDroplet(spheres, bx, by, sx, sy, merge.id * 2 + 1, now, 1.05);

              if (dist > 8) {
                const reach = Math.min(dist * 0.45, 34);
                pushPseudopod(spheres, ax, ay, ux, uy, reach, 16.5, 13.5);
                pushPseudopod(spheres, bx, by, -ux, -uy, reach, 16.5, 13.5);

                if (dist < 118) {
                  const mx = (ax + bx) / 2;
                  const my = (ay + by) / 2;
                  const bridgeStrength = clamp01(1 - dist / 118);
                  pushSphere(spheres, mx, my, 14 + 12 * bridgeStrength);
                }
              }

              rasterizeMetaballGroup(
                buf32,
                spheres,
                parseHex(fromPig.base),
                parseHex(fromPig.core),
                parseHex(fromPig.edge),
                fromPig.highlightOpacity,
                1
              );

              const srcAlpha = clamp01(1 - moveT * 1.45);
              if (srcAlpha > 0.02) {
                numerals.push({ x: ax, y: ay, value: merge.fromValue, alpha: srcAlpha, scale: 1 });
                numerals.push({ x: bx, y: by, value: merge.fromValue, alpha: srcAlpha, scale: 1 });
              }
            }

            if (wobbleP > 0) {
              const decay = Math.exp(-5.0 * wobbleP);
              const osc = Math.cos(wobbleP * Math.PI * 3.2);
              const impactSquash = -0.25 * decay * osc;
              const volumePop = 1 + 0.16 * Math.sin(clamp01(wobbleP * 2.1) * Math.PI) * decay;

              const sx =
                volumePop * (merge.axis === 'horizontal' ? 1 + impactSquash : 1 - impactSquash * 0.82);
              const sy =
                volumePop * (merge.axis === 'vertical' ? 1 + impactSquash : 1 - impactSquash * 0.82);

              const bloomFillP = easeOutCubic(clamp01(wobbleP / 0.42));

              spheres.length = 0;
              pushOrganicDroplet(spheres, merge.x, merge.y, sx, sy, merge.id, now, 1 + 0.32 * decay);

              if (bloomFillP < 0.96) {
                rasterizeMetaballGroup(
                  buf32,
                  spheres,
                  parseHex(fromPig.base),
                  parseHex(fromPig.core),
                  parseHex(fromPig.edge),
                  fromPig.highlightOpacity,
                  1,
                  {
                    x: merge.x * FIELD_SCALE,
                    y: merge.y * FIELD_SCALE,
                    radius: 56 * FIELD_SCALE * (0.28 + 0.92 * bloomFillP),
                    strength: 1,
                    rgb: parseHex(toPig.base),
                    edgeRgb: parseHex(toPig.edge),
                  }
                );
              } else {
                rasterizeMetaballGroup(
                  buf32,
                  spheres,
                  parseHex(toPig.base),
                  parseHex(toPig.core),
                  parseHex(toPig.edge),
                  toPig.highlightOpacity,
                  1
                );
              }

              const txtAlpha = easeOutCubic(clamp01(wobbleP / 0.25));
              const txtScale = 0.76 + 0.24 * easeOutCubic(clamp01(wobbleP / 0.36));
              numerals.push({
                x: merge.x,
                y: merge.y,
                value: tile.value,
                alpha: txtAlpha,
                scale: txtScale,
              });
            }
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
            sx = Math.max(0.14, bounce);
            sy = Math.max(0.14, bounce);
            alpha = clamp01(p * 2.2);
          }

          nextRenderedPos.set(tile.id, { x, y });

          const pig = getPigment(tile.value);

          // Rare high-tier luminous halo (256+) painted smoothly on display canvas behind droplet
          if (pig.glow) {
            const gr = 48 * Math.max(sx, sy);
            const grad = ctx.createRadialGradient(x, y, 10, x, y, gr);
            grad.addColorStop(0, pig.glow);
            grad.addColorStop(1, 'rgba(255,255,255,0)');
            ctx.save();
            ctx.globalAlpha = alpha * 0.72;
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(x, y, gr, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }

          spheres.length = 0;
          pushOrganicDroplet(spheres, x, y, sx, sy, tile.id, now, 1.0);
          rasterizeMetaballGroup(
            buf32,
            spheres,
            parseHex(pig.base),
            parseHex(pig.core),
            parseHex(pig.edge),
            pig.highlightOpacity,
            alpha
          );

          numerals.push({ x, y, value: tile.value, alpha, scale: Math.min(sx, sy) });
        }
      }

      lastRenderedPosRef.current = nextRenderedPos;

      // 4. Blit the smooth organic metaball field onto the Retina display canvas
      offCtx.putImageData(imgData, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(offCanvas, 0, 0, BOARD_PX, BOARD_PX);

      // 5. Layer 2: Render Retina-crisp editorial serif numerals + floating score pops
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < numerals.length; i++) {
        const num = numerals[i];
        if (num.alpha <= 0.02) continue;
        const pig = getPigment(num.value);
        const fontPx = Math.max(10, getNumeralFontSize(num.value) * num.scale);
        ctx.save();
        ctx.globalAlpha = clamp01(num.alpha);
        ctx.fillStyle = pig.ink;
        ctx.font = `700 ${fontPx.toFixed(1)}px "Fraunces", Georgia, serif`;
        ctx.fillText(String(num.value), num.x, num.y + 1.5);
        ctx.restore();
      }

      for (const pop of popsRef.current) {
        if (now < pop.startTime) continue;
        const p = clamp01((now - pop.startTime) / pop.duration);
        const yOff = -24 * easeOutCubic(p);
        const op = p < 0.2 ? p / 0.2 : 1 - (p - 0.2) / 0.8;
        ctx.save();
        ctx.globalAlpha = clamp01(op);
        ctx.fillStyle = pop.color;
        ctx.font = '600 13px "JetBrains Mono", monospace';
        ctx.fillText(`+${pop.value}`, pop.x, pop.y + yOff);
        ctx.restore();
      }

      rafId = requestAnimationFrame(renderFrame);
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(rafId);
  }, []);

  // Unified Pointer Drag Handlers (Mouse + Touch) — immediate responsiveness!
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDraggingUI(true);

    // Clear residual merge wobble / slide tail so rapid touch drags respond instantaneously!
    mergesRef.current.clear();
    slidesRef.current.clear();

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
      releaseDuration: 220,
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

    const shouldCommit =
      !cancelled &&
      dir !== null &&
      (progress >= 0.62 || (velocity >= 0.4 && dist >= 20));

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
      {/* Recessed ceramic watercolor palette dimples */}
      <div className="dew-wells-grid" aria-hidden="true">
        {Array.from({ length: 16 }).map((_, idx) => (
          <div key={idx} className="dew-well" />
        ))}
      </div>

      {/* Single Retina Display Canvas: Watercolor Bleed + 120fps Analytical Metaballs + Crisp Numerals */}
      <canvas
        ref={canvasRef}
        className="dew-bleed-canvas"
        width={BOARD_PX}
        height={BOARD_PX}
        aria-hidden="true"
      />
    </div>
  );
};
