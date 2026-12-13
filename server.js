// server.js — Word Duel online, authoritative Socket.IO server.
// Run: npm install && npm start   (PORT env respected for cloud hosts)

const path = require("path");
const fs = require("fs");
const http = require("http");
const express = require("express");
const { Server } = require("socket.io");
const { Game } = require("./game");

const PORT = process.env.PORT || 8080;
const HOST = '0.0.0.0';

// Restrict WebSocket/HTTP origins in production. Set CLIENT_ORIGIN in your host
// to your public URL (e.g. https://word-duel-online.onrender.com). Comma-separate
// for multiple. Falls back to "*" for local development when unset.
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN
  ? process.env.CLIENT_ORIGIN.split(",").map(o => o.trim()).filter(Boolean)
  : "*";

// Load dictionary once.
const words = JSON.parse(fs.readFileSync(path.join(__dirname, "words.json"), "utf8"));
const DICT = new Set(words);

const app = express();
app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (_req, res) => res.json({ status: "healthy" }));

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: CLIENT_ORIGIN } });

/*
Room model:
  rooms[code] = {
    code, game: Game,
    seats: { 0: socketId|null, 1: socketId|null },
    spectators: Set<socketId>,
    timer: { id, deadline },
  }
*/
const rooms = Object.create(null);

function genCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no ambiguous chars
  let c;
  do { c = Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join(""); }
  while (rooms[c]);
  return c;
}

function roomPublic(room) {
  return {
    code: room.code,
    seatsTaken: { 0: !!room.seats[0], 1: !!room.seats[1] },
    spectators: room.spectators.size,
  };
}

function broadcastState(room, extra = {}) {
  io.to(room.code).emit("state", {
    ...room.game.snapshot(),
    room: roomPublic(room),
    timeLeft: currentTimeLeft(room),
    ...extra,
  });
}

// ---- Server-side turn timer ----
function currentTimeLeft(room) {
  if (!room.timer || room.game.over) return 0;
  return Math.max(0, Math.ceil((room.timer.deadline - Date.now()) / 1000));
}
function clearTimer(room) {
  if (room.timer && room.timer.id) clearInterval(room.timer.id);
  room.timer = null;
}
function startTimer(room) {
  clearTimer(room);
  if (room.game.over) return;
  const ms = room.game.TURN_SECONDS * 1000;
  room.timer = { deadline: Date.now() + ms, id: null };
  room.timer.id = setInterval(() => {
    const left = currentTimeLeft(room);
    if (left <= 0) {
      // auto end-turn on timeout (no penalty)
      const res = room.game.apply(room.game.cur, { type: "end" });
      io.to(room.code).emit("log", { html: teamTag(room, room.game) + " ran out of time — turn passes." });
      afterMove(room, res, true);
    } else {
      io.to(room.code).emit("tick", { timeLeft: left });
    }
  }, 1000);
}

