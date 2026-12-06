// rubiks-cube-solver-06-dec — an entry for make.fun's
// "Build the best Rubik's Cube solver, 6 December 2026" ($150).
//
// A two-phase (Kociemba) solver written from scratch in plain TypeScript:
// a cubie model of the 3x3x3, coordinates for corner/edge orientation, the
// UD slice and the two permutations, joint pruning tables generated at
// runtime by breadth-first search, and an IDA* search split in two phases.
// On top of the plain two-phase search it also tries the cube turned so a
// different axis becomes the phase-1 axis, and the inverse cube, keeping
// whichever variant finds the shortest total — the two-phase tree depends
// on the axis and on the direction, so the extra views find shorter
// solutions for the same node budget. The search is budgeted by nodes
// counted, never by the wall clock, so two runs on the same set write
// byte-identical answers.
//
// Usage: node main.ts, with MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR (default
// /input and /output). Reads <input>/<id>/cube.txt for i001..i010 and writes
// <output>/<id>/solution.txt, one move string per cube, half-turn metric.
//
// Node 22, standard library only, no install step, no network, no clock.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------
// The cube, in cubie form
// ---------------------------------------------------------------------------
//
// Faces, in Kociemba's order: U R F D L B. A move is a face number times 3
// plus a power: 0 a clockwise quarter turn, 1 a half turn, 2 a
// counter-clockwise quarter turn. So U is 0, U2 is 1, U' is 2, R is 3, and
// so on up to B' at 17. Corners sit URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB;
// edges sit UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR. A cube is four
// arrays: cp/co (where each corner is, how it is twisted) and ep/eo (where
// each edge is, whether it is flipped).

const FACES = 'URFDLB';
const OPPOSITE = [3, 4, 5, 0, 1, 2]; // U<->D, R<->L, F<->B

// The six clockwise quarter turns, as cubie permutations with orientation
// deltas. For a turn t, the corner now at position `to` is the one that was
// at position t.cp[to], twisted by t.co[to] (mod 3); the edge now at `to` is
// the one that was at t.ep[to], flipped by t.eo[to] (mod 2). These six
// tables are the geometry of the cube: turning a face cycles four corners
// and four edges, and twists or flips only the cubies a side-face turn
// carries between the up/down layer and the middle layer.
const TURNS = [
  // U: the four up corners cycle, the four up edges cycle, nothing twists.
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R: URF->DFR->DRB->UBR and back; UR->FR->DR->BR and back.
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F: UFL->URF->DFR->DLF and back; UF->FR->DF->FL and back.
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D: the four down corners cycle, the four down edges cycle.
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L: UFL->DLF->DBL->ULB and back; UL->FL->DL->BL and back.
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B: ULB->UBR->DRB->DBL and back; UB->BR->DB->BL and back.
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Where each cubie's facelets sit in the 54-letter facelet string (faces in
// U, R, F, D, L, B order, nine facelets each, read row by row). The first
// facelet of a corner triple is always its U or D facelet.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** The solved cube. */
function solvedCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

/** A copy of a cube state. */
function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

/** True when every cubie is home and oriented. */
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

/** Applies one clockwise quarter turn of face f to the state, in place. */
function quarterTurn(c, f) {
  const t = TURNS[f];
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = c.cp[t.cp[to]];
    co[to] = (c.co[t.cp[to]] + t.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = c.ep[t.ep[to]];
    eo[to] = c.eo[t.ep[to]] ^ t.eo[to];
  }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

/** Applies move m (face * 3 + power) to the state, in place. */
function applyMove(c, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarterTurn(c, face);
}

/** Applies a list of moves to the state, in place. */
function applyMoves(c, moves) {
  for (const m of moves) applyMove(c, m);
}

/** The inverse of move m: a quarter turn inverts to a counter-quarter, and a half turn is its own inverse. */
function inverseMove(m) {
  const face = (m / 3) | 0;
  const p = m % 3;
  return face * 3 + (p === 0 ? 2 : p === 1 ? 1 : 0);
}

/** The move list that undoes `moves`: reversed, each move inverted. */
function inverseMoves(moves) {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) out[i] = inverseMove(moves[moves.length - 1 - i]);
  return out;
}

/** The name of move m: U, U2, U', R, ... */
function moveName(m) {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

/** Parses a move string such as "U R2 F'" into move numbers. */
function parseMoves(text) {
  const out = [];
  for (const tok of text.trim().split(/\s+/)) {
    if (!tok) continue;
    const f = FACES.indexOf(tok[0]);
    if (f < 0) return null;
    if (tok.length === 1) out.push(f * 3);
    else if (tok === tok[0] + '2') out.push(f * 3 + 1);
    else if (tok === tok[0] + "'") out.push(f * 3 + 2);
    else return null;
  }
  return out;
}

/** The facelet string of a cube state, Kociemba's order. */
function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

/**
 * The cube a 54-letter facelet string names, or null when no cube can wear
 * it. A corner is found by its U/D facelet: the orientation is where that
 * facelet sits in the corner's triple, and the cubie is the one whose three
 * colours, read cyclically from there, match. An edge is found by its two
 * colours in order (flipped when they come reversed). The centres must agree
 * with their faces, every cubie must appear once, and the string must round
 * trip through toFacelets.
 */
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_FACELET[i][ori]];
    const b = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const d = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === d);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

