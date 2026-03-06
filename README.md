# Oh Hell! — Multiplayer Card Game

A real-time multiplayer trick-taking card game built with Node.js, Express, Socket.io, and plain HTML/CSS/JS.

## How to Run

```bash
npm install
npm start
```

Then open [http://localhost:3000](http://localhost:3000) in your browser.

## How to Play

1. **Create a game** — Enter your name and click "Create Game" to get a 4-letter room code.
2. **Share the code** — Other players join by entering the code on their device.
3. **Start the game** — The host starts once 3–6 players have joined.

### Rules

- **13 rounds**: Cards dealt count down from 7 to 1, then back up to 7.
- **Trump**: A card is flipped after dealing to determine the trump suit.
- **Bidding**: Each player bids how many tricks they expect to win (clockwise from left of dealer).
- **Play**: Standard trick-taking — must follow suit if able, otherwise play any card. Highest trump wins, or highest card of the led suit.
- **Scoring**:
  - Exact bid hit: **10 + 2 × tricks taken**
  - Bid zero, took zero: **5 points**
  - Missed bid: **0 points**

## Tech Stack

- **Backend**: Node.js + Express + Socket.io
- **Frontend**: Single HTML file (no framework)
- **State**: In-memory (no database)
