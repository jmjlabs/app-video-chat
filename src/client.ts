import { evaluateIncomingSdpCollision, isPolitePeer } from "./negotiation";
import type { MediaTrackState, ServerSignalMessage } from "./types";

function createSyntheticCameraStream(label: string, accentHex: string): MediaStream {
  const c = document.createElement("canvas");
  c.width = 640;
  c.height = 400;
  const ctx = c.getContext("2d")!;

  let angle = 0;
  window.setInterval(() => {
    angle += 0.06;
    ctx.fillStyle = "#111312";
    ctx.fillRect(0, 0, c.width, c.height);

    ctx.strokeStyle = "#262B29";
    for (let x = 0; x < c.width; x += 40) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, c.height);
      ctx.stroke();
    }

    const cx = c.width / 2 + Math.cos(angle) * 70;
    const cy = c.height / 2 + Math.sin(angle * 1.3) * 42;
    ctx.fillStyle = accentHex;
    ctx.beginPath();
    ctx.arc(cx, cy, 44, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#FAF9F6";
    ctx.font = '700 20px ui-monospace, "SFMono-Regular", Menlo, monospace';
    ctx.fillText(label, 24, 42);
    ctx.font = '400 13px ui-monospace, "SFMono-Regular", Menlo, monospace';
    ctx.fillStyle = "#56C29C";
    ctx.fillText(`WebRTC Live Frame ${new Date().toISOString().slice(11, 22)}`, 24, 68);
  }, 50);

  return c.captureStream(20);
}

interface SignalAdapter {
  readonly modeLabel: string;
  send(msg: Record<string, unknown>): void;
  close(): void;
}

async function connectSignaling(
  roomId: string,
  selfIdHint: string,
  onMessage: (msg: ServerSignalMessage) => void
): Promise<SignalAdapter> {
  // 1. Probe Bun WebSocket signaling endpoint (/ws)
  try {
    const health = await fetch("./health", { cache: "no-store" });
    if (health.ok && (health.headers.get("content-type") ?? "").includes("application/json")) {
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error("WS failed"));
      });
      ws.onmessage = (ev) => {
        onMessage(JSON.parse(String(ev.data)) as ServerSignalMessage);
      };
      return {
        modeLabel: "Signaling: Bun Native WebSocket (/ws)",
        send: (msg) => ws.send(JSON.stringify(msg)),
        close: () => ws.close(),
      };
    }
  } catch {
    // Fall through to serverless BroadcastChannel mesh for GitHub Pages!
  }

  // 2. Serverless BroadcastChannel P2P Signaling Mesh (works across browser tabs AND in-page loopback!)
  const channel = new BroadcastChannel(`jmjlabs-webrtc-room-${roomId}`);
  const knownPeers = new Map<string, string>();

  channel.onmessage = (ev) => {
    const packet = ev.data as Record<string, unknown>;
    if (!packet || packet.from === selfIdHint) return;

    if (packet.kind === "hello") {
      const remoteId = String(packet.from);
      const remoteName = String(packet.displayName);
      if (!knownPeers.has(remoteId)) {
        knownPeers.set(remoteId, remoteName);
        onMessage({
          type: "peer-joined",
          peer: {
            peerId: remoteId,
            displayName: remoteName,
            joinedAt: Date.now(),
            media: { audioEnabled: true, videoEnabled: true, screenSharing: false },
          },
          polite: isPolitePeer(selfIdHint, remoteId),
        });
      }
      // Reply with welcome-ack so newcomer discovers us too
      channel.postMessage({
        kind: "hello-ack",
        from: selfIdHint,
        to: remoteId,
        displayName: packet.replyName ?? "Peer",
      });
    } else if (packet.kind === "hello-ack" && packet.to === selfIdHint) {
      const remoteId = String(packet.from);
      const remoteName = String(packet.displayName);
      if (!knownPeers.has(remoteId)) {
        knownPeers.set(remoteId, remoteName);
        onMessage({
          type: "peer-joined",
          peer: {
            peerId: remoteId,
            displayName: remoteName,
            joinedAt: Date.now(),
            media: { audioEnabled: true, videoEnabled: true, screenSharing: false },
          },
          polite: isPolitePeer(selfIdHint, remoteId),
        });
      }
    } else if (packet.kind === "bye") {
      const remoteId = String(packet.from);
      knownPeers.delete(remoteId);
      onMessage({ type: "peer-left", peerId: remoteId });
    } else if (packet.kind === "sdp" && packet.to === selfIdHint) {
      const remoteId = String(packet.from);
      onMessage({
        type: "sdp",
        fromPeerId: remoteId,
        polite: isPolitePeer(selfIdHint, remoteId),
        description: packet.description as { type: "offer" | "answer"; sdp: string },
      });
    } else if (packet.kind === "ice" && packet.to === selfIdHint) {
      onMessage({
        type: "ice",
        fromPeerId: String(packet.from),
        candidate: packet.candidate as Record<string, unknown>,
      });
    } else if (packet.kind === "chat") {
      onMessage({
        type: "chat",
        fromPeerId: String(packet.from),
        displayName: String(packet.displayName),
        text: String(packet.text),
        timestamp: Date.now(),
      });
    }
  };

  let myName = "Peer";

  return {
    modeLabel: "Signaling: Serverless BroadcastChannel Mesh (Pages)",
    send: (msg) => {
      if (msg.type === "join") {
        myName = String(msg.displayName);
        onMessage({
          type: "welcome",
          selfPeerId: selfIdHint,
          roomId,
          peers: [],
        });
        channel.postMessage({ kind: "hello", from: selfIdHint, displayName: myName });
      } else if (msg.type === "sdp") {
        channel.postMessage({
          kind: "sdp",
          from: selfIdHint,
          to: msg.targetPeerId,
          description: msg.description,
        });
      } else if (msg.type === "ice") {
        channel.postMessage({
          kind: "ice",
          from: selfIdHint,
          to: msg.targetPeerId,
          candidate: msg.candidate,
        });
      } else if (msg.type === "chat") {
        onMessage({
          type: "chat",
          fromPeerId: selfIdHint,
          displayName: myName,
          text: String(msg.text),
          timestamp: Date.now(),
        });
        channel.postMessage({
          kind: "chat",
          from: selfIdHint,
          displayName: myName,
          text: msg.text,
        });
      }
    },
    close: () => {
      channel.postMessage({ kind: "bye", from: selfIdHint });
      channel.close();
    },
  };
}

