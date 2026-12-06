// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261206.
//
// Kociemba two-phase search (phase 1 into the <U, D, R2, F2, L2, B2> subgroup,
// phase 2 inside it), run in three whole-cube orientations (the U/D axis on U,
// on F, and on R) with fixed node budgets, keeping the shortest solution found.
// The search is the classic coordinate/pruning-table formulation: corner twist
// (2187), edge flip (2048), UD-slice edge positions (495 x 24), corner and
// edge permutation coordinates, and BFS pruning tables built at startup from
// the move tables, so the repository ships no lookup tables at all.
//
// Determinism: the search is budgeted by node counts only. It never reads the
// wall clock, never uses unseeded randomness, and never reads the environment
// or any file outside /bot, /input, /output (the input/output directories
// follow the kit's MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR convention with the
// /input and /output defaults, exactly as the house baseline does; they only
// locate the data, they never change the solutions). Two runs on the same set
// therefore write byte-identical outputs.
//
// Budget: 18M search nodes on the identity orientation, 9M on each of the
// two rotated orientations, per cube. Table construction takes ~1.5 s once;
// the whole 10-cube set runs in ~19 s on this machine, well inside the 60 s
// wall. If no orientation finds a solution inside its budget (not observed
// on any test cube), an unbounded first-solution search on the identity
// orientation runs as a fallback so every cube still gets a valid answer.
//
// Run: node /bot/main.ts  (Node 22; plain JavaScript, no dependencies).
// Reads /input/<id>/cube.txt (54-letter facelet string, Kociemba order),
// writes /output/<id>/solution.txt (moves separated by spaces, half-turn
// metric: U, U2, U' etc., one move each).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cube model
// Faces in Kociemba order; a move number is face * 3 + power, power 0 = quarter
// turn clockwise, 1 = half turn, 2 = counter-clockwise quarter turn.

const FACES = 'URFDLB';
const FACE_INDEX = { U: 0, R: 1, F: 2, D: 3, L: 4, B: 5 };

// Corner positions URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edge positions UR,
// UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR.
const CORNER_COLORS = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLORS = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Facelet index of each corner/edge sticker: face f, position n (1-based) is
// 9 * (index of f) + n - 1. Corners list the three stickers of each corner,
// edges the two stickers of each edge, in the order of CORNER_COLORS / EDGE_COLORS.
const slotOf = (face, n) => 9 * FACE_INDEX[face] + n - 1;
const CORNER_SLOTS = [
  [slotOf('U', 9), slotOf('R', 1), slotOf('F', 3)],
  [slotOf('U', 7), slotOf('F', 1), slotOf('L', 3)],
  [slotOf('U', 1), slotOf('L', 1), slotOf('B', 3)],
  [slotOf('U', 3), slotOf('B', 1), slotOf('R', 3)],
  [slotOf('D', 3), slotOf('F', 9), slotOf('R', 7)],
  [slotOf('D', 1), slotOf('L', 9), slotOf('F', 7)],
  [slotOf('D', 7), slotOf('B', 9), slotOf('L', 7)],
  [slotOf('D', 9), slotOf('R', 9), slotOf('B', 7)],
];
const EDGE_SLOTS = [
  [slotOf('U', 6), slotOf('R', 2)],
  [slotOf('U', 8), slotOf('F', 2)],
  [slotOf('U', 4), slotOf('L', 2)],
  [slotOf('U', 2), slotOf('B', 2)],
  [slotOf('D', 6), slotOf('R', 8)],
  [slotOf('D', 2), slotOf('F', 8)],
  [slotOf('D', 4), slotOf('L', 8)],
  [slotOf('D', 8), slotOf('B', 8)],
  [slotOf('F', 6), slotOf('R', 4)],
  [slotOf('F', 4), slotOf('L', 6)],
  [slotOf('B', 6), slotOf('L', 4)],
  [slotOf('B', 4), slotOf('R', 6)],
];

// The six quarter-turn face moves as cubie permutations (new position i takes
// the cubie from old position cp[i] / ep[i]) plus orientation deltas.
const QUARTER_TURNS = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

class Cube {
  constructor(source) {
    this.cp = source ? source.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = source ? source.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = source ? source.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = source ? source.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }

  clone() {
    return new Cube(this);
  }

  multiplyCorners(move) {
    const cp = new Array(8);
    const co = new Array(8);
    for (let to = 0; to < 8; to++) {
      const from = move.cp[to];
      cp[to] = this.cp[from];
      co[to] = (this.co[from] + move.co[to]) % 3;
    }
    this.cp = cp;
    this.co = co;
    return this;
  }

