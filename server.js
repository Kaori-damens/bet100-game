"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");
const engine = require("./engine.js");

const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_SEATS = 5;
const MIN_SEATS = 3;
const ROOM_IDLE_TTL_MS = 2 * 60 * 60 * 1000;

function generateRoomCode(rooms) {
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = "";
    for (let i = 0; i < 4; i++) {
      code += ROOM_ALPHABET[crypto.randomInt(0, ROOM_ALPHABET.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return crypto.randomBytes(3).toString("hex").toUpperCase().slice(0, 5);
}

function generateId(bytes = 8) {
  return crypto.randomBytes(bytes).toString("hex");
}

function sanitizeName(raw, fallback) {
  const cleaned = String(raw || "").replace(/\s+/g, " ").trim().slice(0, 18);
  return cleaned || fallback;
}

function makeEmptySessionStats() {
  return { wins: 0, draws: 0, matches: 0, totalScore: 0, totalPlus3: 0, totalClashes: 0 };
}

function makeUniqueName(room, rawName, fallback, excludeSeatId = null) {
  const base = sanitizeName(rawName, fallback);
  const taken = new Set(
    room.seats
      .filter(s => s.id !== excludeSeatId)
      .map(s => s.name.trim().toLowerCase())
  );
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; n <= 99; n++) {
    const suffix = ` ${n}`;
    const candidate = `${base.slice(0, 18 - suffix.length).trim()}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return base;
}

function sendJson(ws, payload) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(payload));
  }
}

function createServer() {
  const rooms = new Map();
  const clientMeta = new WeakMap(); // ws -> { roomCode, seatId }

  const indexHtmlPath = path.join(__dirname, "index.html");
  const engineJsPath = path.join(__dirname, "engine.js");

  const httpServer = http.createServer((req, res) => {
    const reqUrl = (req.url || "/").split("?")[0];

    if (reqUrl === "/health") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
      return;
    }

    if (reqUrl === "/" || reqUrl === "/index.html") {
      fs.readFile(indexHtmlPath, (err, data) => {
        if (err) {
          res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Failed to load index.html");
          return;
        }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
        res.end(data);
      });
      return;
    }

    if (reqUrl === "/engine.js") {
      fs.readFile(engineJsPath, (err, data) => {
        if (err) {
          res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Failed to load engine.js");
          return;
        }
        res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-cache" });
        res.end(data);
      });
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  });

  const wss = new WebSocketServer({ server: httpServer, path: "/ws" });

  function sanitizeRoomFor(room, viewerSeatId) {
    // STRICT ANTI-F12 SECURITY INVARIANT:
    // Never expose any seat token or pendingBets values of other players.
    const seats = room.seats.map((seat, index) => ({
      id: seat.id,
      index,
      name: seat.name,
      isBot: seat.isBot,
      personality: seat.personality,
      connected: seat.isBot ? true : Boolean(seat.connected),
      coins: seat.coins,
      score: seat.score,
      history: seat.history,
      sessionStats: seat.sessionStats,
      hasLocked: room.status === "betting" ? room.pendingBets.has(seat.id) : false
    }));

    const viewerHasLocked = room.status === "betting" && room.pendingBets.has(viewerSeatId);
    const myLockedBet = viewerHasLocked ? room.pendingBets.get(viewerSeatId) : null;
    const hostSeat = room.seats.find(s => s.id === room.hostId);

    return {
      code: room.code,
      hostId: room.hostId,
      hostOnline: hostSeat ? Boolean(hostSeat.connected) : false,
      mySeatId: viewerSeatId,
      status: room.status,
      round: room.round,
      matchCount: room.matchCount,
      seats,
      myLockedBet,
      lastResolution: room.status === "revealed" || room.status === "ended" ? room.lastResolution : null,
      endResult: room.status === "ended" ? room.endResult : null
    };
  }

  function broadcastRoom(room) {
    room.updatedAt = Date.now();
    for (const seat of room.seats) {
      if (!seat.isBot && seat.ws && seat.ws.readyState === 1) {
        sendJson(seat.ws, {
          type: "room_state",
          room: sanitizeRoomFor(room, seat.id)
        });
      }
    }
  }

  function resetMatchSeats(room) {
    room.round = 1;
    room.pendingBets.clear();
    room.lastResolution = null;
    room.endResult = null;
    for (const seat of room.seats) {
      seat.coins = engine.START_COINS;
      seat.score = 0;
      seat.history = [];
    }
  }

  function tryResolveRound(room) {
    if (room.status !== "betting") return;
    const humanSeats = room.seats.filter(s => !s.isBot);
    const allHumansLocked = humanSeats.length > 0 && humanSeats.every(s => room.pendingBets.has(s.id));
    if (!allHumansLocked) return;

    // All humans have locked secretly; now compute bot bets and resolve simultaneously
    const bets = room.seats.map((seat, idx) => {
      if (!seat.isBot) {
        return room.pendingBets.get(seat.id);
      }
      return engine.computeBotBet(idx, room.seats, room.round);
    });

    const resolution = engine.resolveRound(room.seats, bets);
    const endCheck = engine.checkGameEnd(room.seats);

    room.pendingBets.clear();
    room.lastResolution = resolution;

    if (endCheck.ended) {
      room.status = "ended";
      room.endResult = endCheck;
      room.matchCount += 1;
      room.seats.forEach((seat, idx) => {
        seat.sessionStats.matches += 1;
        seat.sessionStats.totalScore += seat.score;
        seat.sessionStats.totalPlus3 += seat.history.filter(h => h.outcome === "win_solo").length;
        seat.sessionStats.totalClashes += seat.history.filter(h => h.outcome === "lose_clash").length;
        if (endCheck.winners.includes(idx)) {
          if (endCheck.isDraw) seat.sessionStats.draws += 1;
          else seat.sessionStats.wins += 1;
        }
      });
    } else {
      room.status = "revealed";
      room.endResult = null;
    }

    broadcastRoom(room);
  }

  function detachClient(ws, removeIfWaiting = false) {
    const meta = clientMeta.get(ws);
    if (!meta) return;
    clientMeta.delete(ws);

    const room = rooms.get(meta.roomCode);
    if (!room) return;
    const seatIdx = room.seats.findIndex(s => s.id === meta.seatId);
    if (seatIdx === -1) return;

    const seat = room.seats[seatIdx];
    if (seat.ws === ws) {
      seat.ws = null;
      seat.connected = false;
    }

    if (removeIfWaiting && room.status === "waiting") {
      room.seats.splice(seatIdx, 1);
      if (room.hostId === seat.id) {
        const nextHuman = room.seats.find(s => !s.isBot);
        room.hostId = nextHuman ? nextHuman.id : null;
      }
      if (!room.seats.some(s => !s.isBot)) {
        rooms.delete(room.code);
        return;
      }
    } else {
      const anyConnectedHuman = room.seats.some(s => !s.isBot && s.connected);
      if (!anyConnectedHuman && room.seats.every(s => s.isBot || !s.connected)) {
        room.updatedAt = Date.now();
      }
    }

    broadcastRoom(room);
  }

  function handleMessage(ws, rawData) {
    let msg;
    try {
      msg = JSON.parse(String(rawData));
    } catch {
      sendJson(ws, { type: "error", message: "Gói tin không hợp lệ." });
      return;
    }
    if (!msg || typeof msg.type !== "string") return;

    if (msg.type === "ping") {
      sendJson(ws, { type: "pong" });
      return;
    }

    if (msg.type === "create_room") {
      detachClient(ws, true);
      const code = generateRoomCode(rooms);
      const seatId = generateId(6);
      const token = generateId(16);
      const seat = {
        id: seatId,
        token,
        name: sanitizeName(msg.name, "Chủ phòng"),
        isBot: false,
        personality: "balanced",
        connected: true,
        ws,
        coins: engine.START_COINS,
        score: 0,
        history: [],
        sessionStats: makeEmptySessionStats()
      };
      const room = {
        code,
        hostId: seatId,
        status: "waiting",
        round: 1,
        matchCount: 0,
        seats: [seat],
        pendingBets: new Map(),
        lastResolution: null,
        endResult: null,
        updatedAt: Date.now()
      };
      rooms.set(code, room);
      clientMeta.set(ws, { roomCode: code, seatId });

      sendJson(ws, {
        type: "joined_room",
        code,
        seatId,
        token,
        room: sanitizeRoomFor(room, seatId)
      });
      return;
    }

    if (msg.type === "join_room") {
      const code = String(msg.code || "").trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        sendJson(ws, { type: "error", message: `Không tìm thấy phòng ${code || ""}.` });
        return;
      }

      // Check reconnect via token
      if (msg.token && typeof msg.token === "string") {
        const existing = room.seats.find(s => !s.isBot && s.token === msg.token);
        if (existing) {
          detachClient(ws, true);
          if (existing.ws && existing.ws !== ws && existing.ws.readyState === 1) {
            clientMeta.delete(existing.ws);
            existing.ws.close(1000, "Reconnected elsewhere");
          }
          existing.ws = ws;
          existing.connected = true;
          clientMeta.set(ws, { roomCode: code, seatId: existing.id });
          sendJson(ws, {
            type: "joined_room",
            code,
            seatId: existing.id,
            token: existing.token,
            room: sanitizeRoomFor(room, existing.id)
          });
          broadcastRoom(room);
          return;
        }
      }

      if (room.status !== "waiting") {
        sendJson(ws, { type: "error", message: "Phòng này đang trong ván đấu, không thể vào thêm." });
        return;
      }
      if (room.seats.length >= MAX_SEATS) {
        sendJson(ws, { type: "error", message: `Phòng đã đủ tối đa ${MAX_SEATS} người chơi.` });
        return;
      }

      detachClient(ws, true);
      const seatId = generateId(6);
      const token = generateId(16);
      const seat = {
        id: seatId,
        token,
        name: makeUniqueName(room, msg.name, `Người chơi ${room.seats.length + 1}`),
        isBot: false,
        personality: "balanced",
        connected: true,
        ws,
        coins: engine.START_COINS,
        score: 0,
        history: [],
        sessionStats: makeEmptySessionStats()
      };
      room.seats.push(seat);
      clientMeta.set(ws, { roomCode: code, seatId });

      sendJson(ws, {
        type: "joined_room",
        code,
        seatId,
        token,
        room: sanitizeRoomFor(room, seatId)
      });
      broadcastRoom(room);
      return;
    }

    // All subsequent actions require an active room membership
    const meta = clientMeta.get(ws);
    if (!meta) {
      sendJson(ws, { type: "error", message: "Bạn chưa ở trong phòng nào." });
      return;
    }
    const room = rooms.get(meta.roomCode);
    if (!room) {
      sendJson(ws, { type: "error", message: "Phòng không còn tồn tại." });
      return;
    }

    if (msg.type === "leave_room") {
      detachClient(ws, true);
      sendJson(ws, { type: "left_room" });
      return;
    }

    const isHost = room.hostId === meta.seatId;

    if (msg.type === "add_bot") {
      if (!isHost) {
        sendJson(ws, { type: "error", message: "Chỉ chủ phòng mới có thể thêm Bot." });
        return;
      }
      if (room.status !== "waiting") {
        sendJson(ws, { type: "error", message: "Chỉ thêm Bot khi ở phòng chờ." });
        return;
      }
      if (room.seats.length >= MAX_SEATS) {
        sendJson(ws, { type: "error", message: `Phòng đã đủ tối đa ${MAX_SEATS} người.` });
        return;
      }
      const pKey = engine.PERSONALITIES[msg.personality] ? msg.personality : "balanced";
      const pInfo = engine.PERSONALITIES[pKey];
      const botName = makeUniqueName(room, pInfo.defaultName, pInfo.defaultName);
      room.seats.push({
        id: generateId(6),
        token: null,
        name: botName,
        isBot: true,
        personality: pKey,
        connected: true,
        ws: null,
        coins: engine.START_COINS,
        score: 0,
        history: [],
        sessionStats: makeEmptySessionStats()
      });
      broadcastRoom(room);
      return;
    }

    if (msg.type === "rename") {
      if (room.status !== "waiting") {
        sendJson(ws, { type: "error", message: "Chỉ đổi tên được khi ở phòng chờ." });
        return;
      }
      const seat = room.seats.find(s => s.id === meta.seatId);
      if (!seat || seat.isBot) return;
      seat.name = makeUniqueName(room, msg.name, seat.name, seat.id);
      broadcastRoom(room);
      return;
    }

    if (msg.type === "remove_seat") {
      if (!isHost) {
        sendJson(ws, { type: "error", message: "Chỉ chủ phòng mới có quyền xóa người chơi." });
        return;
      }
      if (room.status !== "waiting") {
        sendJson(ws, { type: "error", message: "Không thể xóa người chơi khi đang đấu." });
        return;
      }
      if (msg.seatId === meta.seatId) {
        sendJson(ws, { type: "error", message: "Không thể tự xóa chính mình." });
        return;
      }
      const idx = room.seats.findIndex(s => s.id === msg.seatId);
      if (idx === -1) return;
      const [removed] = room.seats.splice(idx, 1);
      if (removed && !removed.isBot && removed.ws) {
        clientMeta.delete(removed.ws);
        sendJson(removed.ws, { type: "kicked", message: "Bạn đã được chủ phòng mời ra khỏi bàn." });
      }
      broadcastRoom(room);
      return;
    }

    if (msg.type === "start_game") {
      if (!isHost) {
        sendJson(ws, { type: "error", message: "Chỉ chủ phòng mới có thể bắt đầu ván." });
        return;
      }
      if (room.status !== "waiting") return;
      if (room.seats.length < MIN_SEATS || room.seats.length > MAX_SEATS) {
        sendJson(ws, { type: "error", message: `Cần từ ${MIN_SEATS} đến ${MAX_SEATS} người chơi để bắt đầu.` });
        return;
      }
      resetMatchSeats(room);
      room.status = "betting";
      broadcastRoom(room);
      return;
    }

    if (msg.type === "submit_bet") {
      if (room.status !== "betting") {
        sendJson(ws, { type: "error", message: "Hiện không phải lúc đặt cược." });
        return;
      }
      const seat = room.seats.find(s => s.id === meta.seatId);
      if (!seat || seat.isBot) return;
      if (room.pendingBets.has(seat.id)) {
        sendJson(ws, { type: "error", message: "Bạn đã chốt cược lượt này rồi." });
        return;
      }

      const bet = Number(msg.bet);
      if (!Number.isInteger(bet) || bet < 0 || bet > seat.coins) {
        sendJson(ws, { type: "error", message: `Mức cược phải là số nguyên từ 0 đến ${seat.coins}.` });
        return;
      }

      room.pendingBets.set(seat.id, bet);
      broadcastRoom(room);
      tryResolveRound(room);
      return;
    }

    if (msg.type === "next_round") {
      if (room.status !== "revealed") return;
      const hostSeat = room.seats.find(s => s.id === room.hostId);
      const hostOnline = hostSeat && hostSeat.connected;
      if (!isHost && hostOnline) {
        sendJson(ws, { type: "error", message: "Đang chờ chủ phòng sang Round tiếp theo." });
        return;
      }
      room.round += 1;
      room.pendingBets.clear();
      room.lastResolution = null;
      room.status = "betting";
      broadcastRoom(room);
      return;
    }

    if (msg.type === "rematch") {
      const hostSeat = room.seats.find(s => s.id === room.hostId);
      const hostOnline = hostSeat && hostSeat.connected;
      if (!isHost && hostOnline) {
        sendJson(ws, { type: "error", message: "Chỉ chủ phòng mới có thể chơi lại." });
        return;
      }
      if (room.status !== "ended") return;
      resetMatchSeats(room);
      room.status = "betting";
      broadcastRoom(room);
      return;
    }

    if (msg.type === "back_to_waiting") {
      const hostSeat = room.seats.find(s => s.id === room.hostId);
      const hostOnline = hostSeat && hostSeat.connected;
      if (!isHost && hostOnline) {
        sendJson(ws, { type: "error", message: "Chỉ chủ phòng mới có thể về phòng chờ." });
        return;
      }
      if (room.status !== "ended") return;
      resetMatchSeats(room);
      room.status = "waiting";
      broadcastRoom(room);
      return;
    }
  }

  wss.on("connection", ws => {
    ws.isAlive = true;
    ws.on("pong", () => { ws.isAlive = true; });
    ws.on("message", data => {
      ws.isAlive = true;
      handleMessage(ws, data);
    });
    ws.on("close", () => detachClient(ws, false));
    ws.on("error", () => detachClient(ws, false));
  });

  const heartbeatTimer = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        try { ws.terminate(); } catch {}
        continue;
      }
      ws.isAlive = false;
      try { ws.ping(); } catch {}
    }
  }, 25 * 1000);
  if (typeof heartbeatTimer.unref === "function") heartbeatTimer.unref();

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms.entries()) {
      const anyConnected = room.seats.some(s => !s.isBot && s.connected);
      if (!anyConnected && now - room.updatedAt > ROOM_IDLE_TTL_MS) {
        rooms.delete(code);
      }
    }
  }, 5 * 60 * 1000);
  if (typeof cleanupTimer.unref === "function") cleanupTimer.unref();

  wss.on("close", () => {
    clearInterval(heartbeatTimer);
    clearInterval(cleanupTimer);
  });

  return { httpServer, wss, rooms };
}

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 3000;
  const { httpServer } = createServer();
  httpServer.listen(PORT, () => {
    console.log(`Bet100 WebSocket server listening on http://localhost:${PORT}`);
  });
}

module.exports = { createServer };
