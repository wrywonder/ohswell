const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// ---------------------------------------------------------------------------
// Card helpers
// ---------------------------------------------------------------------------
const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const RANK_VALUE = {};
RANKS.forEach((r, i) => (RANK_VALUE[r] = i));

function makeDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push({ suit, rank });
    }
  }
  return deck;
}

function shuffleDeck(deck) {
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function cardId(card) {
  return `${card.rank}${card.suit}`;
}

// ---------------------------------------------------------------------------
// Game rooms
// ---------------------------------------------------------------------------
const rooms = {}; // code -> Room

function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return rooms[code] ? generateCode() : code;
}

function createRoom(hostSocket, hostName) {
  const code = generateCode();
  const room = {
    code,
    hostId: hostSocket.id,
    players: [{ id: hostSocket.id, name: hostName }],
    started: false,
    // game state
    roundIndex: 0,
    dealerIndex: 0,
    trumpCard: null,
    trumpSuit: null,
    hands: {},        // playerId -> [card]
    bids: {},         // playerId -> number
    tricksTaken: {},  // playerId -> number
    currentTrick: [], // [{playerId, card}]
    trickLeader: null,
    turnIndex: 0,
    phase: 'lobby',   // lobby | bidding | playing | roundEnd | gameOver
    scores: {},       // playerId -> total score
    roundScores: [],  // [{playerId -> roundScore}]
    biddingOrder: [],
    playOrder: [],
  };
  rooms[code] = room;
  return room;
}

function roundCardCount(roundIndex) {
  // rounds: 7,6,5,4,3,2,1,2,3,4,5,6,7  (indices 0-12)
  if (roundIndex < 7) return 7 - roundIndex;
  return roundIndex - 5;
}

function playerOrder(players, startIndex) {
  const n = players.length;
  const order = [];
  for (let i = 0; i < n; i++) {
    order.push(players[(startIndex + i) % n]);
  }
  return order;
}

// ---------------------------------------------------------------------------
// Game logic helpers
// ---------------------------------------------------------------------------

function dealRound(room) {
  const count = roundCardCount(room.roundIndex);
  const deck = shuffleDeck(makeDeck());
  room.hands = {};
  room.bids = {};
  room.tricksTaken = {};
  room.currentTrick = [];

  for (const p of room.players) {
    room.hands[p.id] = deck.splice(0, count);
    room.tricksTaken[p.id] = 0;
  }

  // Trump card
  if (deck.length > 0) {
    room.trumpCard = deck[0];
    room.trumpSuit = deck[0].suit;
  } else {
    room.trumpCard = null;
    room.trumpSuit = null;
  }

  // Bidding order: left of dealer clockwise
  const dealerIdx = room.dealerIndex;
  const leftOfDealer = (dealerIdx + 1) % room.players.length;
  room.biddingOrder = playerOrder(room.players, leftOfDealer).map(p => p.id);
  room.playOrder = [...room.biddingOrder];
  room.turnIndex = 0;
  room.phase = 'bidding';
}

function currentTurnPlayer(room) {
  if (room.phase === 'bidding') {
    return room.biddingOrder[room.turnIndex];
  }
  if (room.phase === 'playing') {
    return room.playOrder[room.turnIndex];
  }
  return null;
}

function canFollowSuit(hand, ledSuit) {
  return hand.some(c => c.suit === ledSuit);
}

function trickWinner(trick, trumpSuit) {
  const ledSuit = trick[0].card.suit;
  let best = trick[0];
  for (let i = 1; i < trick.length; i++) {
    const curr = trick[i];
    const bestIsTrump = best.card.suit === trumpSuit;
    const currIsTrump = curr.card.suit === trumpSuit;

    if (currIsTrump && !bestIsTrump) {
      best = curr;
    } else if (currIsTrump && bestIsTrump) {
      if (RANK_VALUE[curr.card.rank] > RANK_VALUE[best.card.rank]) best = curr;
    } else if (!currIsTrump && !bestIsTrump) {
      if (curr.card.suit === ledSuit && best.card.suit === ledSuit) {
        if (RANK_VALUE[curr.card.rank] > RANK_VALUE[best.card.rank]) best = curr;
      } else if (curr.card.suit === ledSuit) {
        best = curr;
      }
    }
  }
  return best.playerId;
}