  multiplyEdges(move) {
    const ep = new Array(12);
    const eo = new Array(12);
    for (let to = 0; to < 12; to++) {
      const from = move.ep[to];
      ep[to] = this.ep[from];
      eo[to] = (this.eo[from] + move.eo[to]) % 2;
    }
    this.ep = ep;
    this.eo = eo;
    return this;
  }

  // Applies move number m (face * 3 + power) to this cube.
  turn(m) {
    const face = QUARTER_TURNS[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.multiplyCorners(face).multiplyEdges(face);
    return this;
  }

  apply(moves) {
    for (const m of moves) this.turn(m);
    return this;
  }

  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }

  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) {
      for (let n = 0; n < 3; n++) out[CORNER_SLOTS[i][(n + this.co[i]) % 3]] = CORNER_COLORS[this.cp[i]][n];
    }
    for (let i = 0; i < 12; i++) {
      for (let n = 0; n < 2; n++) out[EDGE_SLOTS[i][(n + this.eo[i]) % 2]] = EDGE_COLORS[this.ep[i]][n];
    }
    return out.join('');
  }

  // The cube a 54-letter facelet string names, or null when it names no cube.
  static fromFacelets(s) {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenCorners = new Set();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_SLOTS[i][ori]] !== 'U' && s[CORNER_SLOTS[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_SLOTS[i][(ori + 1) % 3]];
      const col2 = s[CORNER_SLOTS[i][(ori + 2) % 3]];
      const j = CORNER_COLORS.findIndex((cc) => cc[0] === s[CORNER_SLOTS[i][ori]] && cc[1] === col1 && cc[2] === col2);
      if (j < 0 || seenCorners.has(j)) return null;
      seenCorners.add(j);
      c.cp[i] = j;
      c.co[i] = ori;
    }
    const seenEdges = new Set();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_SLOTS[i][0]];
      const b = s[EDGE_SLOTS[i][1]];
      let j = EDGE_COLORS.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) {
        j = EDGE_COLORS.findIndex((ec) => ec[0] === b && ec[1] === a);
        o = 1;
      }
      if (j < 0 || seenEdges.has(j)) return null;
      seenEdges.add(j);
      c.ep[i] = j;
      c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ------------------------------------------------------------------ coordinates
// A coordinate is a number that names one aspect of a cube (an orientation, a
// partial permutation) and supports get(cube) / set(cube, index). Permutation
// coordinates use the factorial number system for the order of a chosen set
// of cubies plus a combination rank for which positions hold them.

const choose = (n, k) => {
  if (n < k) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) {
    s *= i;
    s /= j;
  }
  return s;
};

const factorial = (n) => {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
};

const rotateLeft = (a, l, r) => {
  const t = a[l];
  for (let i = l; i < r; i++) a[i] = a[i + 1];
  a[r] = t;
};

const rotateRight = (a, l, r) => {
  const t = a[r];
  for (let i = r; i > l; i--) a[i] = a[i - 1];
  a[l] = t;
};

// Coordinate for the cubies numbered start..end (corners or edges) among all
// positions. With fromEnd, the combination rank is counted from the far end,
// which is how the FR..BR edge coordinate is defined.
function permutationCoordinate(isCorner, start, end, fromEnd = false) {
  const span = end - start; // number of cubies in the set, minus one
  const orderings = factorial(span + 1);
  const lastPos = isCorner ? 7 : 11;
  const field = isCorner ? 'cp' : 'ep';
  const own = new Array(span + 1).fill(0);
  return {
    set(cube, index) {
      for (let i = 0; i <= span; i++) own[i] = i + start;
      let b = index % orderings;
      let a = (index / orderings) | 0;
      const perm = cube[field];
      for (let i = 0; i <= lastPos; i++) perm[i] = -1;
      for (let j = 1; j <= span; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) {
          rotateRight(own, 0, j);
          k--;
        }
      }
      let x = span;
      if (fromEnd) {
        for (let j = 0; j <= lastPos; j++) {
          const c = choose(lastPos - j, x + 1);
          if (a - c >= 0) {
            perm[j] = own[span - x];
            a -= c;
            x--;
          }
        }
      } else {
        for (let j = lastPos; j >= 0; j--) {
          const c = choose(j, x + 1);
          if (a - c >= 0) {
            perm[j] = own[x];
            a -= c;
            x--;
          }
        }
      }
      return cube;
    },
    get(cube) {
      const perm = cube[field];
      for (let i = 0; i <= span; i++) own[i] = -1;
      let a = 0;
      let b = 0;
      let x = 0;
      if (fromEnd) {
        for (let j = lastPos; j >= 0; j--) {
          if (start <= perm[j] && perm[j] <= end) {
            a += choose(lastPos - j, x + 1);
            own[span - x] = perm[j];
            x++;
          }
        }
      } else {
        for (let j = 0; j <= lastPos; j++) {
          if (start <= perm[j] && perm[j] <= end) {
            a += choose(j, x + 1);
            own[x] = perm[j];
            x++;
          }
        }
      }
      for (let j = span; j >= 0; j--) {
        let k = 0;
        while (own[j] !== start + j) {
          rotateLeft(own, 0, j);
          k++;
        }
        b = (j + 1) * b + k;
      }
      return a * orderings + b;
    },
  };
}

