import React, { useEffect, useRef } from 'react';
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

interface DewBoardProps {
  tiles: TileData[];
  movePacket: MoveAnimationPacket | null;
  spawnPacket: SpawnAnimationPacket | null;
  nudgeDirection: 'up' | 'down' | 'left' | 'right' | null;
  onSwipe: (dir: 'up' | 'down' | 'left' | 'right') => void;
}

const BOARD_PX = 440;
const PADDING = 17;
const CELL = 94;
const GAP = 10;
const DROP_R = 39.5; // Resting gap between neighboring droplets is 25px -> zero unintended metaball bridging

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

function easeOutCubic(t: number) {
  return 1 - Math.pow(1 - t, 3);
}

function easeInOutQuart(t: number) {
  return t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2;
}

function clamp01(v: number) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Render an organic rounded-droplet superellipse path or smooth ellipse
 * with slight liquid squash-and-stretch and subtle breathing.
 */
function buildOrganicBlobPath(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  phase: number,
  organicAmp: number
): string {
  const pts = 16;
  const coords: { x: number; y: number }[] = [];
  for (let i = 0; i < pts; i++) {
    const theta = (i / pts) * Math.PI * 2;
    const harmonic =
      1 +
      organicAmp * 0.58 * Math.sin(theta * 3 + phase) +
      organicAmp * 0.42 * Math.cos(theta * 2 - phase * 1.3);
    // Superellipse exponent ~2.35 gives soft water-droplet pillow corners instead of rigid square
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const signX = cosT < 0 ? -1 : 1;
    const signY = sinT < 0 ? -1 : 1;
    const px = cx + signX * Math.pow(Math.abs(cosT), 0.84) * rx * harmonic;
    const py = cy + signY * Math.pow(Math.abs(sinT), 0.84) * ry * harmonic;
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
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const svgGooRootRef = useRef<SVGGElement | null>(null);
  const svgOverlayRootRef = useRef<SVGGElement | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  const tilesRef = useRef<TileData[]>(tiles);
  tilesRef.current = tiles;

  const slidesRef = useRef<Map<number, ActiveSlide>>(new Map());
  const mergesRef = useRef<Map<number, ActiveMerge>>(new Map());
  const spawnsRef = useRef<Map<number, ActiveSpawn>>(new Map());
  const bloomsRef = useRef<WatercolorBloom[]>([]);
  const trailsRef = useRef<WetTrail[]>([]);
  const popsRef = useRef<ScorePop[]>([]);
  const popIdRef = useRef(1);

  const lastMoveSeqRef = useRef(0);
  const lastSpawnSeqRef = useRef(0);

  // Ingest move packet into spring/metaball physics queues
  useEffect(() => {
    if (!movePacket || movePacket.seq === lastMoveSeqRef.current) return;
    lastMoveSeqRef.current = movePacket.seq;

    const now = performance.now();
    const moveById = new Map<number, TileMovementData>();
    for (const m of movePacket.movements) {
      moveById.set(m.id, m);
    }

    // Track non-merged slides
    for (const m of movePacket.movements) {
      if (m.absorbedIntoId !== null) continue;
      const from = cellCenter(m.fromRow, m.fromCol);
      const to = cellCenter(m.toRow, m.toCol);
      const dist = Math.abs(m.toRow - m.fromRow) + Math.abs(m.toCol - m.fromCol);
      if (dist > 0) {
        slidesRef.current.set(m.id, {
          id: m.id,
          value: m.value,
          fromX: from.x,
          fromY: from.y,
          toX: to.x,
          toY: to.y,
          startTime: now,
          duration: 155 + dist * 20,
          absorbedIntoId: null,
          distanceCells: dist,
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

    // Track organic liquid merges
    for (const merge of movePacket.merges) {
      const mA = moveById.get(merge.sourceIds[0]);
      const mB = moveById.get(merge.sourceIds[1]);
      const dest = cellCenter(merge.row, merge.col);
      const srcA = mA ? cellCenter(mA.fromRow, mA.fromCol) : dest;
      const srcB = mB ? cellCenter(mB.fromRow, mB.fromCol) : dest;

      const distA = mA ? Math.abs(mA.toRow - mA.fromRow) + Math.abs(mA.toCol - mA.fromCol) : 0;
      const distB = mB ? Math.abs(mB.toRow - mB.fromRow) + Math.abs(mB.toCol - mB.fromCol) : 0;
      const slideDuration = 165 + Math.max(distA, distB) * 18;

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
        startTime: now + slideDuration * 0.58,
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
          startTime: now + slideDuration * 0.65,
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

  // 60fps Hybrid Render Loop (Canvas Watercolor Bleeds + SVG Gooey Metaballs + Crisp Numerals)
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
              // Feathered organic watercolor wash bloom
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

              // Delicate backrun capillary ring
              ctx.globalAlpha = fade * 0.34;
              ctx.strokeStyle = b.edgeColor;
              ctx.lineWidth = 1.6;
              ctx.stroke();

              // Tiny watercolor splatter droplets around the merge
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
        // Clear previous frame's nodes efficiently
        while (gooRoot.firstChild) gooRoot.removeChild(gooRoot.firstChild);
        while (overlayRoot.firstChild) overlayRoot.removeChild(overlayRoot.firstChild);

        const currentTiles = tilesRef.current;

        for (const tile of currentTiles) {
          const merge = mergesRef.current.get(tile.id);
          const slide = slidesRef.current.get(tile.id);
          const spawn = spawnsRef.current.get(tile.id);
          const restPos = cellCenter(tile.row, tile.col);
          const breathPhase = now * 0.0017 + tile.id * 1.9;

          if (merge) {
            const elapsed = now - merge.startTime;
            const slideP = clamp01(elapsed / merge.slideDuration);
            const wobbleP = clamp01((elapsed - merge.slideDuration * 0.62) / merge.wobbleDuration);

            const fromPig = getPigment(merge.fromValue);
            const toPig = getPigment(merge.toValue);

            // Each merging tile gets its OWN isolated metaball <g filter="url(#dew-metaball)">
            // so ONLY the two coalescing droplets form a thick organic liquid bridge!
            const pairGroup = document.createElementNS(svgNS, 'g');
            pairGroup.setAttribute('filter', 'url(#dew-metaball)');

            if (slideP < 0.92) {
              // Phase A: Two matching droplets slide toward each other, stretch into liquid teardrops,
              // and form a viscous meniscus bridge as their blur fields overlap!
              const moveT = easeInOutQuart(clamp01(slideP / 0.85));
              const ax = merge.sourceA.fromX + (merge.x - merge.sourceA.fromX) * moveT;
              const ay = merge.sourceA.fromY + (merge.y - merge.sourceA.fromY) * moveT;
              const bx = merge.sourceB.fromX + (merge.x - merge.sourceB.fromX) * moveT;
              const by = merge.sourceB.fromY + (merge.y - merge.sourceB.fromY) * moveT;

              // Stretch along motion vector as droplets accelerate & pull toward each other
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

              // Liquid surface-tension meniscus neck bridge when droplets come close
              if (dist < 118 && dist > 6) {
                const bridgeStrength = clamp01(1 - dist / 118);
                const mx = (ax + bx) / 2;
                const my = (ay + by) / 2;
                const neck = document.createElementNS(svgNS, 'ellipse');
                const neckMajor = dist * 0.42 + 12;
                const neckMinor = (14 + 22 * bridgeStrength);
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

              // Source numerals softly gliding and fading as droplets fuse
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

            // Phase B: Coalesced droplet impact squash-and-stretch + new pigment blooming from center!
            if (wobbleP > 0) {
              // Damped harmonic surface-tension wobble: compresses along impact axis, bulges perpendicular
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

              // Outer fused base (transitions from old pigment to new pigment)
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

              // New higher-tier pigment blooming outward organically from droplet core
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

              // Unfiltered crisp watercolor rim, inner glow, specular crescent, and new numeral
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

          // Non-merged tile (sliding, spawning, or calmly resting & breathing)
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

            // Subtle liquid inertia stretch along travel direction
            const vel = Math.sin(p * Math.PI) * Math.min(0.16, 0.06 * slide.distanceCells);
            const horiz = Math.abs(slide.toX - slide.fromX) > Math.abs(slide.toY - slide.fromY);
            scaleX = horiz ? 1 + vel : 1 - vel * 0.4;
            scaleY = horiz ? 1 - vel * 0.4 : 1 + vel;
          } else if (spawn) {
            const p = clamp01((now - spawn.startTime) / spawn.duration);
            // Soft dewdrop landing bounce
            const bounce =
              p < 0.65
                ? easeOutCubic(p / 0.65) * 1.09
                : 1.09 - 0.09 * easeOutCubic((p - 0.65) / 0.35);
            scaleX = Math.max(0.08, bounce);
            scaleY = Math.max(0.08, bounce);
            alpha = clamp01(p * 2.2);
          }

          const pig = getPigment(tile.value);
          const rx = DROP_R * scaleX;
          const ry = DROP_R * scaleY;
          const organicAmp = 0.018;

          // Render single resting/sliding organic droplet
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

  // Touch swipe handlers
  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;
    touchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
    };
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (!touchStartRef.current || e.changedTouches.length === 0) return;
    const dx = e.changedTouches[0].clientX - touchStartRef.current.x;
    const dy = e.changedTouches[0].clientY - touchStartRef.current.y;
    touchStartRef.current = null;
    const threshold = 28;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < threshold) return;
    if (Math.abs(dx) > Math.abs(dy)) {
      onSwipe(dx > 0 ? 'right' : 'left');
    } else {
      onSwipe(dy > 0 ? 'down' : 'up');
    }
  };

  const nudgeClass = nudgeDirection ? `nudge-${nudgeDirection}` : '';

  return (
    <div
      className={`dew-board-frame ${nudgeClass}`}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      role="application"
      aria-label="Dew 2048 game board"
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
            x="-22%"
            y="-22%"
            width="144%"
            height="144%"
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
  textScale: number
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

  // Watercolor backrun edge pooling rim
  const rim = document.createElementNS(svgNS, 'path');
  rim.setAttribute(
    'd',
    buildOrganicBlobPath(x, y, rx * 0.96, ry * 0.96, phase, organicAmp)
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