function scoreRound(room) {
  const roundScore = {};
  for (const p of room.players) {
    const bid = room.bids[p.id];
    const taken = room.tricksTaken[p.id];
    if (bid === taken) {
      if (bid === 0) {
        roundScore[p.id] = 5;
      } else {
        roundScore[p.id] = 10 + 2 * taken;
      }
    } else {
      roundScore[p.id] = 0;
    }
    room.scores[p.id] = (room.scores[p.id] || 0) + roundScore[p.id];
  }
  room.roundScores.push(roundScore);
}

// ---------------------------------------------------------------------------
// Broadcast helpers
// ---------------------------------------------------------------------------

function lobbyState(room) {
  return {
    code: room.code,
    players: room.players.map(p => ({ id: p.id, name: p.name })),
    hostId: room.hostId,
    started: room.started,
  };
}

function publicGameState(room) {
  const cardCount = roundCardCount(room.roundIndex);
  return {
    phase: room.phase,
    roundIndex: room.roundIndex,
    roundNumber: room.roundIndex + 1,
    totalRounds: 13,
    cardCount,
    dealerIndex: room.dealerIndex,
    dealerName: room.players[room.dealerIndex].name,
    trumpCard: room.trumpCard,
    trumpSuit: room.trumpSuit,
    players: room.players.map(p => ({
      id: p.id,
      name: p.name,
      bid: room.bids[p.id] !== undefined ? room.bids[p.id] : null,
      tricksTaken: room.tricksTaken[p.id] || 0,
      handSize: room.hands[p.id] ? room.hands[p.id].length : 0,
    })),
    bids: room.bids,
    currentTrick: room.currentTrick,
    currentTurn: currentTurnPlayer(room),
    scores: room.scores,
    roundScores: room.roundScores,
    biddingOrder: room.biddingOrder,
    playOrder: room.playOrder,
    turnIndex: room.turnIndex,
  };
}

function sendGameState(room) {
  for (const p of room.players) {
    const state = publicGameState(room);
    state.hand = room.hands[p.id] || [];
    state.myId = p.id;
    io.to(p.id).emit('gameState', state);
  }
}

function sendLobby(room) {
  for (const p of room.players) {
    io.to(p.id).emit('lobby', { ...lobbyState(room), myId: p.id });
  }
}

// ---------------------------------------------------------------------------
// Socket handling
// ---------------------------------------------------------------------------