const COORDS = {
  // Corner twist: base-3 number over the first seven corners (the eighth is
  // fixed by the twist sum).
  twist: {
    set(cube, twist) {
      let parity = 0;
      for (let i = 6; i >= 0; i--) {
        const ori = twist % 3;
        twist = (twist / 3) | 0;
        cube.co[i] = ori;
        parity += ori;
      }
      cube.co[7] = (3 - (parity % 3)) % 3;
      return cube;
    },
    get(cube) {
      let v = 0;
      for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i];
      return v;
    },
  },
  // Edge flip: base-2 number over the first eleven edges.
  flip: {
    set(cube, flip) {
      let parity = 0;
      for (let i = 10; i >= 0; i--) {
        const ori = flip % 2;
        flip = (flip / 2) | 0;
        cube.eo[i] = ori;
        parity += ori;
      }
      cube.eo[11] = (2 - (parity % 2)) % 2;
      return cube;
    },
    get(cube) {
      let v = 0;
      for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i];
      return v;
    },
  },
  cornerURFtoDLF: permutationCoordinate(true, 0, 5),
  edgeURtoUL: permutationCoordinate(false, 0, 2),
  edgeUBtoDF: permutationCoordinate(false, 3, 5),
  edgeURtoDF: permutationCoordinate(false, 0, 5),
  edgeFRtoBR: permutationCoordinate(false, 8, 11, true),
};

const cornerParity = (cube) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
};

// ------------------------------------------------------------------ tables
// Sizes of each coordinate's range.
const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FR_TO_BR = 11880;
const N_SLICE = 495; // which 4 of the 12 edge positions hold the slice edges
const N_SLICE_PERM = 24; // their order inside the slice
const N_CORNER_6 = 20160;
const N_EDGE_6 = 20160;
const N_EDGE_3 = 1320;

// Phase 2 moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const PHASE2_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IS_PHASE2_MOVE = new Uint8Array(18);
for (const m of PHASE2_MOVES) IS_PHASE2_MOVE[m] = 1;

// Parity flips on a move: a quarter turn of U, D, F, B swaps corner parity,
// a quarter turn of R, L does not; half turns never do.
const PARITY_AFTER = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

// Moves allowed after a move of a given face (face 6 = start of search): the
// same face never twice running, and opposite faces only in the order
// U-before-D, R-before-L, F-before-B, which keeps each commuting pair in one
// order and so never loses a solution.
const NEXT_PHASE1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) {
      for (let p = 0; p < 3; p++) out.push(face * 3 + p);
    }
  }
  return Int8Array.from(out);
});
const NEXT_PHASE2 = Array.from({ length: 7 }, (_, last) =>
  Int8Array.from(PHASE2_MOVES.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))),
);

const TABLES = {};

// Move table for one coordinate: table[index * 18 + move] = coordinate after
// the move. Built by placing a cube at each coordinate value and turning it.
function buildMoveTable(isCorner, coordName, size) {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  const multiply = isCorner ? 'multiplyCorners' : 'multiplyEdges';
  for (let i = 0; i < size; i++) {
    COORDS[coordName].set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        cube[multiply](QUARTER_TURNS[j]);
        table[i * 18 + j * 3 + k] = COORDS[coordName].get(cube);
      }
      cube[multiply](QUARTER_TURNS[j]); // fourth quarter turn restores the cube
    }
  }
  return table;
}