/**
 * The inverse of a cube state: the state that undoes it. The cubie now at
 * position i came from cp[i], so the inverse puts cubie i back at position
 * cp[i], untwisting it by the same amount the other way; edges the same,
 * with the flip carried along unchanged.
 */
function inverseCube(c) {
  const out = solvedCube();
  for (let i = 0; i < 8; i++) {
    out.cp[c.cp[i]] = i;
    out.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    out.ep[c.ep[i]] = i;
    out.eo[c.ep[i]] = c.eo[i];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Coordinates: small numbers that summarise a cube, with move tables
// ---------------------------------------------------------------------------
//
// The search never moves whole cubes: it moves coordinates. Six of them:
//
//   twist     corner orientation, 0..2186  (3^7, the last corner follows)
//   flip      edge orientation,   0..2047  (2^11, the last edge follows)
//   slice     where the four UD-slice edges sit, 0..494 (choose 12, 4)
//   cornerPerm corner permutation, 0..40319 (8!)
//   edgePerm   the eight U/D edges among their slots, 0..40319 (8!)
//   slicePerm  the four slice edges among their slots, 0..23 (4!)
//
// The first three say whether the cube is in G1 (all zero). The last three
// say, inside G1, whether it is solved (all zero). Every move table below is
// built at startup by decoding a coordinate, turning a real cubie state, and
// encoding the result again; every pruning table is a breadth-first search
// from zero over the matching move set, so each entry is the exact minimum
// number of moves still needed in that one coordinate pair — an admissible
// lower bound the search can prune on.

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

/** Binomial coefficient, small n only; C(n, k) is 0 when n < k or k < 0. */
function choose(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

/** Corner orientation as an index: co[0..6] in base 3. */
function twistIndex(co) {
  let idx = 0;
  for (let i = 0; i < 7; i++) idx = idx * 3 + co[i];
  return idx;
}

/** The corner orientations of a twist index (the eighth follows from the twist sum). */
function twistOrientations(idx) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = idx % 3;
    sum += co[i];
    idx = (idx / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}

/** Edge orientation as an index: eo[0..10] in base 2. */
function flipIndex(eo) {
  let idx = 0;
  for (let i = 0; i < 11; i++) idx = idx * 2 + eo[i];
  return idx;
}

/** The edge orientations of a flip index (the twelfth follows from the flip sum). */
function flipOrientations(idx) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = idx % 2;
    sum += eo[i];
    idx = (idx / 2) | 0;
  }
  eo[11] = sum % 2;
  return eo;
}

/**
 * The slice coordinate: the four slots holding the slice edges (FR, FL, BL,
 * BR — edge numbers 8..11), ranked colexicographically and flipped, so the
 * solved combination {8, 9, 10, 11} is 0 and {0, 1, 2, 3} is 494.
 */
function sliceIndex(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  const rank = choose(pos[0], 1) + choose(pos[1], 2) + choose(pos[2], 3) + choose(pos[3], 4);
  return 494 - rank;
}

/** The edge permutation of a slice index: slice edges on the ranked slots, the rest home. */
function sliceEdges(idx) {
  const pos = new Array(4);
  let rest = 494 - idx;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (choose(p + 1, k) <= rest) p++;
    pos[k - 1] = p;
    rest -= choose(p, k);
  }
  const ep = new Array(12);
  let nextUd = 0;
  for (let i = 0; i < 12; i++) {
    const at = pos.indexOf(i);
    ep[i] = at >= 0 ? 8 + at : nextUd++;
  }
  return ep;
}

/** A permutation of 0..n-1 as a factorial (Lehmer) index. */
function permIndex(p) {
  const n = p.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}

/** The permutation of 0..n-1 a factorial index names. */
function permFromIndex(idx, n) {
  const pool = [];
  for (let i = 0; i < n; i++) pool.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    p[i] = pool.splice(q, 1)[0];
  }
  return p;
}

/** Corner permutation as an index (0..40319). */
function cornerPermIndex(cp) {
  return permIndex(cp);
}

/** The eight U/D edges (numbers 0..7) among their eight slots, as an index. */
function edgePermIndex(ep) {
  return permIndex(ep.slice(0, 8));
}

/** The four slice edges among their four slots, as an index (0..23). */
function slicePermIndex(ep) {
  return permIndex(ep.slice(8, 12).map((e) => e - 8));
}