interface PeerLink {
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  tileEl: HTMLElement;
}

async function bootstrap(): Promise<void> {
  const transportPill = document.getElementById("transport-pill");
  const joinForm = document.getElementById("join-form") as HTMLFormElement | null;
  const roomInput = document.getElementById("room-input") as HTMLInputElement | null;
  const nameInput = document.getElementById("name-input") as HTMLInputElement | null;
  const sourceSelect = document.getElementById("media-source-select") as HTMLSelectElement | null;
  const joinBtn = document.getElementById("join-btn") as HTMLButtonElement | null;
  const loopbackBtn = document.getElementById("loopback-btn") as HTMLButtonElement | null;
  const leaveBtn = document.getElementById("leave-btn") as HTMLButtonElement | null;

  const muteAudioBtn = document.getElementById("mute-audio-btn") as HTMLButtonElement | null;
  const muteVideoBtn = document.getElementById("mute-video-btn") as HTMLButtonElement | null;
  const videoGrid = document.getElementById("video-grid");
  const localVideo = document.getElementById("local-video") as HTMLVideoElement | null;
  const localLabel = document.getElementById("local-label");
  const chatLog = document.getElementById("chat-log");
  const chatForm = document.getElementById("chat-form") as HTMLFormElement | null;
  const chatInput = document.getElementById("chat-input") as HTMLInputElement | null;
  const chatSendBtn = document.getElementById("chat-send-btn") as HTMLButtonElement | null;

  let adapter: SignalAdapter | null = null;
  let localStream: MediaStream | null = null;
  const peers = new Map<string, PeerLink>();
  let mediaState: MediaTrackState = {
    audioEnabled: true,
    videoEnabled: true,
    screenSharing: false,
  };
  let loopbackAdapter: SignalAdapter | null = null;
  let loopbackPc: RTCPeerConnection | null = null;

  const appendLog = (text: string, isSystem = false): void => {
    if (!chatLog) return;
    const div = document.createElement("div");
    if (isSystem) div.className = "log-sys";
    div.textContent = text;
    chatLog.appendChild(div);
    chatLog.scrollTop = chatLog.scrollHeight;
  };

  const ensurePeerConnection = (remoteId: string, displayName: string, polite: boolean): PeerLink => {
    const existing = peers.get(remoteId);
    if (existing) return existing;

    const pc = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    });

    const tile = document.createElement("div");
    tile.className = "video-tile";
    const vid = document.createElement("video");
    vid.autoplay = true;
    vid.playsInline = true;
    const badge = document.createElement("div");
    badge.className = "tile-badge";
    badge.textContent = `${displayName} (${polite ? "Polite" : "Impolite"} Link)`;
    tile.append(vid, badge);
    videoGrid?.appendChild(tile);

    const link: PeerLink = { pc, polite, makingOffer: false, tileEl: tile };
    peers.set(remoteId, link);

    if (localStream) {
      for (const track of localStream.getTracks()) {
        pc.addTrack(track, localStream);
      }
    }

    pc.ontrack = (ev) => {
      if (ev.streams[0]) {
        vid.srcObject = ev.streams[0];
      }
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate && adapter) {
        adapter.send({
          type: "ice",
          targetPeerId: remoteId,
          candidate: ev.candidate.toJSON() as unknown as Record<string, unknown>,
        });
      }
    };

    pc.onnegotiationneeded = async () => {
      try {
        link.makingOffer = true;
        await pc.setLocalDescription();
        if (pc.localDescription && adapter) {
          adapter.send({
            type: "sdp",
            targetPeerId: remoteId,
            description: {
              type: pc.localDescription.type as "offer" | "answer",
              sdp: pc.localDescription.sdp,
            },
          });
        }
      } finally {
        link.makingOffer = false;
      }
    };

    return link;
  };

  const handleServerSignal = async (msg: ServerSignalMessage): Promise<void> => {
    switch (msg.type) {
      case "welcome":
        appendLog(`Joined room '${msg.roomId}' as ${msg.selfPeerId}`, true);
        for (const p of msg.peers) {
          ensurePeerConnection(p.peerId, p.displayName, p.polite);
        }
        break;

      case "peer-joined":
        appendLog(`Peer '${msg.peer.displayName}' joined (${msg.polite ? "polite" : "impolite"} role)`, true);
        ensurePeerConnection(msg.peer.peerId, msg.peer.displayName, msg.polite);
        break;

      case "peer-left": {
        const link = peers.get(msg.peerId);
        if (link) {
          link.pc.close();
          link.tileEl.remove();
          peers.delete(msg.peerId);
          appendLog(`Peer ${msg.peerId} disconnected`, true);
        }
        break;
      }

      case "sdp": {
        const link = ensurePeerConnection(msg.fromPeerId, msg.fromPeerId, msg.polite);
        const sigState =
          link.pc.signalingState === "have-local-offer"
            ? "have-local-offer"
            : link.pc.signalingState === "have-remote-offer"
              ? "have-remote-offer"
              : "stable";

        const decision = evaluateIncomingSdpCollision({
          descriptionType: msg.description.type,
          polite: link.polite,
          makingOffer: link.makingOffer,
          signalingState: sigState,
        });

        if (decision === "IGNORE_COLLISION") {
          appendLog(`Ignored colliding SDP offer from ${msg.fromPeerId} (impolite role)`, true);
          return;
        }

        if (decision === "ROLLBACK_AND_ACCEPT") {
          await link.pc.setLocalDescription({ type: "rollback" });
        }

        await link.pc.setRemoteDescription(msg.description);
        if (msg.description.type === "offer") {
          await link.pc.setLocalDescription();
          if (link.pc.localDescription && adapter) {
            adapter.send({
              type: "sdp",
              targetPeerId: msg.fromPeerId,
              description: {
                type: link.pc.localDescription.type as "offer" | "answer",
                sdp: link.pc.localDescription.sdp,
              },
            });
          }
        }
        appendLog(`Completed SDP ${msg.description.type} handshake with ${msg.fromPeerId}`, true);
        break;
      }

      case "ice": {
        const link = peers.get(msg.fromPeerId);
        if (link) {
          try {
            await link.pc.addIceCandidate(msg.candidate as RTCIceCandidateInit);
          } catch {
            // Ignore late candidates during rollback
          }
        }
        break;
      }

      case "chat":
        appendLog(`${msg.displayName}: ${msg.text}`);
        break;

      case "error":
        appendLog(`Error [${msg.code}]: ${msg.message}`, true);
        break;
    }
  };

  joinForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (adapter) return;

    const roomId = roomInput?.value.trim() || "arch-sync";
    const displayName = nameInput?.value.trim() || "Engineer A";
    const mode = sourceSelect?.value ?? "synthetic";

    if (mode === "webcam") {
      try {
        localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      } catch {
        localStream = createSyntheticCameraStream(displayName, "#1B634B");
      }
    } else {
      localStream = createSyntheticCameraStream(displayName, "#1B634B");
    }

    if (localVideo) localVideo.srcObject = localStream;
    if (localLabel) localLabel.textContent = `${displayName} (Local)`;

    const selfHint = `p_${Math.random().toString(36).slice(2, 9)}`;
    adapter = await connectSignaling(roomId, selfHint, (m) => void handleServerSignal(m));
    if (transportPill) transportPill.textContent = adapter.modeLabel;

    adapter.send({ type: "join", roomId, displayName, media: mediaState });

    if (joinBtn) joinBtn.disabled = true;
    if (leaveBtn) leaveBtn.disabled = false;
    if (muteAudioBtn) muteAudioBtn.disabled = false;
    if (muteVideoBtn) muteVideoBtn.disabled = false;
    if (chatInput) chatInput.disabled = false;
    if (chatSendBtn) chatSendBtn.disabled = false;
  });

  // 1-Click In-Page Synthetic Loopback Peer B so visitors can test real 2-peer RTCPeerConnection SDP/ICE in a single tab!
  loopbackBtn?.addEventListener("click", async () => {
    if (loopbackAdapter) return;
    if (!adapter) {
      joinForm?.requestSubmit();
      await new Promise((r) => setTimeout(r, 150));
    }

    const roomId = roomInput?.value.trim() || "arch-sync";
    const botId = `bot_${Math.random().toString(36).slice(2, 9)}`;
    const botStream = createSyntheticCameraStream("Loopback Peer B", "#B03A2E");

    loopbackAdapter = await connectSignaling(roomId, botId, async (msg) => {
      if (msg.type === "sdp") {
        if (!loopbackPc) {
          loopbackPc = new RTCPeerConnection();
          for (const t of botStream.getTracks()) loopbackPc.addTrack(t, botStream);
          loopbackPc.onicecandidate = (ev) => {
            if (ev.candidate && loopbackAdapter) {
              loopbackAdapter.send({
                type: "ice",
                targetPeerId: msg.fromPeerId,
                candidate: ev.candidate.toJSON() as unknown as Record<string, unknown>,
              });
            }
          };
        }
        await loopbackPc.setRemoteDescription(msg.description);
        if (msg.description.type === "offer") {
          await loopbackPc.setLocalDescription();
          if (loopbackPc.localDescription && loopbackAdapter) {
            loopbackAdapter.send({
              type: "sdp",
              targetPeerId: msg.fromPeerId,
              description: {
                type: loopbackPc.localDescription.type as "offer" | "answer",
                sdp: loopbackPc.localDescription.sdp,
              },
            });
          }
        }
      } else if (msg.type === "ice" && loopbackPc) {
        try {
          await loopbackPc.addIceCandidate(msg.candidate as RTCIceCandidateInit);
        } catch {
          // Ignore
        }
      }
    });

    loopbackAdapter.send({ type: "join", roomId, displayName: "Loopback Peer B" });
    loopbackBtn.disabled = true;
  });

  leaveBtn?.addEventListener("click", () => {
    adapter?.close();
    adapter = null;
    loopbackAdapter?.close();
    loopbackAdapter = null;
    loopbackPc?.close();
    loopbackPc = null;

    for (const link of peers.values()) {
      link.pc.close();
      link.tileEl.remove();
    }
    peers.clear();
    localStream?.getTracks().forEach((t) => t.stop());
    localStream = null;
    if (localVideo) localVideo.srcObject = null;

    if (joinBtn) joinBtn.disabled = false;
    if (loopbackBtn) loopbackBtn.disabled = false;
    leaveBtn.disabled = true;
    if (muteAudioBtn) muteAudioBtn.disabled = true;
    if (muteVideoBtn) muteVideoBtn.disabled = true;
    if (chatInput) chatInput.disabled = true;
    if (chatSendBtn) chatSendBtn.disabled = true;
    appendLog("Disconnected from room.", true);
  });

  muteAudioBtn?.addEventListener("click", () => {
    mediaState.audioEnabled = !mediaState.audioEnabled;
    localStream?.getAudioTracks().forEach((t) => {
      t.enabled = mediaState.audioEnabled;
    });
    muteAudioBtn.textContent = `Mic: ${mediaState.audioEnabled ? "On" : "Muted"}`;
    adapter?.send({ type: "media-state", media: mediaState });
  });

  muteVideoBtn?.addEventListener("click", () => {
    mediaState.videoEnabled = !mediaState.videoEnabled;
    localStream?.getVideoTracks().forEach((t) => {
      t.enabled = mediaState.videoEnabled;
    });
    muteVideoBtn.textContent = `Cam: ${mediaState.videoEnabled ? "On" : "Hidden"}`;
    adapter?.send({ type: "media-state", media: mediaState });
  });

  chatForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!chatInput || !adapter) return;
    const txt = chatInput.value.trim();
    if (!txt) return;
    adapter.send({ type: "chat", text: txt });
    chatInput.value = "";
  });

  if (transportPill) {
    transportPill.textContent = "Ready (Auto WebSocket / BroadcastChannel Mesh)";
  }
}

if (typeof window !== "undefined") {
  void bootstrap();
}