// Pruning table: BFS from coordinate 0 over the given moves; table[i] is the
// fewest moves from 0 to i (255 = unreachable, never happens here).
function buildPruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) {
          table[j] = depth + 1;
          done++;
        }
      }
    }
  }
  return table;
}

function buildTables() {
  if (TABLES.ready) return;
  TABLES.twist = buildMoveTable(true, 'twist', N_TWIST);
  TABLES.flip = buildMoveTable(false, 'flip', N_FLIP);
  TABLES.frToBr = buildMoveTable(false, 'edgeFRtoBR', N_FR_TO_BR);
  TABLES.corner6 = buildMoveTable(true, 'cornerURFtoDLF', N_CORNER_6);
  TABLES.edge6 = buildMoveTable(false, 'edgeURtoDF', N_EDGE_6);
  TABLES.edgeURtoUL = buildMoveTable(false, 'edgeURtoUL', N_EDGE_3);
  TABLES.edgeUBtoDF = buildMoveTable(false, 'edgeUBtoDF', N_EDGE_3);
  // Merge table: given the UR..UL edge coordinate (336 values, the 3-edge
  // coordinate packed with the slice choice) and the UB..DF coordinate, the
  // combined UR..DF coordinate, or -1 when the two disagree on a position.
  TABLES.merge = new Int32Array(336 * 336);
  const a = new Cube();
  const b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORDS.edgeURtoUL.set(a, x);
      COORDS.edgeUBtoDF.set(b, y);
      let clash = false;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) {
            clash = true;
            break;
          }
          b.ep[i] = a.ep[i];
        }
      }
      TABLES.merge[x * 336 + y] = clash ? -1 : COORDS.edgeURtoDF.get(b);
    }
  }
  const allMoves = Array.from({ length: 18 }, (_, m) => m);
  // Phase-1 pruning: (slice, twist) and (slice, flip). The slice part of the
  // FR..BR coordinate is its value divided by 24.
  TABLES.sliceTwist = buildPruningTable(N_SLICE * N_TWIST, allMoves, (i, m) => {
    const slice = i % N_SLICE;
    const twist = (i / N_SLICE) | 0;
    return TABLES.twist[twist * 18 + m] * N_SLICE + ((TABLES.frToBr[slice * 24 * 18 + m] / 24) | 0);
  });
  TABLES.sliceFlip = buildPruningTable(N_SLICE * N_FLIP, allMoves, (i, m) => {
    const slice = i % N_SLICE;
    const flip = (i / N_SLICE) | 0;
    return TABLES.flip[flip * 18 + m] * N_SLICE + ((TABLES.frToBr[slice * 24 * 18 + m] / 24) | 0);
  });
  // Phase-2 pruning: (slice permutation, corner coordinate, parity) and
  // (slice permutation, edge coordinate, parity), over phase-2 moves only.
  TABLES.sliceCornerParity = buildPruningTable(N_SLICE_PERM * N_CORNER_6 * 2, PHASE2_MOVES, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE_PERM;
    const c = (i / 2 / N_SLICE_PERM) | 0;
    return (TABLES.corner6[c * 18 + m] * N_SLICE_PERM + TABLES.frToBr[slice * 18 + m]) * 2 + PARITY_AFTER[parity][m];
  });
  TABLES.sliceEdgeParity = buildPruningTable(N_SLICE_PERM * N_EDGE_6 * 2, PHASE2_MOVES, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE_PERM;
    const c = (i / 2 / N_SLICE_PERM) | 0;
    return (TABLES.edge6[c * 18 + m] * N_SLICE_PERM + TABLES.frToBr[slice * 18 + m]) * 2 + PARITY_AFTER[parity][m];
  });
  TABLES.ready = true;
}

// ------------------------------------------------------------------ the search
// Two-phase search with a fixed node budget. Phase 1 is an iterative-deepening
// depth-first search over all 18 moves down to the G1 subgroup (all corners
// and edges oriented, slice edges in the slice). For each phase-1 endpoint,
// phase 2 searches inside the subgroup's 10 moves. The best (shortest)
// solution found within the node budget is kept; the search stops early only
// when the budget is spent or when every depth up to the best length has been
// exhausted. With firstOnly, it stops at the first solution found.
//
// Node counts are the determinism budget: every recursive call of either
// phase counts one node, and the search ends as soon as the count passes the
// limit, so the result depends only on the cube and the limit.