// Move tables, built once at startup. Each is laid out [coordinate * 18 + move].
let twistMove, flipMove, sliceMove, cornerPermMove, edgePermMove, slicePermMove;
// Joint pruning tables: the exact distance to zero of TWO coordinates at
// once. Fixing twist and slice together takes more moves than fixing either
// alone, so a joint distance is a far tighter lower bound than the best of
// two single distances — and a tight bound is what keeps the search trees
// small. Phase 1 pairs the slice with the twist, with the flip, and the
// twist with the flip; phase 2 pairs each permutation with the slice
// permutation.
let sliceTwistPrune, sliceFlipPrune, twistFlipPrune, cpSlicePrune, epSlicePrune;

/** The quarter turn of face f applied to a corner-orientation array. */
function turnCornerOrientations(co, f) {
  const t = TURNS[f];
  const out = new Array(8);
  for (let to = 0; to < 8; to++) out[to] = (co[t.cp[to]] + t.co[to]) % 3;
  return out;
}

/** The quarter turn of face f applied to an edge-orientation array. */
function turnEdgeOrientations(eo, f) {
  const t = TURNS[f];
  const out = new Array(12);
  for (let to = 0; to < 12; to++) out[to] = eo[t.ep[to]] ^ t.eo[to];
  return out;
}

/** The quarter turn of face f applied to an edge-permutation array. */
function turnEdgePermutation(ep, f) {
  const t = TURNS[f];
  const out = new Array(12);
  for (let to = 0; to < 12; to++) out[to] = ep[t.ep[to]];
  return out;
}

/** The quarter turn of face f applied to a corner-permutation array. */
function turnCornerPermutation(cp, f) {
  const t = TURNS[f];
  const out = new Array(8);
  for (let to = 0; to < 8; to++) out[to] = cp[t.cp[to]];
  return out;
}

/** The ten moves allowed inside G1: quarter/half turns of U and D, half turns of R, L, F and B. */
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

/** Builds every move table by decoding, turning and encoding again. */
function buildMoveTables() {
  twistMove = new Int32Array(2187 * 18);
  for (let idx = 0; idx < 2187; idx++) {
    for (let f = 0; f < 6; f++) {
      // Fresh from this coordinate for every face: three quarter turns of
      // one face are a counter-quarter, not the identity.
      let co = twistOrientations(idx);
      for (let p = 0; p < 3; p++) {
        co = turnCornerOrientations(co, f);
        twistMove[idx * 18 + f * 3 + p] = twistIndex(co);
      }
    }
  }
  flipMove = new Int32Array(2048 * 18);
  for (let idx = 0; idx < 2048; idx++) {
    for (let f = 0; f < 6; f++) {
      let eo = flipOrientations(idx);
      for (let p = 0; p < 3; p++) {
        eo = turnEdgeOrientations(eo, f);
        flipMove[idx * 18 + f * 3 + p] = flipIndex(eo);
      }
    }
  }
  sliceMove = new Int32Array(495 * 18);
  for (let idx = 0; idx < 495; idx++) {
    for (let f = 0; f < 6; f++) {
      let ep = sliceEdges(idx);
      for (let p = 0; p < 3; p++) {
        ep = turnEdgePermutation(ep, f);
        sliceMove[idx * 18 + f * 3 + p] = sliceIndex(ep);
      }
    }
  }
  cornerPermMove = new Int32Array(40320 * 18);
  for (let idx = 0; idx < 40320; idx++) {
    for (let f = 0; f < 6; f++) {
      let cp = permFromIndex(idx, 8);
      for (let p = 0; p < 3; p++) {
        cp = turnCornerPermutation(cp, f);
        cornerPermMove[idx * 18 + f * 3 + p] = permIndex(cp);
      }
    }
  }
  // The edge-permutation tables only ever answer phase-2 moves: those never
  // carry a slice edge out of its slice, so the eight U/D edges stay among
  // their slots and the four slice edges among theirs, and both coordinates
  // stay meaningful.
  edgePermMove = new Int32Array(40320 * 18);
  slicePermMove = new Int32Array(24 * 18);
  for (let idx = 0; idx < 40320; idx++) {
    const perm = permFromIndex(idx, 8);
    const ep = perm.concat([8, 9, 10, 11]);
    for (const m of PHASE2_MOVES) {
      let cur = ep;
      for (let k = 0; k < (m % 3) + 1; k++) cur = turnEdgePermutation(cur, (m / 3) | 0);
      edgePermMove[idx * 18 + m] = edgePermIndex(cur);
    }
  }
  // The slice-permutation table is only 24 states; build it directly.
  for (let idx = 0; idx < 24; idx++) {
    const perm = permFromIndex(idx, 4).map((e) => e + 8);
    const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(perm);
    for (const m of PHASE2_MOVES) {
      let cur = ep;
      for (let k = 0; k < (m % 3) + 1; k++) cur = turnEdgePermutation(cur, (m / 3) | 0);
      slicePermMove[idx * 18 + m] = slicePermIndex(cur);
    }
  }
}

