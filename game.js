// game.js — server-authoritative Word Duel engine (shared, pure logic).
// No DOM, no I/O. The server owns an instance per room and validates every move.

const ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
const GRID_COLS = 5;              // rows of 5,5,5,5,5,1 -> 26 tiles
const MAX_INDEX = 26;             // valid tile count (exclusive bound)

const rowOf = k => Math.floor(k / GRID_COLS);
const colOf = k => k % GRID_COLS;

// Straight line (row/col/diagonal) between two flat indices, ordered a->b.
// Returns array of indices or null if not aligned / out of bounds.
function lineBetween(a, b) {
  const r1 = rowOf(a), c1 = colOf(a), r2 = rowOf(b), c2 = colOf(b);
  const dr = r2 - r1, dc = c2 - c1;
  const adr = Math.abs(dr), adc = Math.abs(dc);
  const straight = (dr === 0) || (dc === 0) || (adr === adc);
  if (!straight) return null;
  const steps = Math.max(adr, adc);
  const sr = Math.sign(dr), sc = Math.sign(dc);
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const r = r1 + sr * i, c = c1 + sc * i;
    const k = r * GRID_COLS + c;
    if (k < 0 || k >= MAX_INDEX || c < 0 || c >= GRID_COLS) return null;
    out.push(k);
  }
  return out;
}

class Game {
  // dict: Set<string> of valid lowercase words
  constructor(dict, opts = {}) {
    this.dict = dict;
    this.totalRounds = opts.totalRounds || 10;
    this.TURN_SECONDS = opts.TURN_SECONDS || 10;
    this.reset(opts.names);
  }

  reset(names) {
    const n = names || ["Team A", "Team B"];
    this.cur = 0;             // 0 = Team A, 1 = Team B
    this.round = 1;
    this.turnInRound = 0;
    this.over = false;
    this.usedSwap = false;
    this.usedLock = false;
    this.winner = null;       // 0 | 1 | 'tie' | null
    this.teams = [
      { name: n[0], tiles: ALPHA.slice(), locked: [], words: [], score: 0 },
      { name: n[1], tiles: ALPHA.slice(), locked: [], words: [], score: 0 },
    ];
  }

  setNames(n0, n1) {
    if (typeof n0 === "string" && n0.trim()) this.teams[0].name = n0.slice(0, 18);
    if (typeof n1 === "string" && n1.trim()) this.teams[1].name = n1.slice(0, 18);
  }

  setConfig(rounds, seconds) {
    const r = Math.max(1, Math.min(50, parseInt(rounds, 10) || this.totalRounds));
    const s = Math.max(5, Math.min(120, parseInt(seconds, 10) || this.TURN_SECONDS));
    this.totalRounds = r;
    this.TURN_SECONDS = s;
  }

  isLocked(team, idx) { return this.teams[team].locked.includes(idx); }

  // seat: 0 or 1 — only the current team's seat may act.
  // action: {type:'swap', team, i, j} | {type:'lock', team, a, b} | {type:'end'}
  apply(seat, action) {
    if (this.over) return { ok: false, error: "Game is over." };
    if (seat !== this.cur) return { ok: false, error: "Not your turn." };

    if (action.type === "swap") {
      if (this.usedSwap) return { ok: false, error: "Swap already used this turn." };
      const { team, i, j } = action;
      if (!this._validIdx(i) || !this._validIdx(j)) return { ok: false, error: "Bad tile index." };
      if (team !== 0 && team !== 1) return { ok: false, error: "Bad team." };
      if (i === j) return { ok: false, error: "Pick two different tiles." };
      const tm = this.teams[team];
      if (this.isLocked(team, i) || this.isLocked(team, j)) return { ok: false, error: "Locked tiles can't move." };
      [tm.tiles[i], tm.tiles[j]] = [tm.tiles[j], tm.tiles[i]];
      this.usedSwap = true;
      const sabotage = team !== seat;
      const r = { ok: true, event: { kind: "swap", by: seat, team, i, j, sabotage } };
      this._maybeAutoEnd(r);
      return r;
    }

    if (action.type === "lock") {
      if (this.usedLock) return { ok: false, error: "Lock already used this turn." };
      const { a, b } = action;
      const team = seat; // can only lock on own board
      if (!this._validIdx(a) || !this._validIdx(b)) return { ok: false, error: "Bad tile index." };
      const line = lineBetween(a, b);
      if (!line) return { ok: false, error: "Tiles aren't in a straight line." };
      const tm = this.teams[team];
      const word = line.map(k => tm.tiles[k]).join("").toLowerCase();
      if (word.length < 3) return { ok: false, error: "Words must be 3+ letters." };
      if (!this.dict.has(word)) return { ok: false, error: `"${word.toUpperCase()}" isn't in the dictionary.` };
      // freeze tiles (reusable overlap allowed)
      for (const k of line) if (!tm.locked.includes(k)) tm.locked.push(k);
      const pts = 1 + word.length;
      tm.words.push({ word: word.toUpperCase(), pts });
      tm.score += pts;
      this.usedLock = true;
      const r = { ok: true, event: { kind: "lock", by: seat, team, word: word.toUpperCase(), pts, line } };
      this._maybeAutoEnd(r);
      return r;
    }

    if (action.type === "end") {
      const r = { ok: true, event: { kind: "end", by: seat } };
      this._endTurn(r);
      return r;
    }

    return { ok: false, error: "Unknown action." };
  }

  _validIdx(k) { return Number.isInteger(k) && k >= 0 && k < MAX_INDEX; }

  _maybeAutoEnd(result) {
    if (this.usedSwap && this.usedLock) this._endTurn(result);
  }

  _endTurn(result) {
    this.usedSwap = false;
    this.usedLock = false;
    if (this.turnInRound === 0) {
      this.turnInRound = 1;
      this.cur = this.cur === 0 ? 1 : 0;
    } else {
      if (this.round >= this.totalRounds) {
        this._finish(result);
        return;
      }
      this.round++;
      this.turnInRound = 0;
      this.cur = 0; // Team A starts each round
    }
    result.turnChanged = true;
    result.newTurn = this.cur;
  }

  _finish(result) {
    this.over = true;
    const [A, B] = this.teams;
    this.winner = A.score === B.score ? "tie" : (A.score > B.score ? 0 : 1);
    result.gameOver = true;
    result.winner = this.winner;
  }

  // Full snapshot the clients render from.
  snapshot() {
    return {
      cur: this.cur, round: this.round, totalRounds: this.totalRounds,
      turnInRound: this.turnInRound, TURN_SECONDS: this.TURN_SECONDS,
      over: this.over, winner: this.winner,
      usedSwap: this.usedSwap, usedLock: this.usedLock,
      teams: this.teams.map(t => ({
        name: t.name, tiles: t.tiles.slice(),
        locked: t.locked.slice(), words: t.words.slice(), score: t.score,
      })),
    };
  }
}

module.exports = { Game, lineBetween, ALPHA, GRID_COLS, MAX_INDEX };