function solveCube(cube, { maxLength = 22, nodes = Infinity, firstOnly = false } = {}) {
  buildTables();
  const flip0 = COORDS.flip.get(cube);
  const twist0 = COORDS.twist.get(cube);
  const frToBr0 = COORDS.edgeFRtoBR.get(cube);
  const slice0 = (frToBr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const corner60 = COORDS.cornerURFtoDLF.get(cube);
  const edgeURtoUL0 = COORDS.edgeURtoUL.get(cube);
  const edgeUBtoDF0 = COORDS.edgeUBtoDF.get(cube);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;

  // Hoist the table references into locals: the search below touches them
  // tens of millions of times, and a property lookup per touch is measurable.
  const tTwist = TABLES.twist;
  const tFlip = TABLES.flip;
  const tFrToBr = TABLES.frToBr;
  const tCorner6 = TABLES.corner6;
  const tEdge6 = TABLES.edge6;
  const tEdgeURtoUL = TABLES.edgeURtoUL;
  const tEdgeUBtoDF = TABLES.edgeUBtoDF;
  const tMerge = TABLES.merge;
  const tSliceTwist = TABLES.sliceTwist;
  const tSliceFlip = TABLES.sliceFlip;
  const tSliceCorner = TABLES.sliceCornerParity;
  const tSliceEdge = TABLES.sliceEdgeParity;

  const distPhase1 = (flip, twist, slice) => {
    const a = tSliceFlip[N_SLICE * flip + slice];
    const b = tSliceTwist[N_SLICE * twist + slice];
    return a > b ? a : b;
  };
  const distPhase2 = (edge6, corner6, frToBr, parity) => {
    const a = tSliceEdge[(N_SLICE_PERM * edge6 + frToBr) * 2 + parity];
    const b = tSliceCorner[(N_SLICE_PERM * corner6 + frToBr) * 2 + parity];
    return a > b ? a : b;
  };

  function searchPhase2(depth, left, edge6, corner6, frToBr, parity, lastFace) {
    if (++spent > nodes) {
      stop = true;
      return false;
    }
    if (left === 0) return distPhase2(edge6, corner6, frToBr, parity) === 0;
    if (distPhase2(edge6, corner6, frToBr, parity) > left) return false;
    const next = NEXT_PHASE2[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (
        searchPhase2(
          depth + 1,
          left - 1,
          tEdge6[edge6 * 18 + m],
          tCorner6[corner6 * 18 + m],
          tFrToBr[frToBr * 18 + m],
          PARITY_AFTER[parity][m],
          (m / 3) | 0,
        )
      ) {
        return true;
      }
      if (stop) return false;
    }
    return false;
  }

  // Runs phase 2 from the phase-1 endpoint reached after d1 moves in path.
  function runPhase2(d1) {
    let corner6 = corner60;
    let frToBr = frToBr0;
    let parity = parity0;
    let edgeURtoUL = edgeURtoUL0;
    let edgeUBtoDF = edgeUBtoDF0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      corner6 = tCorner6[corner6 * 18 + m];
      frToBr = tFrToBr[frToBr * 18 + m];
      parity = PARITY_AFTER[parity][m];
      edgeURtoUL = tEdgeURtoUL[edgeURtoUL * 18 + m];
      edgeUBtoDF = tEdgeUBtoDF[edgeUBtoDF * 18 + m];
    }
    const edge6 = tMerge[edgeURtoUL * 336 + edgeUBtoDF];
    const lastFace = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const minPhase2 = distPhase2(edge6, corner6, frToBr, parity);
    for (let d2 = minPhase2; d1 + d2 < bestLen; d2++) {
      if (searchPhase2(d1, d2, edge6, corner6, frToBr, parity, lastFace)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (firstOnly) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function searchPhase1(depth, left, flip, twist, slice, lastFace) {
    if (++spent > nodes) {
      stop = true;
      return;
    }
    if (left === 0) {
      // In the subgroup: run phase 2, unless the phase-1 path already ends
      // in a phase-2 move, in which case the same combined solution is
      // reached from a shorter phase 1 and need not be tried here.
      if (distPhase1(flip, twist, slice) === 0 && (depth === 0 || !IS_PHASE2_MOVE[path[depth - 1]])) {
        runPhase2(depth);
      }
      return;
    }
    if (distPhase1(flip, twist, slice) > left) return;
    const next = NEXT_PHASE1[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      searchPhase1(
        depth + 1,
        left - 1,
        tFlip[flip * 18 + m],
        tTwist[twist * 18 + m],
        (tFrToBr[slice * 24 * 18 + m] / 24) | 0,
        (m / 3) | 0,
      );
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) {
    searchPhase1(0, d1, flip0, twist0, slice0, 6);
  }
  return { moves: best, nodes: Math.min(spent, nodes) };
}

// ------------------------------------------------------------------ orientations
// Whole-cube relabellings: which face plays the role of U in the search.
// The identity keeps U on top; the other two put F and R on top, so the
// phase-1 subgroup is a different set of moves and the search explores
// different solutions. A solution found in a relabelled frame maps back by
// the inverse relabelling of its faces.
//
// The relabelling is done on the facelet string: each sticker slot belongs
// to a corner or edge position, and under a relabelling a cubie moves to the
// position whose faces are the relabelled faces, carrying its sticker to the
// slot on the relabelled face.

const FACELET_SLOT = new Array(54);
for (let p = 0; p < 8; p++) {
  for (let n = 0; n < 3; n++) FACELET_SLOT[CORNER_SLOTS[p][n]] = { pos: p, n, corner: true };
}
for (let p = 0; p < 12; p++) {
  for (let n = 0; n < 2; n++) FACELET_SLOT[EDGE_SLOTS[p][n]] = { pos: p, n, corner: false };
}

function cubiePositionAfter(pos, rho, isCorner) {
  const colors = isCorner ? CORNER_COLORS[pos] : EDGE_COLORS[pos];
  const relabelled = [...colors].map((c) => rho[c]).sort().join('');
  const list = isCorner ? CORNER_COLORS : EDGE_COLORS;
  return list.findIndex((c) => [...c].sort().join('') === relabelled);
}

function relabelFacelets(facelets, rho) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) {
    const slot = FACELET_SLOT[i];
    if (!slot) {
      // Centre of a face: it moves to the centre of the relabelled face.
      const face = FACES[(i / 9) | 0];
      out[9 * FACE_INDEX[rho[face]] + 4] = rho[facelets[i]];
      continue;
    }
    const oldFace = (slot.corner ? CORNER_COLORS : EDGE_COLORS)[slot.pos][slot.n];
    const newFace = rho[oldFace];
    const newPos = cubiePositionAfter(slot.pos, rho, slot.corner);
    const list = slot.corner ? CORNER_COLORS : EDGE_COLORS;
    const newN = list[newPos].indexOf(newFace);
    const newIndex = (slot.corner ? CORNER_SLOTS : EDGE_SLOTS)[newPos][newN];
    out[newIndex] = rho[facelets[i]];
  }
  return out.join('');
}

// Relabellings to try, with the node budget for each: the identity search
// gets the largest budget, the two rotated frames a smaller one each.
const ORIENTATIONS = [
  { rho: { U: 'U', R: 'R', F: 'F', D: 'D', L: 'L', B: 'B' }, nodes: 18000000 },
  { rho: { U: 'F', F: 'D', D: 'B', B: 'U', R: 'R', L: 'L' }, nodes: 9000000 },
  { rho: { U: 'R', R: 'D', D: 'L', L: 'U', F: 'F', B: 'B' }, nodes: 9000000 },
];

function solveInAllOrientations(facelets) {
  const original = Cube.fromFacelets(facelets);
  let best = null;
  for (const { rho, nodes } of ORIENTATIONS) {
    const relabelled = relabelFacelets(facelets, rho);
    const cube = Cube.fromFacelets(relabelled);
    if (cube === null) continue;
    const found = solveCube(cube, { maxLength: 22, nodes });
    if (found.moves === null) continue;
    // Map the moves back to the original frame: a turn of face f in the
    // relabelled frame is a turn of the face that relabels to f here.
    const inverse = {};
    for (const a of Object.keys(rho)) inverse[rho[a]] = a;
    const mapped = found.moves.map((m) => FACE_INDEX[inverse[FACES[(m / 3) | 0]]] * 3 + (m % 3));
    if (!original.clone().apply(mapped).isSolved()) continue; // never trust, verify
    if (best === null || mapped.length < best.length) best = mapped;
  }
  if (best === null) {
    // Fallback (never reached on any test cube): an unbounded first-solution
    // search on the identity orientation, so the cube still gets an answer.
    const found = solveCube(original, { maxLength: 22, firstOnly: true });
    if (found.moves !== null) best = found.moves;
  }
  return best ?? [];
}

// ------------------------------------------------------------------ driver
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildTables();
for (const id of readdirSync(INPUT_DIR).sort()) {
  const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const moves = solveInAllOrientations(facelets);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