/**
 * Breadth-first distances from (0, 0) over a PAIR of coordinates: states
 * are numbered a * sizeB + b, and a move updates both coordinates through
 * their move tables. `moves` is the move set allowed (all 18 for phase 1,
 * the ten G1 moves for phase 2). Each entry is the exact minimum number of
 * moves that pair still needs — an admissible lower bound the search prunes
 * on, and a much tighter one than either coordinate's distance alone.
 */
function buildJointPruning(sizeA, sizeB, tableA, tableB, moves) {
  const size = sizeA * sizeB;
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / sizeB) | 0;
    const b = s - a * sizeB;
    const d = dist[s] + 1;
    for (let m = 0; m < moves.length; m++) {
      const mv = moves[m];
      const ns = tableA[a * 18 + mv] * sizeB + tableB[b * 18 + mv];
      if (dist[ns] < 0) {
        dist[ns] = d;
        queue[tail++] = ns;
      }
    }
  }
  return dist;
}

/** Builds every joint pruning table. */
function buildPruningTables() {
  const allMoves = [];
  for (let m = 0; m < 18; m++) allMoves.push(m);
  sliceTwistPrune = buildJointPruning(495, 2187, sliceMove, twistMove, allMoves);
  sliceFlipPrune = buildJointPruning(495, 2048, sliceMove, flipMove, allMoves);
  twistFlipPrune = buildJointPruning(2187, 2048, twistMove, flipMove, allMoves);
  cpSlicePrune = buildJointPruning(40320, 24, cornerPermMove, slicePermMove, PHASE2_MOVES);
  epSlicePrune = buildJointPruning(40320, 24, edgePermMove, slicePermMove, PHASE2_MOVES);
}

/** A lower bound on the moves still needed to reach G1. */
function phase1Lower(twist, flip, slice) {
  const a = sliceTwistPrune[slice * 2187 + twist];
  const b = sliceFlipPrune[slice * 2048 + flip];
  const c = twistFlipPrune[twist * 2048 + flip];
  let m = a;
  if (b > m) m = b;
  if (c > m) m = c;
  return m;
}

/** A lower bound on the phase-2 moves still needed to solve a G1 state. */
function phase2Lower(cp, ep8, sp) {
  const a = cpSlicePrune[cp * 24 + sp];
  const b = epSlicePrune[ep8 * 24 + sp];
  return a > b ? a : b;
}

// ---------------------------------------------------------------------------
// Whole-cube rotations: other axes for the phase-1 search
// ---------------------------------------------------------------------------
//
// The two-phase search is defined against the UD axis: phase 1 orients
// everything and puts the slice edges in the UD slice. Turning the whole
// cube so another axis becomes UD gives the same search a different
// subgroup G1, and a different tree — a cube whose shortest two-phase
// solution against UD is 21 moves may have an 18-move one against RL. So
// the solver tries three axes (UD, RL, FB) and keeps the shortest total.
//
// A rotation is a 3x3 matrix over the cube's coordinates. Every facelet
// has a 3D position (its face's outward normal plus its row/column offset
// inside the face); the matrix sends each position to another, which gives
// both the facelet permutation of the rotated string and, through the face
// normals, the face a move of the rotated cube answers to in the original
// cube. A clockwise turn stays clockwise under a proper rotation, so the
// power of a move is carried over unchanged.

const FACE_NORMALS = [
  [0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1],
];

/**
 * The 3D position of facelet i. A facelet sits at 3 * (its face's outward
 * normal) + 2 * (its row offset) * (its face's row direction) + 2 * (its
 * column offset) * (its face's column direction): the factor 3 on the
 * normal keeps facelets of neighbouring faces apart (the U face's front
 * row and the F face's top row are different stickers of the same corner,
 * and must not share a position).
 */
function faceletCoord(i) {
  const face = (i / 9) | 0;
  const r = (((i % 9) / 3) | 0);
  const c = i % 3;
  switch (face) {
    case 0: return [2 * (c - 1), 3, 2 * (r - 1)]; // U: row 0 at the B side, col 0 at the L side
    case 1: return [3, -2 * (r - 1), -2 * (c - 1)]; // R: row 0 up, col 0 at the F side
    case 2: return [2 * (c - 1), -2 * (r - 1), 3]; // F: row 0 up, col 0 at the L side
    case 3: return [2 * (c - 1), -3, -2 * (r - 1)]; // D: row 0 at the F side, col 0 at the L side
    case 4: return [-3, -2 * (r - 1), 2 * (c - 1)]; // L: row 0 up, col 0 at the B side
    case 5: return [-2 * (c - 1), -2 * (r - 1), -3]; // B: row 0 up, col 0 at the R side
    default: return [0, 0, 0];
  }
}

