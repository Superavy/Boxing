const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");

const overlay = document.getElementById("overlay");
const titleText = document.getElementById("title-text");
const statusEl = document.getElementById("status");
const menuButtons = document.getElementById("menu-buttons");
const endButtons = document.getElementById("end-buttons");
const shareBox = document.getElementById("share-box");
const shareUrlInput = document.getElementById("share-url");

const btnCpu = document.getElementById("btn-cpu");
const btnHost = document.getElementById("btn-host");
const btnCopy = document.getElementById("btn-copy");
const btnRematch = document.getElementById("btn-rematch");
const btnMenu = document.getElementById("btn-menu");

const W = 960;
const H = 540;
const RING_LEFT = 330;
const RING_RIGHT = 630;
const GROUND_Y = 465;
const FIGHTER_SCALE = 0.24;
const FRAMES = 6; // 0:Idle, 1:Walk, 2:Punch, 3:Block, 4:Hurt, 5:KO

const assets = {
  stage: new Image(),
  red: null,
  blue: null,
};

let assetsReady = false;
let mode = "menu"; // "menu" | "cpu" | "pvp-host" | "pvp-guest"
let gameState = "idle"; // "idle" | "playing" | "over"
let winner = null;

let peer = null;
let conn = null;
let lastTime = 0;

// Local input
const localInput = { left: false, right: false, punch: false, block: false };
const remoteInput = { left: false, right: false, punch: false, block: false };

function makeFighter(x, facing, name, color) {
  return {
    name,
    color,
    x,
    facing, // 1 = right, -1 = left
    hp: 100,
    maxHp: 100,
    state: "idle", // idle | walk | punch | block | hurt | ko
    frame: 0,
    stateTimer: 0,
    punchCooldown: 0,
    didHit: false,
  };
}

let p1 = makeFighter(360, 1, "RED", "#ef4444");
let p2 = makeFighter(600, -1, "BLUE", "#3b82f6");

// Remove near-white background from sprite sheets so they sit cleanly on the ring
function stripWhiteBg(img) {
  const off = document.createElement("canvas");
  off.width = img.naturalWidth || img.width;
  off.height = img.naturalHeight || img.height;
  const octx = off.getContext("2d");
  octx.drawImage(img, 0, 0);
  const data = octx.getImageData(0, 0, off.width, off.height);
  const d = data.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    if (r > 235 && g > 235 && b > 235) {
      d[i + 3] = 0;
    }
  }
  octx.putImageData(data, 0, 0);
  return off;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to load " + src));
    img.src = src;
  });
}

async function initAssets() {
  try {
    const [stage, redImg, blueImg] = await Promise.all([
      loadImage("./assets/images/stage_bridge.jpeg"),
      loadImage("./assets/images/boxer_red.png"),
      loadImage("./assets/images/boxer_blue.png"),
    ]);
    assets.stage = stage;
    assets.red = stripWhiteBg(redImg);
    assets.blue = stripWhiteBg(blueImg);
    assetsReady = true;
    btnCpu.disabled = false;
    btnHost.disabled = false;
    statusEl.textContent = "Choose a mode to start.";

    // Auto-join if URL has ?room=...
    const roomId = new URLSearchParams(window.location.search).get("room");
    if (roomId) {
      joinRoom(roomId);
    }
  } catch (err) {
    statusEl.textContent = "Missing image in assets/images/. Check filenames & case.";
    console.error(err);
  }
}

function resetMatch() {
  p1 = makeFighter(360, 1, "RED", "#ef4444");
  p2 = makeFighter(600, -1, "BLUE", "#3b82f6");
  winner = null;
  gameState = "playing";
  overlay.classList.add("hidden");
  endButtons.style.display = "none";
  shareBox.classList.remove("show");
}

function endMatch(winText) {
  gameState = "over";
  winner = winText;
  titleText.textContent = winText;
  statusEl.textContent = "Match Over";
  menuButtons.style.display = "none";
  endButtons.style.display = "flex";
  overlay.classList.remove("hidden");
}

// --- Input ---
function setKey(code, pressed) {
  if (code === "ArrowLeft" || code === "KeyA") localInput.left = pressed;
  if (code === "ArrowRight" || code === "KeyD") localInput.right = pressed;
  if (code === "KeyJ" || code === "KeyZ" || code === "Space") localInput.punch = pressed;
  if (code === "KeyK" || code === "KeyX" || code === "ShiftLeft") localInput.block = pressed;
}

window.addEventListener("keydown", (e) => setKey(e.code, true));
window.addEventListener("keyup", (e) => setKey(e.code, false));