function teamTag(room, game, team = game.cur) {
  const cls = team === 0 ? "a" : "b";
  return `<b class="${cls}">${escapeHtml(game.teams[team].name)}</b>`;
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

// Called after any applied move. Restart/clear timer and broadcast.
function afterMove(room, res, fromTimer = false) {
  if (res && res.ok) {
    if (room.game.over) {
      clearTimer(room);
    } else if (res.turnChanged || fromTimer) {
      startTimer(room);
    }
  }
  broadcastState(room);
  if (res && res.ok && res.event) io.to(room.code).emit("move", res.event);
  if (room.game.over) io.to(room.code).emit("gameover", { winner: room.game.winner, snapshot: room.game.snapshot() });
}

io.on("connection", (socket) => {
  socket.data.room = null;
  socket.data.seat = null; // 0 | 1 | 'watch'

  // Create a new room; creator defaults to Team A seat.
  socket.on("create", ({ names, rounds, seconds, hotseat } = {}, cb) => {
    const code = genCode();
    const game = new Game(DICT, {
      names: names && names.length === 2 ? names : undefined,
      totalRounds: rounds, TURN_SECONDS: seconds,
    });
    const room = { code, game, seats: { 0: null, 1: null }, spectators: new Set(), timer: null, hotseat: !!hotseat };
    rooms[code] = room;
    // In hotseat, one socket controls both teams: claim seat 0 and mark as owner.
    joinRoom(socket, room, 0);
    if (room.hotseat) { room.seats[1] = socket.id; socket.data.hotseat = true; }
    startTimer(room);
    if (typeof cb === "function") cb({ ok: true, code, seat: 0, hotseat: room.hotseat });
    broadcastState(room);
  });

  // Join an existing room. preferredSeat: 0 | 1 | 'watch'
  socket.on("join", ({ code, seat } = {}, cb) => {
    code = (code || "").toUpperCase().trim();
    const room = rooms[code];
    if (!room) { if (cb) cb({ ok: false, error: "Room not found." }); return; }
    let assigned = seat;
    if (seat === 0 || seat === 1) {
      if (room.seats[seat]) { if (cb) cb({ ok: false, error: "That seat is taken." }); return; }
    } else {
      assigned = "watch";
    }
    joinRoom(socket, room, assigned);
    if (cb) cb({ ok: true, code, seat: assigned, snapshot: room.game.snapshot(), timeLeft: currentTimeLeft(room) });
    broadcastState(room);
  });

  // Claim/switch seat within the current room.
  socket.on("takeSeat", ({ seat } = {}, cb) => {
    const room = currentRoom(socket);
    if (!room) { if (cb) cb({ ok: false, error: "Not in a room." }); return; }
    if ((seat === 0 || seat === 1) && room.seats[seat] && room.seats[seat] !== socket.id) {
      if (cb) cb({ ok: false, error: "Seat taken." }); return;
    }
    releaseSeat(socket, room);
    if (seat === 0 || seat === 1) { room.seats[seat] = socket.id; socket.data.seat = seat; room.spectators.delete(socket.id); }
    else { socket.data.seat = "watch"; room.spectators.add(socket.id); }
    if (cb) cb({ ok: true, seat: socket.data.seat });
    broadcastState(room);
  });

  // Game intents.
  socket.on("action", (action, cb) => {
    const room = currentRoom(socket);
    if (!room) { if (cb) cb({ ok: false, error: "Not in a room." }); return; }
    let seat = socket.data.seat;
    // Hotseat: the owner controls whichever team's turn it is.
    if (room.hotseat && socket.data.hotseat) seat = room.game.cur;
    if (seat !== 0 && seat !== 1) { if (cb) cb({ ok: false, error: "Spectators can't play." }); return; }
    const res = room.game.apply(seat, action);
    if (!res.ok) { if (cb) cb(res); return; }
    // nice log lines
    const ev = res.event;
    if (ev.kind === "swap") {
      io.to(room.code).emit("log", { html: teamTag(room, room.game, seat) + ` ${ev.sabotage ? "sabotaged" : "swapped on"} ` + teamTag(room, room.game, ev.team) + ` (positions ${ev.i + 1}↔${ev.j + 1})` });
    } else if (ev.kind === "lock") {
      io.to(room.code).emit("log", { html: teamTag(room, room.game, ev.team) + ` locked <b>${escapeHtml(ev.word)}</b> for <b>+${ev.pts}</b>` });
    } else if (ev.kind === "end") {
      io.to(room.code).emit("log", { html: teamTag(room, room.game, seat) + " ended their turn." });
    }
    if (cb) cb({ ok: true });
    afterMove(room, res);
  });

  socket.on("config", ({ rounds, seconds } = {}, cb) => {
    const room = currentRoom(socket);
    if (!room) { if (cb) cb({ ok: false, error: "Not in a room." }); return; }
    room.game.setConfig(rounds, seconds);
    room.game.reset([room.game.teams[0].name, room.game.teams[1].name]);
    startTimer(room);
    io.to(room.code).emit("log", { html: `New game — best score after ${room.game.totalRounds} rounds wins.` });
    if (cb) cb({ ok: true });
    broadcastState(room);
  });

  socket.on("rename", ({ team, name } = {}) => {
    const room = currentRoom(socket);
    if (!room) return;
    if (team === 0) room.game.setNames(name, null);
    else if (team === 1) room.game.setNames(null, name);
    broadcastState(room);
  });

  socket.on("newgame", (_d, cb) => {
    const room = currentRoom(socket);
    if (!room) { if (cb) cb({ ok: false }); return; }
    room.game.reset([room.game.teams[0].name, room.game.teams[1].name]);
    startTimer(room);
    io.to(room.code).emit("log", { html: "New game started." });
    if (cb) cb({ ok: true });
    broadcastState(room);
  });

  socket.on("disconnect", () => {
    const room = currentRoom(socket);
    if (!room) return;
    releaseSeat(socket, room);
    room.spectators.delete(socket.id);
    // If room is empty, clean it up after a grace period.
    if (!room.seats[0] && !room.seats[1] && room.spectators.size === 0) {
      clearTimer(room);
      setTimeout(() => {
        const r = rooms[room.code];
        if (r && !r.seats[0] && !r.seats[1] && r.spectators.size === 0) { clearTimer(r); delete rooms[room.code]; }
      }, 30000);
    } else {
      broadcastState(room);
    }
  });

  // ---- helpers bound to this socket ----
  function joinRoom(sock, room, seat) {
    sock.join(room.code);
    sock.data.room = room.code;
    if (seat === 0 || seat === 1) { room.seats[seat] = sock.id; sock.data.seat = seat; }
    else { sock.data.seat = "watch"; room.spectators.add(sock.id); }
  }
});

function currentRoom(socket) {
  const code = socket.data.room;
  return code ? rooms[code] : null;
}
function releaseSeat(socket, room) {
  if (room.seats[0] === socket.id) room.seats[0] = null;
  if (room.seats[1] === socket.id) room.seats[1] = null;
}

server.listen(PORT, HOST, () => {
  console.log(`Word Duel online running on http://${HOST}:${PORT}`);
});