// Rotations tried, besides the identity (UD axis): R becomes U, and F
// becomes U. Each entry carries the matrix and its inverse as functions.
const ROTATIONS = [
  {
    name: 'RL',
    map: (x, y, z) => [-y, x, z],
    inv: (x, y, z) => [y, -x, z],
    perm: null,
    faceMap: null,
    faceImage: null,
  },
  {
    name: 'FB',
    map: (x, y, z) => [x, z, -y],
    inv: (x, y, z) => [x, -z, y],
    perm: null,
    faceMap: null,
    faceImage: null,
  },
];

/** Builds each rotation's facelet permutation, face map and cubie-position maps. */
function buildRotations() {
  const byCoord = new Map();
  for (let i = 0; i < 54; i++) byCoord.set(faceletCoord(i).join(','), i);
  const byNormal = new Map();
  for (let f = 0; f < 6; f++) byNormal.set(FACE_NORMALS[f].join(','), f);
  for (const rot of ROTATIONS) {
    const perm = new Array(54);
    for (let i = 0; i < 54; i++) {
      const [x, y, z] = faceletCoord(i);
      const [nx, ny, nz] = rot.map(x, y, z);
      perm[i] = byCoord.get([nx, ny, nz].join(','));
    }
    rot.perm = perm;
    // faceImage[f]: the face f's normal is sent to (the face f moves to).
    const faceImage = new Array(6);
    for (let f = 0; f < 6; f++) {
      const [x, y, z] = FACE_NORMALS[f];
      const [nx, ny, nz] = rot.map(x, y, z);
      faceImage[f] = byNormal.get([nx, ny, nz].join(','));
    }
    rot.faceImage = faceImage;
    // A move on face f of the rotated cube is a move on the original face
    // whose normal the rotation sends to f's normal: the face with normal
    // inv(f's normal). This is the inverse of faceImage.
    const faceMap = new Array(6);
    for (let f = 0; f < 6; f++) {
      const [x, y, z] = FACE_NORMALS[f];
      const [nx, ny, nz] = rot.inv(x, y, z);
      faceMap[f] = byNormal.get([nx, ny, nz].join(','));
    }
    rot.faceMap = faceMap;
  }
}

/** The facelet string of the cube turned by rotation `rot`. */
function rotateFacelets(s, rot) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[rot.perm[i]] = s[i];
  return out.join('');
}

/**
 * The cube turned by rotation `rot`, as a cubie state: the same scramble
 * seen from a rotated frame, R S R^-1. Turning the whole cube permutes the
 * facelet string, which moves the centres too, so the letters are then
 * relabelled through the rotation's face map — a letter naming face X
 * becomes the face X moves to — which puts the right letter back on every
 * centre and leaves a valid fixed-centre string for fromFacelets.
 */
function rotateCube(c, rot) {
  const turned = rotateFacelets(toFacelets(c), rot);
  const relabelled = turned.split('').map((ch) => FACES[rot.faceImage[FACES.indexOf(ch)]]).join('');
  return fromFacelets(relabelled);
}

/** A move of the rotated cube, named in the original cube's faces. */
function unrotateMove(m, rot) {
  return rot.faceMap[(m / 3) | 0] * 3 + (m % 3);
}

// ---------------------------------------------------------------------------
// The search: two-phase IDA*, budgeted by nodes
// ---------------------------------------------------------------------------
//
// Phase 1 walks all 18 moves, pruned by the best of the twist, flip and
// slice tables, and stops at a fixed depth; every state it reaches in G1 is
// handed to phase 2, which walks the ten G1 moves, pruned by the best of the
// corner-permutation, edge-permutation and slice-permutation tables. The
// first solution found is at most 22 moves; every phase-1 state after that
// is only tried against a strictly shorter total, so the best solution only
// ever improves. Two move-sequence rules keep the tree free of sequences no
// shortest solution can hold: never turn the same face twice in a row, and
// never turn a face, its opposite, and the first face again (opposite faces
// commute, so A B A^p is A^(p+1) B — one move shorter).
//
// The whole search counts nodes: one counter shared by both phases and all
// ten cubes, with a per-cube cap and a small reserve for a guaranteed
// fallback. Nothing reads the clock, so the run is reproducible.

// How short a solution must be for the variant loop to stop early.
const STOP_LEN = 17;
// Node budget: how much search a cube may spend, and how much the whole
// set may spend. Tuned so ten cubes finish far inside the 60-second wall.
const NODES_PER_CUBE = 12000000;
const NODES_TOTAL = 100000000;
const FALLBACK_NODES = 1000000;
// One phase-2 finish may spend at most this many nodes: a prefix whose
// shortest finish is deep is worth less than the next prefix, so cut it
// off instead of letting it eat the cube's budget.
const PHASE2_CALL_CAP = 200000;
// The first solution a variant looks for is at most this long.
const FIRST_TOTAL_CAP = 22;

