'use strict';

/*
 * Browser controller for the Sudoku page.
 * sudoku-engine.js creates/verifies grids; this file owns DOM updates, input,
 * timer behavior, and the per-browser save stored in localStorage.
 */
(() => {
  const $ = id => document.getElementById(id);
  const boardEl = $('board');
  const difficultyEl = $('difficulty');
  const themeEl = $('theme');
  const autoFillLastDigitEl = $('auto-fill-last-digit');
  const newGameDialog = $('new-game-dialog');
  const optionsToggleEl = $('options-toggle');
  const toolDrawerEl = $('tool-drawer');
  const closeOptionsEl = $('close-options');
  const timerEl = $('timer');
  const scoreEl = $('score-count');
  const statusEl = $('status');
  const cells = [];
  const valueEls = [];
  const noteEls = [];
  const STORAGE_KEY = 'lobbi-sudoku-v1';
  const DIFFICULTY_NAMES = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };
  // `puzzle` contains immutable starting clues; `solution` is the answer key;
  // `values` is what is currently displayed, and `notes` stores pencil marks by cell.
  let puzzle = null;
  let solution = null;
  let values = null;
  let notes = null;
  let selected = -1;
  let mistakes = 0;
  let hints = 0;
  let noteMode = false;
  let wrongCells = new Set();
  // One timeout per cell lets a new entry cancel the previous one-second clear.
  const wrongEntryTimers = new Map();
  // Timers and a sequence token control the one-second, cancellable last-digit animation.
  const finalDigitFillTimers = new Set();
  let finalDigitFillSequence = 0;
  let finalDigitFillRunning = false;
  // This preference only fills the last digit remaining in the number bar.
  let autoFillLastDigit = false;
  // Recorded once when the final-digit sequence starts, so reloads cannot charge twice.
  let autoCompleteUsed = false;
  let elapsedBase = 0;
  let segmentStartedAt = Date.now();
  let timerRunning = document.visibilityState !== 'hidden' && (!document.hasFocus || document.hasFocus());
  let gameWon = false;
  // Null until completion; then the weighted 1–10 result is stored with this game.
  let gameScore = null;
  let lastSavedAt = 0;
  let activeDifficulty = 'easy';
  let pendingDifficulty = null;

  // ---------- DOM construction and small display helpers ----------
  // Build the 81 accessible cell buttons once; render() updates their contents later.
  function createBoard() {
    for (let index = 0; index < 81; index++) {
      const row = Math.floor(index / 9), col = index % 9;
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'cell';
      cell.setAttribute('role', 'gridcell');
      cell.dataset.index = String(index);
      cell.setAttribute('aria-label', `Row ${row + 1}, column ${col + 1}`);
      cell.tabIndex = -1;
      if (col === 2 || col === 5) cell.classList.add('thick-right');
      if (row === 2 || row === 5) cell.classList.add('thick-bottom');
      const value = document.createElement('span');
      value.className = 'value';
      // Each empty cell has a tiny 3x3 note grid; hidden digits remain out of sight.
      const noteGrid = document.createElement('span');
      noteGrid.className = 'notes';
      noteGrid.setAttribute('aria-hidden', 'true');
      const noteDigits = [];
      for (let digit = 1; digit <= 9; digit++) {
        const note = document.createElement('span');
        note.textContent = String(digit);
        note.style.visibility = 'hidden';
        noteGrid.appendChild(note);
        noteDigits.push(note);
      }
      cell.append(value, noteGrid);
      cell.addEventListener('click', () => selectCell(index));
      boardEl.appendChild(cell);
      cells.push(cell);
      valueEls.push(value);
      noteEls.push(noteDigits);
    }
  }

  // Keep the live status message and its success/warning style synchronized.
  function setStatus(message, kind = '') {
    statusEl.textContent = message;
    statusEl.className = kind;
  }

  // Keep the play view uncluttered; auxiliary controls live in one toggleable sheet.
  function setOptionsDrawerOpen(open, returnFocus = true) {
    toolDrawerEl.hidden = !open;
    optionsToggleEl.setAttribute('aria-expanded', String(open));
    optionsToggleEl.setAttribute('aria-label', open ? 'Close game options' : 'Open game options');
    if (open) closeOptionsEl.focus();
    else if (returnFocus) optionsToggleEl.focus();
  }

  // Keep the visual theme in sync with both CSS and the browser's address-bar tint.
  function applyTheme(theme) {
    const selectedTheme = theme === 'light' ? 'light' : 'dark';
    document.body.dataset.theme = selectedTheme;
    themeEl.value = selectedTheme;
    $('theme-color').content = selectedTheme === 'light' ? '#f0ebd8' : '#0d1321';
  }

  // Elapsed time is accumulated only during active page segments. Paused and won
  // games return the stored base unchanged, so background time is never added.
  function elapsedSeconds() {
    return elapsedBase + (gameWon || !timerRunning ? 0 : Math.max(0, Math.floor((Date.now() - segmentStartedAt) / 1000)));
  }

  // Keep the scoring inputs in one call; the engine returns the weighted score and breakdown.
  function calculateGameScore() {
    return SudokuEngine.calculateScore({ difficulty: activeDifficulty, mistakes, elapsedSeconds: elapsedSeconds(), autoCompleteUsed });
  }

  // Show MM:SS for ordinary games and HH:MM:SS if a game lasts over an hour.
  function formatTime(totalSeconds) {
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return hours ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
      : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  // Update visible timer text and the equivalent screen-reader description.
  function updateTimer() {
    timerEl.textContent = formatTime(elapsedSeconds());
    timerEl.setAttribute('aria-label', `Elapsed time ${timerEl.textContent}`);
  }

  // visibilityState covers background tabs/apps; hasFocus also catches a visible
  // browser window that is behind another desktop application.
  function documentIsActive() {
    return document.visibilityState !== 'hidden' && (!document.hasFocus || document.hasFocus());
  }

  // Freeze the current segment before pausing; starting again begins a fresh segment.
  function setTimerRunning(shouldRun) {
    const nextState = Boolean(shouldRun) && !gameWon;
    if (timerRunning === nextState) return;
    if (!nextState) elapsedBase = elapsedSeconds();
    timerRunning = nextState;
    segmentStartedAt = Date.now();
    updateTimer();
    persist();
  }

  // Re-check activity after a tab, window, or page lifecycle transition.
  function syncTimerWithPage() {
    setTimerRunning(documentIsActive());
  }

  // Save the whole current game locally in this browser (never on the LAN server).
  function persist() {
    if (!puzzle) return;
    try {
      const savedAt = Date.now();
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        puzzle, solution, values, notes, selected, mistakes, hints,
        difficulty: activeDifficulty,
        theme: themeEl.value,
        noteMode, autoFillLastDigit, autoCompleteUsed, elapsed: elapsedSeconds(), gameWon, gameScore, savedAt
      }));
      lastSavedAt = savedAt;
    } catch (error) {
      setStatus('Could not save this game in browser storage.', 'warn');
    }
  }

  // Reject incomplete/old storage records before they can break board rendering.
  function validSavedGame(data) {
    return data && Array.isArray(data.puzzle) && data.puzzle.length === 9 &&
      Array.isArray(data.solution) && data.solution.length === 9 &&
      Array.isArray(data.values) && data.values.length === 9 &&
      data.puzzle.every(row => Array.isArray(row) && row.length === 9) &&
      data.solution.every(row => Array.isArray(row) && row.length === 9) &&
      data.values.every(row => Array.isArray(row) && row.length === 9) &&
      Object.hasOwn(DIFFICULTY_NAMES, data.difficulty);
  }

  // Restore a saved puzzle without counting time spent away from the page.
  function restoreGame() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      const data = JSON.parse(raw);
      if (!validSavedGame(data)) return false;
      puzzle = data.puzzle.map(row => row.slice());
      solution = data.solution.map(row => row.slice());
      values = data.values.map(row => row.slice());
      notes = Array.from({ length: 81 }, (_, index) => {
        const row = Math.floor(index / 9), col = index % 9;
        const saved = data.notes?.[index] ?? data.notes?.[row * 9 + col] ?? [];
        return Array.isArray(saved) ? saved.filter(n => Number.isInteger(n) && n >= 1 && n <= 9) : [];
      });
      selected = Number.isInteger(data.selected) && data.selected >= 0 && data.selected < 81 ? data.selected : -1;
      mistakes = Number.isInteger(data.mistakes) && data.mistakes >= 0 ? data.mistakes : 0;
      hints = Number.isInteger(data.hints) && data.hints >= 0 ? data.hints : 0;
      noteMode = Boolean(data.noteMode);
      // Read older setting names too, so upgrading keeps the user's checkbox choice.
      autoFillLastDigit = Boolean(data.autoFillLastDigit ?? data.autoLastNumber ?? data.autoFillForced);
      autoFillLastDigitEl.checked = autoFillLastDigit;
      autoCompleteUsed = Boolean(data.autoCompleteUsed);
      gameWon = Boolean(data.gameWon);
      gameScore = Number.isInteger(data.gameScore) ? data.gameScore : null;
      activeDifficulty = data.difficulty;
      difficultyEl.value = data.difficulty;
      applyTheme(data.theme);
      elapsedBase = Math.max(0, Number(data.elapsed) || 0);
      segmentStartedAt = Date.now();
      timerRunning = !gameWon && documentIsActive();
      wrongCells = new Set();
      values.forEach((row, r) => row.forEach((value, c) => {
        if (value && value !== solution[r][c] && !puzzle[r][c]) wrongCells.add(r * 9 + c);
      }));
      if (gameWon && gameScore === null) gameScore = calculateGameScore().score;
      return true;
    } catch (_) {
      return false;
    }
  }

  // Selection is stored as one flat index (row * 9 + column) for fast lookup.
  function selectCell(index, focus = false) {
    selected = index;
    render();
    if (focus) cells[index]?.focus();
  }

  function firstEditableCell() {
    // Choose the next playable square when a new game or Hint needs a selection.
    for (let i = 0; i < 81; i++) {
      const r = Math.floor(i / 9), c = i % 9;
      if (!puzzle[r][c]) return i;
    }
    return 0;
  }

  function isGiven(index) {
    // Clues are immutable: input, erase, and Hint may only change blank starting cells.
    return Boolean(puzzle[Math.floor(index / 9)][index % 9]);
  }

  // Cancel an old wrong-entry timeout before replacing or removing that cell's value.
  function clearWrongEntryTimer(index) {
    const timer = wrongEntryTimers.get(index);
    if (timer) window.clearTimeout(timer);
    wrongEntryTimers.delete(index);
  }

  function clearAllWrongEntryTimers() {
    // Drop callbacks from the outgoing puzzle before replacing its cells.
    for (const index of wrongEntryTimers.keys()) clearWrongEntryTimer(index);
  }

  // Invalidate and cancel a pending final-digit animation before replacing its board.
  function cancelFinalDigitFill() {
    finalDigitFillSequence++;
    for (const timer of finalDigitFillTimers) window.clearTimeout(timer);
    finalDigitFillTimers.clear();
    finalDigitFillRunning = false;
    autoFillLastDigitEl.disabled = false;
  }

  /*
   * Auto-fill is deliberately not a solver. It waits until the number bar has
   * exactly one visible digit, verifies that every blank's answer is that digit,
   * then fills only those blanks in row-major (top-left to bottom-right) order.
   */
  function maybeAutoFillLastDigit() {
    // This option is intentionally a digit-bar rule, not a general Sudoku solver:
    // wait until one digit is incomplete and all eight other digits appear nine times.
    if (!autoFillLastDigit || gameWon || wrongCells.size || finalDigitFillRunning) return 0;
    const remaining = SudokuEngine.getOnlyRemainingDigit(values);
    if (!remaining) return 0;

    const { digit, copiesLeft } = remaining;
    const emptyCells = [];
    for (let index = 0; index < 81; index++) {
      const row = Math.floor(index / 9), col = index % 9;
      if (values[row][col]) continue;
      // Fill only cells whose stored solution is this final digit; never touch another digit.
      if (solution[row][col] !== digit) return 0;
      emptyCells.push(index);
    }
    // If mistakes or inconsistent state make the bar and empty-cell counts disagree, do nothing.
    if (emptyCells.length !== copiesLeft || copiesLeft === 0) return 0;

    // Charge once when the convenience starts; a reload resumes it without repeating penalties.
    autoCompleteUsed = true;
    persist();

    // Spread placements across exactly one second; the sorted flat indices are
    // naturally row-major, so each copy appears from upper-left to lower-right.
    const sequence = ++finalDigitFillSequence;
    finalDigitFillRunning = true;
    autoFillLastDigitEl.disabled = true;
    setStatus(`Filling the final ${digit}s…`);
    render();
    emptyCells.forEach((index, position) => {
      const delay = Math.round((1000 * (position + 1)) / emptyCells.length);
      const timer = window.setTimeout(() => {
        finalDigitFillTimers.delete(timer);
        if (sequence !== finalDigitFillSequence || gameWon) return;
        const row = Math.floor(index / 9), col = index % 9;
        // A cell may only be filled if it still matches this sequence's answer.
        if (values[row][col] || solution[row][col] !== digit) {
          cancelFinalDigitFill();
          return;
        }
        clearWrongEntryTimer(index);
        values[row][col] = digit;
        notes[index] = [];
        wrongCells.delete(index);
        render();
        persist();

        if (position === emptyCells.length - 1) {
          finalDigitFillRunning = false;
          autoFillLastDigitEl.disabled = false;
          finalDigitFillTimers.clear();
          render();
          finishGame();
        }
      }, delay);
      finalDigitFillTimers.add(timer);
    });
    return copiesLeft;
  }

  // Remove a wrong entry after one second, but only if the same wrong value is
  // still there; changing or erasing the cell cancels this callback.
  function scheduleWrongEntryClear(index, digit) {
    clearWrongEntryTimer(index);
    const timer = window.setTimeout(() => {
      wrongEntryTimers.delete(index);
      const row = Math.floor(index / 9), col = index % 9;
      if (values[row][col] !== digit || digit === solution[row][col] || gameWon) return;
      values[row][col] = 0;
      notes[index] = [];
      wrongCells.delete(index);
      setStatus('Incorrect number cleared. Try another.', 'warn');
      render();
      persist();
      if (maybeAutoFillLastDigit()) finishGame();
    }, 1000);
    wrongEntryTimers.set(index, timer);
  }

  // Repaint cell values, notes, peer highlights, counters, and the number bar
  // from the current state arrays. The bar hides a digit at nine copies.
  function render() {
    if (!puzzle) return;
    const selectedRow = Math.floor(selected / 9), selectedCol = selected % 9;
    const selectedValue = selected >= 0 ? values[selectedRow][selectedCol] : 0;
    let filled = 0;
    for (let index = 0; index < 81; index++) {
      const row = Math.floor(index / 9), col = index % 9;
      const boxPeer = selected >= 0 && Math.floor(row / 3) === Math.floor(selectedRow / 3) && Math.floor(col / 3) === Math.floor(selectedCol / 3);
      const peer = selected >= 0 && (row === selectedRow || col === selectedCol || boxPeer);
      const value = values[row][col];
      if (value) filled++;
      const given = Boolean(puzzle[row][col]);
      const cell = cells[index];
      cell.classList.toggle('given', given);
      cell.classList.toggle('peer', peer && index !== selected);
      cell.classList.toggle('same-number', Boolean(selectedValue && value === selectedValue && index !== selected));
      cell.classList.toggle('selected', index === selected);
      cell.classList.toggle('error', wrongCells.has(index));
      cell.tabIndex = index === selected ? 0 : -1;
      valueEls[index].textContent = value ? String(value) : '';
      valueEls[index].hidden = !value;
      noteEls[index].forEach((el, noteIndex) => {
        el.style.visibility = !value && notes[index].includes(noteIndex + 1) ? 'visible' : 'hidden';
      });
      cell.setAttribute('aria-label', `Row ${row + 1}, column ${col + 1}${given ? ', given' : ''}${value ? `, ${value}` : ', empty'}${wrongCells.has(index) ? ', incorrect' : ''}`);
    }
    $('filled-count').textContent = String(filled);
    $('mistake-count').textContent = String(mistakes);
    $('hint-count').textContent = String(hints);
    scoreEl.textContent = gameScore === null ? '—' : `${gameScore}/10`;
    autoFillLastDigitEl.disabled = finalDigitFillRunning;
    $('notes-toggle').textContent = noteMode ? 'Notes on' : 'Notes off';
    $('notes-toggle').classList.toggle('active', noteMode);
    $('notes-toggle').setAttribute('aria-pressed', String(noteMode));
    $('notes-toggle').disabled = finalDigitFillRunning;
    $('erase').disabled = finalDigitFillRunning;
    $('hint').disabled = finalDigitFillRunning;
    $('check').disabled = finalDigitFillRunning;
    $('clear-notes').disabled = finalDigitFillRunning;
    $('numbers').querySelectorAll('[data-digit]').forEach(button => {
      const digit = Number(button.dataset.digit);
      const count = values.flat().filter(value => value === digit).length;
      const complete = count >= 9;
      button.classList.toggle('completed', complete);
      button.disabled = complete || finalDigitFillRunning;
      button.setAttribute('aria-hidden', String(complete));
      button.tabIndex = complete ? -1 : 0;
      button.setAttribute('aria-label', `Enter ${digit}`);
    });
    updateTimer();
  }

  // Local leaderboard: top 10 wins stored in this browser, ranked by score then time.
  const LEADERBOARD_KEY = 'lobbi-sudoku-leaderboard-v1';
  const initialsDialog = $('initials-dialog');
  const initialsInput = $('initials-input');
  const initialsError = $('initials-error');
  const leaderboardDialog = $('leaderboard-dialog');
  let pendingWin = null;

  function loadLeaderboard() {
    try {
      const data = JSON.parse(localStorage.getItem(LEADERBOARD_KEY));
      return Array.isArray(data) ? data.filter(e => e && typeof e.initials === 'string' && Number.isFinite(e.score)) : [];
    } catch (e) {
      return [];
    }
  }

  function addLeaderboardEntry(entry) {
    const list = loadLeaderboard();
    list.push(entry);
    list.sort((a, b) => b.score - a.score || a.seconds - b.seconds);
    try {
      localStorage.setItem(LEADERBOARD_KEY, JSON.stringify(list.slice(0, 10)));
    } catch (e) { /* storage full or blocked; the score is simply not kept */ }
  }

  function renderLeaderboard() {
    const list = $('leaderboard-list');
    const entries = loadLeaderboard();
    list.textContent = '';
    if (!entries.length) {
      const empty = document.createElement('li');
      empty.className = 'leaderboard-empty';
      empty.textContent = 'No scores yet. Finish a puzzle to get on the board.';
      list.appendChild(empty);
      return;
    }
    entries.slice(0, 10).forEach((e, i) => {
      const row = document.createElement('li');
      const rank = document.createElement('span');
      rank.className = 'lb-rank';
      rank.textContent = `${i + 1}.`;
      const name = document.createElement('span');
      name.className = 'lb-name';
      name.textContent = e.initials;
      const score = document.createElement('span');
      score.className = 'lb-score';
      score.textContent = `${e.score}/10`;
      const detail = document.createElement('span');
      detail.className = 'lb-detail';
      detail.textContent = `${formatTime(e.seconds)} · ${e.difficulty} · ${e.date}`;
      row.append(rank, name, score, detail);
      list.appendChild(row);
    });
  }

  function openInitialsDialog(win) {
    pendingWin = win;
    initialsInput.value = '';
    initialsError.textContent = '';
    $('initials-score').textContent = `Score ${win.score}/10 · ${formatTime(win.seconds)} · ${win.difficulty}`;
    if (typeof initialsDialog.showModal === 'function') initialsDialog.showModal();
    initialsInput.focus();
  }

  $('initials-form').addEventListener('submit', event => {
    event.preventDefault();
    const initials = initialsInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (initials.length !== 3) {
      initialsError.textContent = 'Enter exactly 3 letters or numbers.';
      initialsInput.focus();
      return;
    }
    addLeaderboardEntry({ initials, ...pendingWin, date: new Date().toISOString().slice(0, 10) });
    pendingWin = null;
    initialsDialog.close();
    renderLeaderboard();
    if (typeof leaderboardDialog.showModal === 'function') leaderboardDialog.showModal();
    setStatus(`Saved ${initials} to the leaderboard.`, 'good');
  });
  $('skip-initials').addEventListener('click', () => {
    pendingWin = null;
    initialsDialog.close();
  });
  initialsDialog.addEventListener('cancel', () => { pendingWin = null; });
  $('open-leaderboard').addEventListener('click', () => {
    renderLeaderboard();
    if (typeof leaderboardDialog.showModal === 'function') leaderboardDialog.showModal();
  });
  $('close-leaderboard').addEventListener('click', () => leaderboardDialog.close());

  function finishGame() {
    if (gameWon || !SudokuEngine.isCompleteAndCorrect(values, solution)) return;
    // Capture the active segment before marking the game stopped.
    elapsedBase = elapsedSeconds();
    segmentStartedAt = Date.now();
    gameWon = true;
    timerRunning = false;
    const breakdown = calculateGameScore();
    gameScore = breakdown.score;
    clearAllWrongEntryTimers();
    render(); // Refresh the score card now that this game has a result.
    updateTimer();
    const autoPenalty = breakdown.autoPointPenalty
      ? ` Auto-complete penalty: +${formatTime(breakdown.autoTimePenalty)} scored time, −${breakdown.autoPointPenalty} point.`
      : '';
    setStatus(`Puzzle complete — ${formatTime(elapsedSeconds())} active. Score ${gameScore}/10 (accuracy ${breakdown.accuracyScore}/10, time ${breakdown.timeScore.toFixed(1)}/10, difficulty ${breakdown.difficultyScore}/10).${autoPenalty}`, 'good');
    persist();
    openInitialsDialog({ score: gameScore, seconds: Math.round(elapsedBase), difficulty: activeDifficulty });
  }

  // Short tap sound for placed numbers; restarts quickly so fast entries still click.
  const tapSound = new Audio('sounds/tap.mp3');
  tapSound.preload = 'auto';
  function playTap() {
    try {
      tapSound.currentTime = 0;
      const p = tapSound.play();
      if (p && p.catch) p.catch(() => {});
    } catch (e) { /* sound is optional */ }
  }

  function enterDigit(digit) {
    if (gameWon || finalDigitFillRunning || selected < 0 || isGiven(selected)) return;
    const row = Math.floor(selected / 9), col = selected % 9;
    // In notes mode, toggle a pencil mark instead of changing the board value.
    if (noteMode) {
      const list = notes[selected];
      notes[selected] = list.includes(digit) ? list.filter(n => n !== digit) : [...list, digit].sort();
      render();
      persist();
      return;
    }
    if (values[row][col] === digit) return;
    clearWrongEntryTimer(selected);
    values[row][col] = digit;
    notes[selected] = [];
    playTap();
    // Compare with the saved answer so incorrect entries can be marked and timed.
    if (digit === solution[row][col]) {
      wrongCells.delete(selected);
      setStatus('Good placement.', 'good');
    } else {
      wrongCells.add(selected);
      mistakes++;
      setStatus('That number does not fit the solution. Try another.', 'warn');
      scheduleWrongEntryClear(selected, digit);
    }
    render();
    persist();
    if (digit === solution[row][col]) maybeAutoFillLastDigit();
    finishGame();
  }

  // Erase only a player entry; clues cannot be removed.
  function eraseSelected() {
    // Erasing a value also removes its notes, error mark, and pending auto-clear.
    if (gameWon || finalDigitFillRunning || selected < 0 || isGiven(selected)) return;
    const row = Math.floor(selected / 9), col = selected % 9;
    clearWrongEntryTimer(selected);
    values[row][col] = 0;
    notes[selected] = [];
    wrongCells.delete(selected);
    setStatus('Cell cleared.');
    render();
    persist();
  }

  // Toggle pencil-mark mode; notes do not count as placed digits.
  function toggleNotes() {
    // Notes are per-cell candidate marks and never count as filled answers.
    if (finalDigitFillRunning) return;
    noteMode = !noteMode;
    setStatus(noteMode ? 'Notes mode: choose candidate numbers for the selected cell.' : 'Number mode: entering a number fills the cell.');
    render();
    persist();
  }

  // Fill one blank from the solution, preferring the selected cell when possible.
  function giveHint() {
    // Fill one selected/next-blank cell from the answer key and count the hint.
    if (gameWon || finalDigitFillRunning) return;
    if (selected < 0 || isGiven(selected) || values[Math.floor(selected / 9)][selected % 9]) {
      selected = firstEditableCell();
      for (let tries = 0; tries < 81; tries++) {
        const r = Math.floor(selected / 9), c = selected % 9;
        if (!values[r][c]) break;
        selected = (selected + 1) % 81;
      }
    }
    if (isGiven(selected)) {
      setStatus('There are no empty cells to hint.');
      return;
    }
    const row = Math.floor(selected / 9), col = selected % 9;
    if (!values[row][col]) {
      clearWrongEntryTimer(selected);
      values[row][col] = solution[row][col];
      notes[selected] = [];
      wrongCells.delete(selected);
      hints++;
      setStatus('Hint placed. Keep going!', 'good');
      render();
      persist();
      maybeAutoFillLastDigit();
      finishGame();
    }
  }

  function checkBoard() {
    // Mark wrong answers against the solution, then optionally apply the one-digit rule.
    if (gameWon || finalDigitFillRunning) return;
    // Recompute all visible errors at once; don't trust only the current selection.
    wrongCells = new Set();
    let empty = 0;
    values.forEach((row, r) => row.forEach((value, c) => {
      if (!value) empty++;
      else if (value !== solution[r][c]) wrongCells.add(r * 9 + c);
    }));
    if (wrongCells.size) setStatus(`${wrongCells.size} ${wrongCells.size === 1 ? 'entry needs' : 'entries need'} another look.`, 'warn');
    else {
      const autoFilled = maybeAutoFillLastDigit();
      if (autoFilled || !empty) finishGame();
      else setStatus(`So far, so good — ${empty} ${empty === 1 ? 'cell' : 'cells'} left.`, 'good');
    }
    render();
    persist();
  }

  // Remove pencil marks without changing any placed values.
  function clearNotes() {
    // Clear pencil marks only; leave placed numbers and clues untouched.
    if (finalDigitFillRunning) return;
    notes = Array.from({ length: 81 }, () => []);
    setStatus('All pencil notes cleared.');
    render();
    persist();
  }

  function startNewGame(difficulty = difficultyEl.value) {
    // Defer generation one task so the status can update before the work begins.
    difficultyEl.value = difficulty;
    setStatus(`Making a ${DIFFICULTY_NAMES[difficulty].toLowerCase()} puzzle…`);
    window.setTimeout(() => {
      try {
        const game = SudokuEngine.generatePuzzle(difficulty);
        clearAllWrongEntryTimers();
        cancelFinalDigitFill();
        puzzle = game.puzzle;
        solution = game.solution;
        activeDifficulty = difficulty;
        values = puzzle.map(row => row.slice());
        notes = Array.from({ length: 81 }, () => []);
        selected = firstEditableCell();
        mistakes = 0;
        hints = 0;
        noteMode = false;
        wrongCells = new Set();
        gameScore = null;
        autoCompleteUsed = false;
        elapsedBase = 0;
        gameWon = false;
        timerRunning = documentIsActive();
        segmentStartedAt = Date.now();
        setStatus(`${DIFFICULTY_NAMES[difficulty]} puzzle ready. Good luck!`);
        render();
        persist();
        if (maybeAutoFillLastDigit()) finishGame();
      } catch (error) {
        difficultyEl.value = activeDifficulty;
        setStatus(`Could not make a puzzle: ${error.message}`, 'warn');
      }
    }, 0);
  }

  function requestNewGame(difficulty = difficultyEl.value) {
    // Remember the requested level while the confirmation dialog protects progress.
    pendingDifficulty = difficulty;
    $('new-game-description').textContent = `Start a new ${DIFFICULTY_NAMES[difficulty].toLowerCase()} puzzle? Your current puzzle and saved progress will be replaced.`;
    difficultyEl.value = activeDifficulty;
    if (typeof newGameDialog.showModal === 'function') {
      newGameDialog.showModal();
      return;
    }
    if (!window.confirm('Start a new puzzle? Your current puzzle and saved progress will be replaced.')) {
      pendingDifficulty = null;
      difficultyEl.value = activeDifficulty;
      return;
    }
    pendingDifficulty = null;
    startNewGame(difficulty);
  }

  function moveSelection(dr, dc) {
    // Arrow keys wrap around the 9x9 grid rather than moving focus off the board.
    if (selected < 0) { selectCell(firstEditableCell(), true); return; }
    const row = Math.floor(selected / 9), col = selected % 9;
    const nextRow = (row + dr + 9) % 9, nextCol = (col + dc + 9) % 9;
    selectCell(nextRow * 9 + nextCol, true);
  }

  $('numbers').innerHTML = Array.from({ length: 9 }, (_, i) =>
    `<button class="number-btn" type="button" data-digit="${i + 1}" aria-label="Enter ${i + 1}">${i + 1}</button>`
  ).join('');
  // One delegated listener handles all nine generated number buttons.
  $('numbers').addEventListener('click', event => {
    const button = event.target.closest('[data-digit]');
    if (button) enterDigit(Number(button.dataset.digit));
  });
  optionsToggleEl.addEventListener('click', () => setOptionsDrawerOpen(toolDrawerEl.hidden));
  closeOptionsEl.addEventListener('click', () => setOptionsDrawerOpen(false));
  document.addEventListener('click', event => {
    if (!toolDrawerEl.hidden && !toolDrawerEl.contains(event.target) && !optionsToggleEl.contains(event.target)) {
      setOptionsDrawerOpen(false, false);
    }
  });
  $('new-game').addEventListener('click', () => {
    setOptionsDrawerOpen(false, false);
    requestNewGame(difficultyEl.value);
  });
  $('difficulty').addEventListener('change', () => {
    const requestedDifficulty = difficultyEl.value;
    setOptionsDrawerOpen(false, false);
    requestNewGame(requestedDifficulty);
  });
  // Cancel/Escape preserves the current board; only the explicit confirmation replaces it.
  $('cancel-new-game').addEventListener('click', () => {
    pendingDifficulty = null;
    difficultyEl.value = activeDifficulty;
    newGameDialog.close();
    setStatus('New puzzle canceled; your current game is unchanged.');
  });
  $('confirm-new-game').addEventListener('click', () => {
    const difficulty = pendingDifficulty || activeDifficulty;
    pendingDifficulty = null;
    newGameDialog.close();
    startNewGame(difficulty);
  });
  newGameDialog.addEventListener('cancel', () => {
    pendingDifficulty = null;
    difficultyEl.value = activeDifficulty;
    setStatus('New puzzle canceled; your current game is unchanged.');
  });
  $('theme').addEventListener('change', () => {
    applyTheme(themeEl.value);
    persist();
  });
  autoFillLastDigitEl.addEventListener('change', () => {
    autoFillLastDigit = autoFillLastDigitEl.checked;
    if (autoFillLastDigit && maybeAutoFillLastDigit()) finishGame();
    else {
      setStatus(autoFillLastDigit ? 'Auto-fill will fill the last visible digit.' : 'Auto-fill is off.');
      persist();
    }
  });
  $('notes-toggle').addEventListener('click', toggleNotes);
  $('erase').addEventListener('click', eraseSelected);
  $('hint').addEventListener('click', giveHint);
  $('check').addEventListener('click', checkBoard);
  $('clear-notes').addEventListener('click', clearNotes);

  // Keyboard equivalents: digits enter, arrows move, N toggles notes, H gives Hint.
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !toolDrawerEl.hidden) {
      event.preventDefault();
      setOptionsDrawerOpen(false);
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.target.closest('select, input, textarea')) return;
    if (/^[1-9]$/.test(event.key)) {
      event.preventDefault();
      enterDigit(Number(event.key));
      return;
    }
    if (event.key === 'Backspace' || event.key === 'Delete' || event.key === '0') {
      event.preventDefault();
      eraseSelected();
      return;
    }
    if (event.key.toLowerCase() === 'n') { toggleNotes(); return; }
    if (event.key.toLowerCase() === 'h') { giveHint(); return; }
    const moves = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (moves[event.key]) {
      event.preventDefault();
      moveSelection(...moves[event.key]);
    }
  });

  // Pause for background tabs/apps, browser-window blur, and page navigation;
  // resume only after the page is visible and focused again.
  document.addEventListener('visibilitychange', syncTimerWithPage);
  window.addEventListener('blur', () => setTimerRunning(false));
  window.addEventListener('focus', syncTimerWithPage);
  window.addEventListener('pagehide', () => setTimerRunning(false));
  window.addEventListener('pageshow', syncTimerWithPage);

  // Start with a new puzzle unless this browser already has a valid saved game.
  applyTheme('dark');
  createBoard();
  if (!restoreGame()) startNewGame();
  else {
    const currentCount = values.flat().filter(Boolean).length;
    setStatus(gameWon ? 'This puzzle is already complete. Start a new one when you like.' : `Saved ${DIFFICULTY_NAMES[difficultyEl.value].toLowerCase()} puzzle restored — ${currentCount} cells filled.`);
    render();
    if (maybeAutoFillLastDigit()) finishGame();
  }
  window.setInterval(() => {
    updateTimer();
    if (Date.now() - lastSavedAt > 15000) persist();
  }, 1000);
})();
