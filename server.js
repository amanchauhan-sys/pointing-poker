const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, "public")));

// rooms: { roomId: { name, facilitator (socketId), members: { socketId: { name, vote } }, revealed: bool, currentTicket: string } }
const rooms = {};

function generateRoomCode() {
  return crypto.randomBytes(3).toString("hex").toUpperCase();
}

function getRoomState(room) {
  const members = Object.entries(room.members).map(([id, m]) => ({
    id,
    name: m.name,
    voted: m.vote !== null,
    vote: room.revealed ? m.vote : null,
    isFacilitator: id === room.facilitator,
  }));

  let stats = null;
  if (room.revealed) {
    const numericVotes = Object.values(room.members)
      .map((m) => m.vote)
      .filter((v) => v !== null && v !== "?" && v !== "Pass")
      .map(Number);

    if (numericVotes.length > 0) {
      const avg = numericVotes.reduce((a, b) => a + b, 0) / numericVotes.length;
      const counts = {};
      numericVotes.forEach((v) => (counts[v] = (counts[v] || 0) + 1));
      const maxCount = Math.max(...Object.values(counts));
      const mode = Object.entries(counts)
        .filter(([, c]) => c === maxCount)
        .map(([v]) => Number(v));
      const allSame = numericVotes.every((v) => v === numericVotes[0]);

      stats = {
        average: Math.round(avg * 10) / 10,
        mode,
        consensus: allSame,
        totalVotes: Object.values(room.members).filter((m) => m.vote !== null).length,
        totalMembers: Object.keys(room.members).length,
      };
    }
  }

  return {
    roomId: room.roomId,
    roomName: room.name,
    members,
    revealed: room.revealed,
    currentTicket: room.currentTicket,
    stats,
  };
}

io.on("connection", (socket) => {
  let currentRoom = null;

  socket.on("create-room", ({ roomName, userName }, cb) => {
    const roomId = generateRoomCode();
    rooms[roomId] = {
      roomId,
      name: roomName || "Refinement Session",
      facilitator: socket.id,
      members: {
        [socket.id]: { name: userName, vote: null },
      },
      revealed: false,
      currentTicket: "",
    };
    currentRoom = roomId;
    socket.join(roomId);
    cb({ ok: true, roomId });
    io.to(roomId).emit("room-update", getRoomState(rooms[roomId]));
  });

  socket.on("join-room", ({ roomId, userName }, cb) => {
    const code = roomId.toUpperCase();
    const room = rooms[code];
    if (!room) return cb({ ok: false, error: "Room not found" });

    room.members[socket.id] = { name: userName, vote: null };
    currentRoom = code;
    socket.join(code);
    cb({ ok: true, roomId: code });
    io.to(code).emit("room-update", getRoomState(room));
  });

  socket.on("vote", (value) => {
    const room = rooms[currentRoom];
    if (!room || room.revealed) return;
    if (room.members[socket.id]) {
      room.members[socket.id].vote = value;
      io.to(currentRoom).emit("room-update", getRoomState(room));
    }
  });

  socket.on("reveal", () => {
    const room = rooms[currentRoom];
    if (!room || socket.id !== room.facilitator) return;
    room.revealed = true;
    io.to(currentRoom).emit("room-update", getRoomState(room));
  });

  socket.on("reset", () => {
    const room = rooms[currentRoom];
    if (!room || socket.id !== room.facilitator) return;
    room.revealed = false;
    Object.values(room.members).forEach((m) => (m.vote = null));
    io.to(currentRoom).emit("room-update", getRoomState(room));
  });

  socket.on("set-ticket", (ticket) => {
    const room = rooms[currentRoom];
    if (!room || socket.id !== room.facilitator) return;
    room.currentTicket = ticket;
    io.to(currentRoom).emit("room-update", getRoomState(room));
  });

  socket.on("disconnect", () => {
    if (!currentRoom || !rooms[currentRoom]) return;
    const room = rooms[currentRoom];
    delete room.members[socket.id];

    if (Object.keys(room.members).length === 0) {
      delete rooms[currentRoom];
      return;
    }

    // Transfer facilitator if they left
    if (room.facilitator === socket.id) {
      room.facilitator = Object.keys(room.members)[0];
    }
    io.to(currentRoom).emit("room-update", getRoomState(room));
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Pointing Poker running at http://localhost:${PORT}`);
});
