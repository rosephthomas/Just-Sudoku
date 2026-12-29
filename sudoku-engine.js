'use strict';

/*
 * Small, dependency-free Sudoku generator and solver.
 * This file contains puzzle rules only; app.js owns the browser UI and saved game.
 * The UMD-style wrapper makes the same functions available to the page and Node tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.SudokuEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const SIDE = 9;
  // Each digit is one bit, so a row/column/box's used digits fit in nine bits.
  const ALL_DIGITS = (1 << SIDE) - 1;
  // Difficulty is currently defined by clue count; each generated puzzle is still unique.
  const CLUES = Object.freeze({ easy: 43, medium: 36, hard: 30 });
  const SCORE_DIFFICULTY = Object.freeze({ easy: 2, medium: 5, hard: 10 });
  const SCORE_TIME_TARGETS = Object.freeze({ easy: 20 * 60, medium: 35 * 60, hard: 5 * 60 });

  // Fisher-Yates shuffle: unbiased ordering for row bands, columns, and digit labels.
  function shuffled(items, random = Math.random) {
    const result = items.slice();
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  // Permuting rows inside bands and bands themselves keeps every 3x3 box valid.
  function bandOrder(random) {
    return shuffled([0, 1, 2], random).flatMap(band =>
      shuffled([0, 1, 2], random).map(row => band * 3 + row)
    );
  }

  // Build a complete valid grid from a repeating Sudoku pattern, then randomize only
  // transformations that preserve row, column, and 3x3-box constraints.
  function generateSolution(random = Math.random) {
    const rows = bandOrder(random);
    const columns = bandOrder(random);
    const digits = shuffled([1, 2, 3, 4, 5, 6, 7, 8, 9], random);
    return Array.from({ length: SIDE }, (_, r) =>
      Array.from({ length: SIDE }, (_, c) => {
        // This base pattern shifts each row and each 3-row band by a different offset.
        const pattern = (3 * (rows[r] % 3) + Math.floor(rows[r] / 3) + columns[c]) % 9;
        return digits[pattern];
      })
    );
  }

  // Count set bits; used to pick the emptiest cell in the recursive solver.
  function popcount(value) {
    let count = 0;
    while (value) {
      value &= value - 1;
      count++;
    }
    return count;
  }

  // Count solutions, stopping at `stopAt` (normally 2: zero, unique, or multiple).
  // Bit masks make candidate checks cheap even on a low-power home server.
  function countSolutions(source, stopAt = 2) {
    if (!Array.isArray(source) || source.length !== SIDE || source.some(row => !Array.isArray(row) || row.length !== SIDE)) {
      throw new TypeError('Expected a 9 by 9 grid.');
    }
    // Work on a copy so testing uniqueness never mutates the puzzle being built.
    const grid = source.map(row => row.slice());
    const rowMask = new Int16Array(SIDE);
    const colMask = new Int16Array(SIDE);
    const boxMask = new Int16Array(SIDE);
    const boxOf = (r, c) => Math.floor(r / 3) * 3 + Math.floor(c / 3);

    // Seed the masks from clues; any repeated clue makes the puzzle invalid.
    for (let r = 0; r < SIDE; r++) {
      for (let c = 0; c < SIDE; c++) {
        const value = grid[r][c];
        if (!value) continue;
        if (!Number.isInteger(value) || value < 1 || value > 9) return 0;
        const bit = 1 << (value - 1);
        const box = boxOf(r, c);
        if ((rowMask[r] | colMask[c] | boxMask[box]) & bit) return 0;
        rowMask[r] |= bit;
        colMask[c] |= bit;
        boxMask[box] |= bit;
      }
    }

    function search() {
      // Minimum-remaining-values heuristic: branch on the empty cell with fewest choices.
      let bestR = -1, bestC = -1, bestMask = 0, bestCount = 10;
      for (let r = 0; r < SIDE; r++) {
        for (let c = 0; c < SIDE; c++) {
          if (grid[r][c]) continue;
          const box = boxOf(r, c);
          // A bit is available only if it is absent from this row, column, and box.
          const candidates = ALL_DIGITS & ~(rowMask[r] | colMask[c] | boxMask[box]);
          const options = popcount(candidates);
          if (options === 0) return 0;
          if (options < bestCount) {
            bestR = r; bestC = c; bestMask = candidates; bestCount = options;
            if (options === 1) break;
          }
        }
        if (bestCount === 1) break;
      }
      if (bestR < 0) return 1;

      // Try each candidate bit, backtracking immediately after each branch.
      let total = 0;
      const box = boxOf(bestR, bestC);
      while (bestMask) {
        const bit = bestMask & -bestMask;
        bestMask ^= bit;
        const value = 32 - Math.clz32(bit);
        grid[bestR][bestC] = value;
        rowMask[bestR] |= bit;
        colMask[bestC] |= bit;
        boxMask[box] |= bit;
        total += search();
        grid[bestR][bestC] = 0;
        rowMask[bestR] ^= bit;
        colMask[bestC] ^= bit;
        boxMask[box] ^= bit;
        if (total >= stopAt) return total;
      }
      return total;
    }

    return search();
  }

  // Return the digit-bar state only when exactly one digit is incomplete.
  // This is intentionally narrower than a Sudoku solver: it does not inspect
  // candidate cells or fill arbitrary singles. app.js uses the result to fill
  // only the remaining answer cells belonging to that sole digit.
  function getOnlyRemainingDigit(source) {
    if (!Array.isArray(source) || source.length !== SIDE || source.some(row => !Array.isArray(row) || row.length !== SIDE)) {
      throw new TypeError('Expected a 9 by 9 grid.');
    }
    // The bottom number buttons disappear at count 9. Match that exact rule here:
    // auto-fill is allowed only if exactly one count is below nine.
    const counts = Array(SIDE + 1).fill(0);
    for (const value of source.flat()) {
      if (value === 0) continue;
      if (!Number.isInteger(value) || value < 1 || value > SIDE) return null;
      counts[value]++;
      // A digit beyond nine means the current board is inconsistent; don't fill from it.
      if (counts[value] > SIDE) return null;
    }

    const incomplete = [];
    for (let digit = 1; digit <= SIDE; digit++) {
      if (counts[digit] < SIDE) incomplete.push(digit);
    }
    if (incomplete.length !== 1) return null;

    const digit = incomplete[0];
    return { digit, copiesLeft: SIDE - counts[digit] };
  }

  /*
   * Combine three 0–10 components with 40/20/40 weights:
   * - accuracy starts at 10 and loses 2 for each mistake (zero after five);
   * - time stays at 10 through the per-difficulty target, then falls to 0 at 2x target;
   * - difficulty is 2/5/10 for Easy/Medium/Hard, capping those levels at 7 and 8;
   * - a perfect score is separately gated to a clean Hard finish under five minutes.
   * Auto-complete adds 60 seconds to scored time and subtracts one final point.
   */
  function calculateScore({ difficulty = 'easy', mistakes = 0, elapsedSeconds = 0, autoCompleteUsed = false } = {}) {
    const errorCount = Math.max(0, Math.floor(Number(mistakes) || 0));
    const activeElapsed = Math.max(0, Number(elapsedSeconds) || 0);
    const autoTimePenalty = autoCompleteUsed ? 60 : 0;
    const elapsed = activeElapsed + autoTimePenalty;
    const accuracyScore = Math.max(0, 10 - errorCount * 2);
    const timeTarget = SCORE_TIME_TARGETS[difficulty] || SCORE_TIME_TARGETS.easy;
    const overTarget = Math.max(0, elapsed - timeTarget);
    const timeScore = Math.max(0, 10 - (overTarget / timeTarget) * 10);
    const difficultyScore = SCORE_DIFFICULTY[difficulty] || SCORE_DIFFICULTY.easy;
    const weighted = 0.4 * accuracyScore + 0.2 * timeScore + 0.4 * difficultyScore;
    const autoPointPenalty = autoCompleteUsed ? 1 : 0;
    const canEarnPerfect = difficulty === 'hard' && elapsed < 5 * 60 && errorCount === 0 && !autoCompleteUsed;
    const maximumAllowed = canEarnPerfect ? 10 : 9;
    return {
      score: Math.max(1, Math.min(maximumAllowed, Math.round(weighted) - autoPointPenalty)),
      accuracyScore,
      timeScore,
      difficultyScore,
      autoTimePenalty,
      autoPointPenalty
    };
  }

  // Start with a randomized complete grid. Remove a clue only if the remaining
  // puzzle still has exactly one solution; this guarantees a solvable unique puzzle.
  function generatePuzzle(difficulty = 'easy', random = Math.random) {
    const target = CLUES[difficulty] || CLUES.easy;
    for (let attempt = 0; attempt < 8; attempt++) {
      const solution = generateSolution(random);
      const puzzle = solution.map(row => row.slice());
      let clues = 81;
      // Try clue removals in a random order so puzzles vary even at the same level.
      for (const index of shuffled(Array.from({ length: 81 }, (_, i) => i), random)) {
        if (clues <= target) break;
        const r = Math.floor(index / 9), c = index % 9;
        const saved = puzzle[r][c];
        puzzle[r][c] = 0;
        // Keep a removal only when exactly one full solution remains.
        if (countSolutions(puzzle, 2) === 1) clues--;
        else puzzle[r][c] = saved;
      }
      if (clues <= target) return { puzzle, solution, difficulty, clues };
    }
    throw new Error(`Could not create a unique ${difficulty} puzzle; try again.`);
  }

  // The UI uses this to stop the timer and announce a win only for an exact solution.
  function isCompleteAndCorrect(grid, solution) {
    return grid.every((row, r) => row.every((value, c) => value === solution[r][c]));
  }

  return Object.freeze({ CLUES, generateSolution, generatePuzzle, countSolutions, getOnlyRemainingDigit, calculateScore, isCompleteAndCorrect });
});
