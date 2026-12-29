# Just-Sudoku

A calm, browser-based Sudoku game with three difficulty levels, notes, hints, and a local leaderboard.

![Just-Sudoku on a phone-sized screen](screenshot.png)

**Play it:** https://rosephthomas.github.io/Just-Sudoku/

**Android:** download the APK from the [latest release](https://github.com/rosephthomas/Just-Sudoku/releases/latest).

## Features

- Unique puzzles in Easy, Medium, and Hard
- Pencil notes, hints, mistake checking, and an optional auto-fill for the last digit
- Scoring based on accuracy, active time, and difficulty
- Top 10 leaderboard with 3-character initials, stored in your browser
- Dark and light themes
- Installable as a web app (Add to Home Screen)

## Run it locally

No build step is needed. Serve the folder with any static file server, for example:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000/.

## Notes

- Progress and leaderboard scores are saved in each browser's local storage. They are not shared between devices.
- The app has no server-side code.

## Files

- `index.html`: layout, styles, and themes
- `app.js`: game controls and interface
- `sudoku-engine.js`: puzzle generation, rules, and scoring
- `sounds/`: tap sound for placed numbers
- `manifest.webmanifest`, `*.png`, `sudoku-icon.svg`: app icons and install settings
