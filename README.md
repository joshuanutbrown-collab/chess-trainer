# Stockfish chess trainer

Play Stockfish 19 in your browser and get coached on every move.

- **Play**: eight levels, from a blundering beginner to full strength. Every move is rated, with a plain explanation and the better move. Hint shows the top three moves as numbered arrows: green is strongest, then blue, then orange.
- **Review**: load recent chess.com games by username (public API, no login) or paste a PGN/FEN. Stockfish's top three choices for every move (tap one to open that position), evaluation graph, running accuracy for White and Black, opening names, accuracy. Move a piece mid-game to explore a side line, then go back. Save any position with a note and reopen it later exactly where you were. Analysis is kept per position, so reopened games don't start from scratch.
- **Practice**: your own mistakes are saved as puzzles and come back at growing intervals.
- **You**: your name, board theme, piece set, light or dark, plus your record and accuracy history.

Installable on a phone (add to home screen) and works offline. Everything is stored on your device.

## Engines

The app starts on Stockfish 19 lite (2 MB). The full Stockfish 19 (95 MB, multithreaded) downloads in the background on computers; on phones it waits for a tap. It is cached after the first download.

The multithreaded build needs cross-origin isolation headers, which static hosts such as GitHub Pages can't set, so `sw.js` adds them. When you add an app file, list it in `SHELL` in `sw.js`.

## Run locally

`python3 -m http.server`, then open http://localhost:8000. No build step.

## Credits

- [stockfish.js](https://github.com/nmrugg/stockfish.js) 19.0.2, GPL-3.0 (see COPYING.txt)
- [chess.js](https://github.com/jhlywa/chess.js), BSD-2-Clause
- [lichess chess-openings](https://github.com/lichess-org/chess-openings) names
- Pieces by Colin M.L. Burnett (GPLv2+) and Maxime Chupin (GPLv3+), recoloured
- Archivo font, SIL Open Font License 1.1