document.querySelectorAll(".tbtn").forEach((btn) => {
  const key = btn.dataset.key;
  const down = (e) => { e.preventDefault(); localInput[key] = true; };
  const up = (e) => { e.preventDefault(); localInput[key] = false; };
  btn.addEventListener("touchstart", down, { passive: false });
  btn.addEventListener("touchend", up, { passive: false });
  btn.addEventListener("mousedown", down);
  btn.addEventListener("mouseup", up);
  btn.addEventListener("mouseleave", up);
});

// --- PeerJS 1v1 Link Share ---
function cleanupPeer() {
  if (conn) { try { conn.close(); } catch {} conn = null; }
  if (peer) { try { peer.destroy(); } catch {} peer = null; }
}

function hostRoom() {
  cleanupPeer();
  mode = "pvp-host";
  menuButtons.style.display = "none";
  statusEl.textContent = "Creating room link...";

  peer = new Peer();
  peer.on("open", (id) => {
    const url = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(id)}`;
    shareUrlInput.value = url;
    shareBox.classList.add("show");
    statusEl.textContent = "Share this link with Player 2. Waiting...";
  });

  peer.on("connection", (c) => {
    conn = c;
    conn.on("data", (msg) => {
      if (msg.type === "input") Object.assign(remoteInput, msg.data);
      if (msg.type === "rematch") resetMatch();
    });
    conn.on("open", () => {
      resetMatch();
    });
    conn.on("close", () => {
      if (gameState === "playing") endMatch("Opponent Left");
    });
  });

  peer.on("error", (err) => {
    statusEl.textContent = "Connection error: " + err.type;
  });
}

function joinRoom(roomId) {
  cleanupPeer();
  mode = "pvp-guest";
  menuButtons.style.display = "none";
  statusEl.textContent = "Connecting to Player 1...";

  peer = new Peer();
  peer.on("open", () => {
    conn = peer.connect(roomId);
    conn.on("open", () => {
      statusEl.textContent = "Connected! Starting...";
    });
    conn.on("data", (msg) => {
      if (msg.type === "state") {
        Object.assign(p1, msg.p1);
        Object.assign(p2, msg.p2);
        if (msg.gameState === "playing" && gameState !== "playing") {
          gameState = "playing";
          overlay.classList.add("hidden");
        } else if (msg.gameState === "over" && gameState !== "over") {
          endMatch(msg.winner);
        }
      }
    });
    conn.on("close", () => {
      if (gameState === "playing") endMatch("Host Disconnected");
    });
  });

  peer.on("error", (err) => {
    statusEl.textContent = "Could not join room: " + err.type;
    menuButtons.style.display = "flex";
  });
}

// --- CPU AI ---
function getCpuInput() {
  const dist = Math.abs(p1.x - p2.x);
  const input = { left: false, right: false, punch: false, block: false };
  if (p2.state === "hurt" || p2.state === "ko") return input;

  if (dist > 110) {
    if (p1.x < p2.x) input.left = true;
    else input.right = true;
  } else {
    if (p1.state === "punch" && Math.random() < 0.35) {
      input.block = true;
    } else if (p2.punchCooldown <= 0 && Math.random() < 0.04) {
      input.punch = true;
    }
  }
  return input;
}

// --- Simulation ---
function updateFighter(f, opp, input, dt) {
  if (f.punchCooldown > 0) f.punchCooldown -= dt;
  if (f.stateTimer > 0) f.stateTimer -= dt;

  if (f.state === "ko") {
    f.frame = 5;
    return;
  }

  f.facing = opp.x >= f.x ? 1 : -1;

  if (f.state === "hurt") {
    f.frame = 4;
    if (f.stateTimer <= 0) f.state = "idle";
    return;
  }

  if (f.state === "punch") {
    f.frame = 2;
    if (!f.didHit && f.stateTimer < 0.16 && f.stateTimer > 0.06) {
      const dist = Math.abs(f.x - opp.x);
      if (dist < 130 && opp.state !== "ko") {
        f.didHit = true;
        const blocked = opp.state === "block";
        const dmg = blocked ? 3 : 12;
        opp.hp = Math.max(0, opp.hp - dmg);
        if (!blocked) {
          opp.state = "hurt";
          opp.stateTimer = 0.25;
          opp.x += f.facing * 26;
          opp.x = Math.max(RING_LEFT, Math.min(RING_RIGHT, opp.x));
        }
        if (opp.hp <= 0) {
          opp.state = "ko";
          opp.frame = 5;
          endMatch(`${f.name} WINS!`);
        }
      }
    }
    if (f.stateTimer <= 0) f.state = "idle";
    return;
  }

  if (input.punch && f.punchCooldown <= 0) {
    f.state = "punch";
    f.stateTimer = 0.24;
    f.punchCooldown = 0.42;
    f.didHit = false;
    f.frame = 2;
    return;
  }

  if (input.block) {
    f.state = "block";
    f.frame = 3;
    return;
  }

  const speed = 220;
  let moved = false;
  if (input.left) { f.x -= speed * dt; moved = true; }
  if (input.right) { f.x += speed * dt; moved = true; }
  f.x = Math.max(RING_LEFT, Math.min(RING_RIGHT, f.x));

  f.state = moved ? "walk" : "idle";
  f.frame = moved ? 1 : 0;
}

// --- Rendering ---
function drawFighter(f, sheet) {
  if (!sheet) return;
  const fw = sheet.width / FRAMES;
  const fh = sheet.height;

  // Trim outer padding and bottom label row inside each frame
  const sx = f.frame * fw + fw * 0.08;
  const sy = fh * 0.24;
  const sw = fw * 0.84;
  const sh = fh * 0.56;

  const targetHeight = 175;
  const aspect = sw / sh;
  const dh = targetHeight;
  const dw = dh * aspect;

  ctx.save();
  ctx.translate(f.x, GROUND_Y);
  ctx.scale(f.facing, 1);
  ctx.drawImage(sheet, sx, sy, sw, sh, -dw / 2, -dh, dw, dh);
  ctx.restore();
}
}

function drawHUD() {
  const barW = 340;
  const barH = 22;

  ctx.fillStyle = "rgba(0,0,0,0.6)";
  ctx.fillRect(30, 24, barW, barH);
  ctx.fillStyle = "#ef4444";
  ctx.fillRect(30, 24, (p1.hp / p1.maxHp) * barW, barH);
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2;
  ctx.strokeRect(30, 24, barW, barH);

  ctx.fillStyle = "rgba(0,0,0,0.6)";
  ctx.fillRect(W - 30 - barW, 24, barW, barH);
  const p2w = (p2.hp / p2.maxHp) * barW;
  ctx.fillStyle = "#3b82f6";
  ctx.fillRect(W - 30 - p2w, 24, p2w, barH);
  ctx.strokeRect(W - 30 - barW, 24, barW, barH);

  ctx.fillStyle = "#fff";
  ctx.font = "bold 16px system-ui, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText("RED", 36, 66);
  ctx.textAlign = "right";
  ctx.fillText(mode === "cpu" ? "BLUE (CPU)" : "BLUE", W - 36, 66);
}

function render() {
  ctx.clearRect(0, 0, W, H);
  if (assets.stage.complete && assets.stage.naturalWidth > 0) {
    ctx.drawImage(assets.stage, 0, 0, W, H);
  }
  drawFighter(p1, assets.red);
  drawFighter(p2, assets.blue);
  drawHUD();
}

function loop(ts) {
  const dt = Math.min(0.05, (ts - lastTime) / 1000 || 0);
  lastTime = ts;

  if (gameState === "playing") {
    if (mode === "pvp-guest") {
      if (conn && conn.open) {
        conn.send({ type: "input", data: localInput });
      }
    } else {
      const p2Input = mode === "cpu" ? getCpuInput() : remoteInput;
      updateFighter(p1, p2, localInput, dt);
      updateFighter(p2, p1, p2Input, dt);

      if (mode === "pvp-host" && conn && conn.open) {
        conn.send({ type: "state", p1, p2, gameState, winner });
      }
    }
  }

  render();
  requestAnimationFrame(loop);
}

// --- UI Events ---
btnCpu.addEventListener("click", () => {
  cleanupPeer();
  mode = "cpu";
  resetMatch();
});

btnHost.addEventListener("click", hostRoom);

btnCopy.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(shareUrlInput.value);
    btnCopy.textContent = "Copied!";
    setTimeout(() => (btnCopy.textContent = "Copy Link"), 1500);
  } catch {
    shareUrlInput.select();
    document.execCommand("copy");
  }
});

btnRematch.addEventListener("click", () => {
  if (mode === "pvp-guest" && conn && conn.open) {
    conn.send({ type: "rematch" });
  } else {
    resetMatch();
    if (mode === "pvp-host" && conn && conn.open) {
      conn.send({ type: "state", p1, p2, gameState, winner });
    }
  }
});

btnMenu.addEventListener("click", () => {
  cleanupPeer();
  window.history.replaceState({}, "", window.location.pathname);
  mode = "menu";
  gameState = "idle";
  titleText.textContent = "Bridge Boxing";
  statusEl.textContent = "Choose a mode to start.";
  menuButtons.style.display = "flex";
  endButtons.style.display = "none";
  shareBox.classList.remove("show");
  overlay.classList.remove("hidden");
});

initAssets();
requestAnimationFrame(loop);