let nodesUsed = 0; // nodes spent so far, across all cubes
let searchEnd = 0; // node count at which the current search must stop
let budgetHit = false; // set when a search runs out of nodes
let phase2CallEnd = 0; // node count at which the current phase-2 call must stop
let phase2CallHit = false; // set when a phase-2 call runs out of its own cap
let bestMoves = null; // best solution found for the current variant
let bestLen = Infinity; // its length
// G1 states already finished (or attempted) for this variant, keyed by their
// three phase-2 coordinates: the same state reached by a longer prefix can
// never beat the shorter one, so it is tried once only.
let seenG1 = new Set();

/** The variants tried for each cube, in order, with their share of the cube's node budget. */
const VARIANTS = [
  { rot: -1, inv: false, frac: 0.40 }, // UD axis, as given
  { rot: -1, inv: true, frac: 0.20 }, // UD axis, inverse cube
  { rot: 0, inv: false, frac: 0.15 }, // RL axis, as given
  { rot: 0, inv: true, frac: 0.10 }, // RL axis, inverse cube
  { rot: 1, inv: false, frac: 0.10 }, // FB axis, as given
  { rot: 1, inv: true, frac: 0.05 }, // FB axis, inverse cube
];

// Scratch array for applying a move to an edge permutation in place.
const epScratch = new Array(12);
/** Applies move m to an edge-permutation array, in place. */
function applyEdgeMove(ep, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) {
    for (let i = 0; i < 12; i++) epScratch[i] = ep[i];
    const t = TURNS[face];
    for (let to = 0; to < 12; to++) ep[to] = epScratch[t.ep[to]];
  }
}

/**
 * Phase 2: depth-first search from a G1 state, at most maxDepth moves, for
 * the first sequence that solves the cube. Returns true when the path it
 * was given now solves it (the moves are in `path`).
 */
function phase2Search(depth, maxDepth, cp, ep8, sp, prevFace, prevPrevFace, path) {
  nodesUsed++;
  if (nodesUsed > searchEnd) {
    budgetHit = true;
    return false;
  }
  if (nodesUsed > phase2CallEnd) {
    phase2CallHit = true;
    return false;
  }
  if (cp === 0 && ep8 === 0 && sp === 0) return true;
  if (depth === maxDepth) return false;
  const rest = maxDepth - depth;
  if (phase2Lower(cp, ep8, sp) > rest) return false;
  for (let k = 0; k < PHASE2_MOVES.length; k++) {
    const m = PHASE2_MOVES[k];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (face === OPPOSITE[prevFace] && prevPrevFace === face) continue;
    path.push(m);
    if (phase2Search(depth + 1, maxDepth, cornerPermMove[cp * 18 + m],
        edgePermMove[ep8 * 18 + m], slicePermMove[sp * 18 + m], face, prevFace, path)) {
      return true;
    }
    path.pop();
    if (budgetHit) return false;
  }
  return false;
}

/**
 * Phase 2 by iterative deepening: tries maxDepth from the pruning lower
 * bound up to `limit`, so the first solution found is the shortest this
 * G1 state allows. A single deep-first search with a large limit would
 * wander a huge tree and return a needlessly long finish; deepening costs
 * little extra, since each level dominates the ones below it. Returns the
 * move list, or null when no finish within `limit` exists (or the node
 * budget ran out).
 */
function phase2Deepen(cp, ep8, sp, limit, callCap = PHASE2_CALL_CAP) {
  const lower = phase2Lower(cp, ep8, sp);
  if (lower > limit) return null;
  phase2CallEnd = nodesUsed + callCap;
  phase2CallHit = false;
  for (let d = lower; d <= limit; d++) {
    const path = [];
    if (phase2Search(0, d, cp, ep8, sp, -1, -1, path)) return path;
    if (budgetHit || phase2CallHit) return null;
  }
  return null;
}

/**
 * Tries to finish a phase-1 prefix: the cube is in G1, its corner
 * permutation is cp and its edges are ep. Only a total shorter than the
 * best so far (or at most totalCap when nothing is found yet) is accepted.
 */
function tryPhase2(path1, d1, cp, ep, totalCap) {
  const limit = (bestLen === Infinity ? totalCap : bestLen - 1) - d1;
  if (limit < 0) return;
  const ep8 = edgePermIndex(ep);
  const sp = slicePermIndex(ep);
  if (d1 + phase2Lower(cp, ep8, sp) >= bestLen) return;
  const key = (cp * 40320 + ep8) * 24 + sp;
  if (seenG1.has(key)) return;
  seenG1.add(key);
  const path2 = phase2Deepen(cp, ep8, sp, limit);
  if (path2 !== null) {
    bestMoves = path1.concat(path2);
    bestLen = d1 + path2.length;
  }
}

