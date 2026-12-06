# Rubik's Cube Solver — make.fun rubiks-cube-solver-01-run-20261206

A Kociemba two-phase solver in a single self-contained `main.ts` (Node 22,
no dependencies, no network). It reads the 10 scrambled cubes from
`/input/<id>/cube.txt` and writes a move string to `/output/<id>/solution.txt`
for each.

## How it works

- **Coordinates and pruning tables.** Corner twist (2,187), edge flip
  (2,048), UD-slice edge positions (495 × 24), corner and edge permutation
  coordinates, and breadth-first pruning tables for phase 1 (slice × twist,
  slice × flip) and phase 2 (slice-permutation × corner/edge, with parity).
  All tables are built at startup from the move definitions in about 1.5 s,
  so the repository ships no lookup tables.
- **Two-phase search.** Phase 1 is an iterative-deepening depth-first
  search over all 18 moves into the `<U, D, R2, F2, L2, B2>` subgroup; for
  each phase-1 endpoint, phase 2 searches inside the subgroup's 10 moves.
  The search keeps the shortest solution found within its node budget.
- **Three orientations.** The same search runs with the U/D axis on U, on F,
  and on R (whole-cube relabellings). Each orientation explores different
  solutions; the shortest across the three wins. Solutions found in a
  relabelled frame are mapped back and verified against the original cube
  before they are kept.
- **Fixed work budget, no clock.** The search is budgeted by node counts
  only: 18M nodes on the identity orientation, 9M on each rotated
  orientation, per cube. It never reads the wall clock, never uses unseeded
  randomness, and never reads the environment or files outside
  `/bot`, `/input`, `/output` as a source of variation, so two runs on the
  same set write byte-identical outputs. The whole 10-cube set runs in
  ~19 s on the build machine, well inside the 60 s wall.

## Results on the practice set

| | score | per-cube lengths |
|---|---|---|
| House baseline (two-phase 1.0.0, first solution ≤ 22) | 585,405 | 22, 22, 22, 22, 20, 22, 22, 22, 22, 21 |
| This solver | **687,040** | 20, 20, 19, 20, 19, 19, 21, 18, 19, 18 |

Average solution length 19.2 moves (baseline 21.9). All 10 cubes solved,
outputs byte-identical across two runs.

## Files

- `main.ts` — the whole solver (cube model, coordinates, tables, search,
  orientations, driver).
- `README.md` — this file.
- `LICENSE` — MIT.

## Acknowledgements

The algorithm is Herbert Kociemba's two-phase algorithm. The coordinate and
pruning-table formulation follows the one popularised by cubejs
(github.com/ldez/cubejs, MIT); this implementation was written from scratch
for this entry and shares no code with it.
