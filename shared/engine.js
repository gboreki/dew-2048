/**
 * Pure deterministic 2048 game engine shared by the authoritative server
 * and optimistic client animation predictor.
 *
 * Fixes original game bugs:
 *  - Accurate vertical scoring (sums merged tile value in all 4 directions)
 *  - Strict single-merge-per-tile-per-turn rule
 *  - Starts with 2 tiles
 *  - Tracks stable tile IDs and exact slide/merge transitions for organic animations
 */

export const BOARD_SIZE = 4;
export const VALID_DIRECTIONS = new Set(['up', 'down', 'left', 'right']);

/**
 * @typedef {{ id: number, row: number, col: number, value: number }} Tile
 * @typedef {{
 *   id: number,
 *   value: number,
 *   fromRow: number,
 *   fromCol: number,
 *   toRow: number,
 *   toCol: number,
 *   absorbedIntoId: number | null
 * }} TileMovement
 * @typedef {{
 *   id: number,
 *   row: number,
 *   col: number,
 *   fromValue: number,
 *   toValue: number,
 *   sourceIds: [number, number],
 *   axis: 'horizontal' | 'vertical',
 *   direction: 'up' | 'down' | 'left' | 'right'
 * }} TileMerge
 */

/**
 * Build a 4x4 grid lookup of Tile | null from a tile array.
 * @param {Tile[]} tiles
 * @returns {(Tile | null)[][]}
 */
export function tilesToGrid(tiles) {
  const grid = Array.from({ length: BOARD_SIZE }, () =>
    Array.from({ length: BOARD_SIZE }, () => null)
  );
  for (const t of tiles) {
    if (
      t.row >= 0 &&
      t.row < BOARD_SIZE &&
      t.col >= 0 &&
      t.col < BOARD_SIZE
    ) {
      grid[t.row][t.col] = { ...t };
    }
  }
  return grid;
}

/**
 * Return list of empty { row, col } cells.
 * @param {Tile[]} tiles
 * @returns {{ row: number, col: number }[]}
 */
export function getEmptyCells(tiles) {
  const grid = tilesToGrid(tiles);
  const empty = [];
  for (let row = 0; row < BOARD_SIZE; row++) {
    for (let col = 0; col < BOARD_SIZE; col++) {
      if (!grid[row][col]) {
        empty.push({ row, col });
      }
    }
  }
  return empty;
}

/**
 * Compute highest tile value on the board.
 * @param {Tile[]} tiles
 * @returns {number}
 */
export function getMaxTile(tiles) {
  let max = 0;
  for (const t of tiles) {
    if (t.value > max) max = t.value;
  }
  return max;
}

/**
 * Check whether any valid move remains on the board.
 * @param {Tile[]} tiles
 * @returns {boolean}
 */
export function hasAvailableMoves(tiles) {
  if (tiles.length < BOARD_SIZE * BOARD_SIZE) return true;
  const grid = tilesToGrid(tiles);
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const cell = grid[r][c];
      if (!cell) return true;
      if (r + 1 < BOARD_SIZE && grid[r + 1][c]?.value === cell.value) return true;
      if (c + 1 < BOARD_SIZE && grid[r][c + 1]?.value === cell.value) return true;
    }
  }
  return false;
}

/**
 * Apply a single deterministic move in one of four directions.
 * Does NOT spawn a new random tile (handled server-side with CSPRNG).
 *
 * @param {Tile[]} inputTiles
 * @param {'up' | 'down' | 'left' | 'right'} direction
 * @param {number} startNextTileId
 */
export function applyMove(inputTiles, direction, startNextTileId) {
  if (!VALID_DIRECTIONS.has(direction)) {
    throw new Error(`Invalid direction: ${direction}`);
  }

  const grid = tilesToGrid(inputTiles);
  let nextTileId = startNextTileId;
  let scoreDelta = 0;
  let changed = false;

  /** @type {Tile[]} */
  const nextTiles = [];
  /** @type {TileMovement[]} */
  const movements = [];
  /** @type {TileMerge[]} */
  const merges = [];

  const isHorizontal = direction === 'left' || direction === 'right';
  const isReverse = direction === 'right' || direction === 'down';
  const axis = isHorizontal ? 'horizontal' : 'vertical';

  for (let lineIndex = 0; lineIndex < BOARD_SIZE; lineIndex++) {
    // Extract non-empty tiles in processing order (leading edge first)
    /** @type {Tile[]} */
    const line = [];
    for (let step = 0; step < BOARD_SIZE; step++) {
      const pos = isReverse ? BOARD_SIZE - 1 - step : step;
      const r = isHorizontal ? lineIndex : pos;
      const c = isHorizontal ? pos : lineIndex;
      const tile = grid[r][c];
      if (tile) {
        line.push(tile);
      }
    }

    let writeStep = 0;
    let i = 0;
    while (i < line.length) {
      const destPos = isReverse ? BOARD_SIZE - 1 - writeStep : writeStep;
      const toRow = isHorizontal ? lineIndex : destPos;
      const toCol = isHorizontal ? destPos : lineIndex;

      const current = line[i];
      const next = i + 1 < line.length ? line[i + 1] : null;

      if (next && current.value === next.value) {
        // Strict single merge per pair
        const mergedId = nextTileId++;
        const mergedValue = current.value * 2;
        scoreDelta += mergedValue;
        changed = true;

        nextTiles.push({
          id: mergedId,
          row: toRow,
          col: toCol,
          value: mergedValue,
        });

        movements.push({
          id: current.id,
          value: current.value,
          fromRow: current.row,
          fromCol: current.col,
          toRow,
          toCol,
          absorbedIntoId: mergedId,
        });

        movements.push({
          id: next.id,
          value: next.value,
          fromRow: next.row,
          fromCol: next.col,
          toRow,
          toCol,
          absorbedIntoId: mergedId,
        });

        merges.push({
          id: mergedId,
          row: toRow,
          col: toCol,
          fromValue: current.value,
          toValue: mergedValue,
          sourceIds: [current.id, next.id],
          axis,
          direction,
        });

        i += 2;
        writeStep += 1;
      } else {
        if (current.row !== toRow || current.col !== toCol) {
          changed = true;
        }

        nextTiles.push({
          id: current.id,
          row: toRow,
          col: toCol,
          value: current.value,
        });

        movements.push({
          id: current.id,
          value: current.value,
          fromRow: current.row,
          fromCol: current.col,
          toRow,
          toCol,
          absorbedIntoId: null,
        });

        i += 1;
        writeStep += 1;
      }
    }
  }

  return {
    changed,
    tiles: nextTiles,
    nextTileId,
    scoreDelta,
    movements,
    merges,
    maxTile: getMaxTile(nextTiles),
  };
}