/**
 * Phase 1: one depth-first walk to maxDepth, pruned by the three phase-1
 * tables. Every G1 state it passes — at any depth, not only at the bottom —
 * is handed to phase 2: a G1 state reached early is a shorter prefix, and a
 * single walk that checks every node visits far more prefixes per node than
 * a fresh enumeration per depth. The edge permutation is carried along (in
 * place, undone on backtrack) so phase 2's coordinates can be read off it.
 * The walk stops when the node budget runs out or the best total is good
 * enough that no shorter answer can hide below it.
 */
function phase1Search(depth, maxDepth, twist, flip, slice, cp, ep, prevFace, prevPrevFace, path, totalCap) {
  nodesUsed++;
  if (nodesUsed > searchEnd) {
    budgetHit = true;
    return;
  }
  if (twist === 0 && flip === 0 && slice === 0) {
    // In G1: try to finish from here, then keep walking deeper — a longer
    // prefix to another G1 state can still give a shorter total.
    tryPhase2(path, depth, cp, ep, totalCap);
    if (budgetHit || bestLen <= STOP_LEN) return;
  }
  if (depth === maxDepth) return;
  const rest = maxDepth - depth;
  if (phase1Lower(twist, flip, slice) > rest) return;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (face === OPPOSITE[prevFace] && prevPrevFace === face) continue;
    applyEdgeMove(ep, m);
    path.push(m);
    phase1Search(depth + 1, maxDepth,
      twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m],
      cornerPermMove[cp * 18 + m], ep, face, prevFace, path, totalCap);
    path.pop();
    applyEdgeMove(ep, inverseMove(m));
    if (budgetHit || bestLen <= STOP_LEN) return;
  }
}

/**
 * Solves one variant of a cube (one axis, one direction) with at most
 * `nodeBudget` nodes of search. Phase 1 walks with iterative deepening — a
 * walk capped at depth dmax, then dmax + 1, and so on to 12 — and tries to
 * finish every G1 state it passes, first for any solution up to 22 moves,
 * then only for strictly shorter ones. `initialBest` seeds the best length
 * an earlier variant already found, so this variant only spends phase-2
 * calls on finishes that could beat it. Returns the move list in the
 * variant's own frame, or null when the budget ran out before any solution
 * (or no improvement on the seed).
 */
function solveVariant(cube, nodeBudget, initialBest = Infinity) {
  if (isSolved(cube)) return [];
  const twist = twistIndex(cube.co);
  const flip = flipIndex(cube.eo);
  const slice = sliceIndex(cube.ep);
  const cp = cornerPermIndex(cube.cp);
  const lower1 = phase1Lower(twist, flip, slice);
  bestMoves = null;
  bestLen = initialBest;
  budgetHit = false;
  seenG1 = new Set();
  searchEnd = nodesUsed + nodeBudget;
  // Phase 1 deepens from its lower bound to 12; each capped walk meets the
  // G1 states at its depths early, and the depth-12 walk still finds the
  // prefixes that improve on 22.
  for (let dmax = lower1; dmax <= 12; dmax++) {
    phase1Search(0, dmax, twist, flip, slice, cp, cube.ep.slice(), -1, -1, [], FIRST_TOTAL_CAP);
    if (budgetHit || bestLen <= STOP_LEN) break;
  }
  return bestMoves;
}

/**
 * The guaranteed fallback: walk straight to the first G1 state (no phase-2
 * calls on the way), then finish it with phase 2 at limit 18. Phase 1
 * always reaches G1 within 12 moves and phase 2 always finishes within 18,
 * so this answers any cube the main walk left unsolved.
 */
function fallbackSolve(cube) {
  const twist = twistIndex(cube.co);
  const flip = flipIndex(cube.eo);
  const slice = sliceIndex(cube.ep);
  const cp = cornerPermIndex(cube.cp);
  const found = { path: null, cp: 0, ep: null };
  const walk = (depth, tw, fl, sl, cpIdx, ep, prevFace, prevPrevFace, path) => {
    nodesUsed++;
    if (nodesUsed > searchEnd) {
      budgetHit = true;
      return false;
    }
    if (tw === 0 && fl === 0 && sl === 0) {
      found.path = path.slice();
      found.cp = cpIdx;
      found.ep = ep.slice();
      return true;
    }
    if (depth === 12) return false;
    const rest = 12 - depth;
    if (phase1Lower(tw, fl, sl) > rest) return false;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (face === prevFace) continue;
      if (face === OPPOSITE[prevFace] && prevPrevFace === face) continue;
      applyEdgeMove(ep, m);
      path.push(m);
      if (walk(depth + 1, twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m],
          cornerPermMove[cpIdx * 18 + m], ep, face, prevFace, path)) return true;
      path.pop();
      applyEdgeMove(ep, inverseMove(m));
      if (budgetHit) return false;
    }
    return false;
  };
  budgetHit = false;
  if (!walk(0, twist, flip, slice, cp, cube.ep.slice(), -1, -1, [])) return null;
  budgetHit = false;
  // A generous cap here: the fallback must finish, and inside G1 a finish
  // within 18 moves always exists.
  const path2 = phase2Deepen(found.cp, edgePermIndex(found.ep), slicePermIndex(found.ep), 18, 2000000);
  if (path2 === null) return null;
  return found.path.concat(path2);
}