io.on('connection', (socket) => {
  let currentRoom = null;

  socket.on('createRoom', (name) => {
    if (!name || typeof name !== 'string') return;
    name = name.trim().substring(0, 20);
    if (!name) return;
    const room = createRoom(socket, name);
    currentRoom = room;
    socket.join(room.code);
    sendLobby(room);
  });

  socket.on('joinRoom', ({ code, name }) => {
    if (!code || !name || typeof code !== 'string' || typeof name !== 'string') return;
    code = code.trim().toUpperCase();
    name = name.trim().substring(0, 20);
    if (!name) return;
    const room = rooms[code];
    if (!room) return socket.emit('error_msg', 'Room not found.');
    if (room.started) return socket.emit('error_msg', 'Game already started.');
    if (room.players.length >= 6) return socket.emit('error_msg', 'Room is full.');
    if (room.players.some(p => p.name === name)) return socket.emit('error_msg', 'Name already taken.');
    room.players.push({ id: socket.id, name });
    currentRoom = room;
    socket.join(room.code);
    sendLobby(room);
  });

  socket.on('startGame', () => {
    if (!currentRoom) return;
    const room = currentRoom;
    if (socket.id !== room.hostId) return;
    if (room.players.length < 3) return socket.emit('error_msg', 'Need at least 3 players.');
    if (room.started) return;
    room.started = true;
    room.dealerIndex = 0;
    room.scores = {};
    room.roundScores = [];
    for (const p of room.players) room.scores[p.id] = 0;
    dealRound(room);
    sendGameState(room);
  });

  socket.on('placeBid', (bid) => {
    if (!currentRoom) return;
    const room = currentRoom;
    if (room.phase !== 'bidding') return;
    bid = parseInt(bid, 10);
    if (isNaN(bid) || bid < 0) return;
    const maxBid = roundCardCount(room.roundIndex);
    if (bid > maxBid) return;
    if (currentTurnPlayer(room) !== socket.id) return;

    room.bids[socket.id] = bid;
    room.turnIndex++;

    if (room.turnIndex >= room.players.length) {
      // Bidding complete -> start playing
      room.phase = 'playing';
      room.trickLeader = room.biddingOrder[0];
      room.playOrder = playerOrder(
        room.players,
        room.players.findIndex(p => p.id === room.trickLeader)
      ).map(p => p.id);
      room.turnIndex = 0;
      room.currentTrick = [];
    }
    sendGameState(room);
  });

  socket.on('playCard', (cardData) => {
    if (!currentRoom) return;
    const room = currentRoom;
    if (room.phase !== 'playing') return;
    if (currentTurnPlayer(room) !== socket.id) return;

    const hand = room.hands[socket.id];
    if (!hand || hand.length === 0) return;

    const idx = hand.findIndex(c => c.rank === cardData.rank && c.suit === cardData.suit);
    if (idx === -1) return;

    const card = hand[idx];

    // Validate follow-suit
    if (room.currentTrick.length > 0) {
      const ledSuit = room.currentTrick[0].card.suit;
      if (card.suit !== ledSuit && canFollowSuit(hand, ledSuit)) {
        return socket.emit('error_msg', 'You must follow suit.');
      }
    }

    hand.splice(idx, 1);
    room.currentTrick.push({ playerId: socket.id, card });
    room.turnIndex++;

    if (room.currentTrick.length === room.players.length) {
      // Trick complete
      const winnerId = trickWinner(room.currentTrick, room.trumpSuit);
      room.tricksTaken[winnerId] = (room.tricksTaken[winnerId] || 0) + 1;

      // Send the completed trick state before clearing
      sendGameState(room);

      setTimeout(() => {
        room.currentTrick = [];

        // Check if round is over (all cards played)
        const allDone = room.players.every(p => room.hands[p.id].length === 0);
        if (allDone) {
          scoreRound(room);
          room.phase = 'roundEnd';
          sendGameState(room);

          // Check if game is over
          if (room.roundIndex >= 12) {
            room.phase = 'gameOver';
            sendGameState(room);
            return;
          }
        } else {
          // Next trick — winner leads
          room.trickLeader = winnerId;
          room.playOrder = playerOrder(
            room.players,
            room.players.findIndex(p => p.id === winnerId)
          ).map(p => p.id);
          room.turnIndex = 0;
          sendGameState(room);
        }
      }, 1500);
      return;
    }

    sendGameState(room);
  });

  socket.on('nextRound', () => {
    if (!currentRoom) return;
    const room = currentRoom;
    if (socket.id !== room.hostId) return;
    if (room.phase !== 'roundEnd') return;
    room.roundIndex++;
    room.dealerIndex = (room.dealerIndex + 1) % room.players.length;
    dealRound(room);
    sendGameState(room);
  });

  socket.on('playAgain', () => {
    if (!currentRoom) return;
    const room = currentRoom;
    if (socket.id !== room.hostId) return;
    if (room.phase !== 'gameOver') return;
    room.roundIndex = 0;
    room.dealerIndex = 0;
    room.scores = {};
    room.roundScores = [];
    for (const p of room.players) room.scores[p.id] = 0;
    dealRound(room);
    sendGameState(room);
  });

  socket.on('disconnect', () => {
    if (!currentRoom) return;
    const room = currentRoom;
    const idx = room.players.findIndex(p => p.id === socket.id);
    if (idx === -1) return;

    if (!room.started) {
      room.players.splice(idx, 1);
      if (room.players.length === 0) {
        delete rooms[room.code];
        return;
      }
      if (room.hostId === socket.id) {
        room.hostId = room.players[0].id;
      }
      sendLobby(room);
    } else {
      // Mid-game disconnect: notify others
      io.to(room.code).emit('playerDisconnected', {
        name: room.players[idx].name,
        message: `${room.players[idx].name} disconnected. Game cannot continue.`,
      });
      // Clean up the room
      delete rooms[room.code];
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Oh Hell server running on http://localhost:${PORT}`);
});