/** True when replaying `moves` on a copy of `cube` leaves it solved. */
function verifySolution(cube, moves) {
  const c = cloneCube(cube);
  for (const m of moves) applyMove(c, m);
  return isSolved(c);
}

/** The variant's view of a cube: turned to the variant's axis, then inverted when the variant says so. */
function transformCube(cube, variant) {
  let c = cube;
  if (variant.rot >= 0) c = rotateCube(c, ROTATIONS[variant.rot]);
  if (variant.inv) c = inverseCube(c);
  return c;
}

/** A solution in the variant's frame, named back in the original cube's frame. */
function untransformMoves(moves, variant) {
  let m = moves;
  if (variant.inv) m = inverseMoves(m);
  if (variant.rot >= 0) m = m.map((mv) => unrotateMove(mv, ROTATIONS[variant.rot]));
  return m;
}

/**
 * Solves one cube with at most `nodeBudget` nodes of search, trying the
 * variants in order and keeping the shortest solution any of them finds.
 * Stops early once a solution of STOP_LEN moves or fewer is found. When
 * no variant found anything — only when the node budget ran out — a
 * fallback pass still answers it. Returns the move list, or null when
 * even the fallback found nothing.
 */
function solveCube(cube, nodeBudget) {
  if (isSolved(cube)) return [];
  const startNodes = nodesUsed;
  let best = null;
  let bestL = Infinity;
  for (const variant of VARIANTS) {
    if (bestL <= STOP_LEN) break;
    const spent = nodesUsed - startNodes;
    const remaining = nodeBudget - spent;
    if (remaining <= 0) break;
    const slice = Math.min(Math.floor(nodeBudget * variant.frac), remaining);
    const view = transformCube(cube, variant);
    const found = solveVariant(view, slice, bestL);
    if (found !== null) {
      const back = untransformMoves(found, variant);
      if (verifySolution(cube, back) && back.length < bestL) {
        best = back;
        bestL = back.length;
      }
    }
  }
  if (best === null) {
    searchEnd = nodesUsed + FALLBACK_NODES;
    budgetHit = false;
    const fallback = fallbackSolve(cube);
    if (fallback !== null && verifySolution(cube, fallback)) {
      best = fallback;
      bestL = fallback.length;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

function main() {
  buildMoveTables();
  buildPruningTables();
  buildRotations();
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const totalEnd = NODES_TOTAL;
  for (const id of readdirSync(inputDir).sort()) {
    let text;
    try {
      text = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8');
    } catch {
      continue;
    }
    const cube = fromFacelets(text.trim());
    let moves = null;
    if (cube !== null) {
      // Each cube gets its own allowance, and never less than a small
      // emergency budget, so a cube late in the set still gets answered;
      // a cube that finishes early leaves its nodes for the cubes after it.
      const allowance = Math.min(NODES_PER_CUBE, Math.max(200000, totalEnd - nodesUsed));
      moves = solveCube(cube, allowance);
      if (moves !== null && !verifySolution(cube, moves)) {
        console.error(`${id}: WARNING solution did not verify on replay (${moves.length} moves)`);
      }
    }
    const line = moves === null ? '' : moves.map(moveName).join(' ');
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), line + '\n');
    console.error(`${id}: ${moves === null ? 'no solution' : moves.length + ' moves'} (${nodesUsed} nodes used)`);
  }
}

// Run the driver only when this file is the program being run, so tests can
// import the model and the solver without solving a set.
const invokedAsScript = process.argv[1] === fileURLToPath(import.meta.url);
if (invokedAsScript) main();

export {
  solvedCube, cloneCube, isSolved, applyMove, applyMoves, inverseMove, inverseMoves,
  moveName, parseMoves, toFacelets, fromFacelets, inverseCube,
  twistIndex, flipIndex, sliceIndex,
  cornerPermIndex, edgePermIndex, slicePermIndex,
  twistOrientations, flipOrientations, sliceEdges, permFromIndex, permIndex,
  twistMove, flipMove, sliceMove, cornerPermMove, edgePermMove, slicePermMove,
  buildMoveTables, buildPruningTables, buildRotations,
  rotateFacelets, rotateCube, unrotateMove, ROTATIONS,
  solveCube, solveVariant, verifySolution, phase1Lower, phase2Lower,
  sliceTwistPrune, sliceFlipPrune, twistFlipPrune, cpSlicePrune, epSlicePrune,
};
