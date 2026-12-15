# app-video-chat

WebRTC peer-to-peer mesh video conferencing engine and native `Bun.serve` WebSocket signaling server written in strict TypeScript, featuring W3C **Perfect Negotiation** SDP glare resolution, strict room-scoped relay isolation, media track mute synchronization, and a serverless `BroadcastChannel` + synthetic-camera loopback mesh for zero-backend GitHub Pages operation.

Live Demo (Serverless WebRTC Mesh & Loopback Mode): `https://jmjlabs.github.io/app-video-chat/`

---

## System Intention & Functional Specification

The engineering goal of `app-video-chat` is to implement a deadlock-free WebRTC multi-peer signaling and media conferencing architecture without third-party WebRTC wrappers (like PeerJS or Socket.io):

1. **Native Bun WebSocket Signaling Hub (`/ws`):** Manages room lifecycle (`join`, `leave`), enforces configurable per-room peer capacity ceilings (`ROOM_FULL`), broadcasts `media-state` mute toggles and room chat frames, and automatically cleans up disconnected sockets (`peer-left`).
2. **W3C Perfect Negotiation Glare Resolution:** Assigns deterministic asymmetric `polite` / `impolite` roles to every peer pair via lexicographical `peerId` ordering (`selfId < remoteId`), rolling back colliding local offers on the polite side while ignoring collisions on the impolite side so simultaneous `onnegotiationneeded` offers never deadlock.
3. **Room-Scoped SDP & ICE Relay Isolation:** Verifies that both sender and `targetPeerId` belong to the exact same active room before relaying any `RTCSessionDescription` or `RTCIceCandidate` frame (`TARGET_UNREACHABLE` guard).
4. **Dual-Transport Universal Pages Client (`WebSocket` + `BroadcastChannel` + In-Tab Loopback):** Automatically upgrades to `ws://` / `wss://` when hosted by `Bun.serve`, or falls back on GitHub Pages to a `BroadcastChannel` P2P signaling mesh across same-origin browser tabs—complete with a 1-click **Spawn Loopback Peer B** simulator and procedural synthetic camera feeds for instant verification without hardware webcams.

---

## Architecture & Data Flow

```text
+-----------------------------------+      +-----------------------------------+
|      Peer A (RTCPeerConnection)   |      |      Peer B (RTCPeerConnection)   |
|  - Polite Role (peer_a < peer_b)  |      |  - Impolite Role (peer_b > peer_a)|
|  - Rolls back on SDP offer glare  |      |  - Ignores colliding remote offer |
+--------+-----------------+--------+      +--------+-----------------+--------+
         | Signaling       ^                        ^       Signaling |
         | (SDP / ICE)     |    Direct P2P SRTP     |     (SDP / ICE) |
         v                 +======= Media/ICE ======+                 v
+------------------------------------------------------------------------------+
|        Signaling Transport: Bun WebSocket (/ws) OR BroadcastChannel          |
|  - Validates JSON signaling frames & [a-zA-Z0-9_-]{2,48} room IDs            |
|  - Enforces room capacity & strict intra-room targetPeerId isolation         |
+------------------------------------------------------------------------------+
```

---

## Module Responsibilities

| Module | Path | Responsibility |
| :--- | :--- | :--- |
| **Types & Protocol** | `src/types.ts` | Discriminated `ClientSignalMessage` & `ServerSignalMessage` unions, `RoomPeerInfo`, and `MediaTrackState`. |
| **Perfect Negotiation** | `src/negotiation.ts` | Asymmetric `isPolitePeer` role election, `evaluateIncomingSdpCollision` glare state machine, and strict signaling frame validator. |
| **Signaling Hub Core** | `src/signaling.ts` | Transport-agnostic room coordinator handling membership, capacity gates, intra-room SDP/ICE routing, and disconnect cleanup. |
| **Bun WS Server** | `src/index.ts` | Native `Bun.serve` HTTP + WebSocket upgrade server binding socket lifecycles to `SignalingHub`. |
| **Universal WebRTC Client** | `src/client.ts`, `public/*` | `RTCPeerConnection` mesh manager, WebSocket/BroadcastChannel auto-failover, synthetic 20 fps camera canvas stream, and 1-click Loopback Peer B spawner. |

---

## Design Decisions & Trade-offs

1. **Perfect Negotiation Asymmetric Role Pairings vs. Rigid "Caller / Callee" Flows**
   - *Decision:* Compute `polite = selfPeerId.localeCompare(remotePeerId) < 0` per peer link and handle offer collisions symmetrically via `{ type: "rollback" }` on the polite endpoint.
   - *Trade-off:* Eliminates brittle "who initiates first" race conditions when multiple peers join or renegotiate tracks simultaneously.
2. **Transport-Agnostic `SignalingHub` Returning Pure `OutboundPacket[]`**
   - *Decision:* Implement all room membership, validation, and relay rules inside a synchronous class (`handleRawFrame(senderId, rawJson) => OutboundPacket[]`) with zero WebSocket references.
   - *Trade-off:* Makes every edge case—room capacity limits, cross-room SDP injection attempts, and abrupt peer disconnects—100% unit-testable in sub-millisecond memory tests.
3. **P2P Full-Mesh Topology (`maxPeersPerRoom = 6`)**
   - *Decision:* Cap rooms at 6 peers by default in full-mesh topology ($N(N-1)/2$ peer connections).
   - *Trade-off:* Avoids deploying a stateful Selective Forwarding Unit (SFU) media server while bounding upstream encoder bandwidth per participant to $\le 5$ peer streams.

---

## Time & Space Complexity

| Operation | Time Complexity | Space Complexity | Notes |
| :--- | :---: | :---: | :--- |
| Targeted SDP / ICE Relay | $O(1)$ | $O(1)$ | Two hash-map lookups (`peers.get`) + room equality check. |
| Room Join / Leave Broadcast | $O(K)$ | $O(K)$ | $K \le 6$ members in the target room. |
| Mesh Peer Connections (Room $K$) | $O(K)$ per client | $O(K^2)$ total links | Bounded to $K \le 6$ (`15` max pairwise WebRTC links). |

---

## Edge Cases Handled

- **Simultaneous SDP Offer Glare Deadlock:** When two peers trigger `onnegotiationneeded` at the same instant (both entering `have-local-offer`), `evaluateIncomingSdpCollision` instructs the polite peer to execute `setLocalDescription({ type: "rollback" })` while the impolite peer drops the incoming offer, converging cleanly onto a single handshake.
- **Cross-Room Signaling Injection:** Attempting to send an `sdp` or `ice` frame to a `targetPeerId` located in a different room returns `TARGET_UNREACHABLE` without leaking peer existence or forwarding frames across room boundaries.
- **Late ICE Candidates During Offer Rollback:** `addIceCandidate` calls are wrapped in defensive guards so candidates belonging to a rolled-back generation never crash the signaling handler.
- **Re-Joining a Different Room on Same Socket:** Sending a second `join` message automatically executes `disconnectPeer` on the prior room first, emitting `peer-left` notifications so stale ghost tiles never linger.

---

## Usage & Verification Commands

```bash
# Install dependencies
bun install

# Typecheck & lint strict TypeScript
make lint

# Run Perfect Negotiation & signaling isolation test suite
make test

# Build Bun WS server (./dist/server) and GitHub Pages site (./dist/site)
make build

# Start WebSocket signaling server locally on http://localhost:3004
make dev
```

---

## Key Engineering Learnings

- **`BroadcastChannel` Enables True Serverless Multi-Tab WebRTC on Static Hosting:** Because WebRTC media flows peer-to-peer once SDP and ICE candidates are exchanged, replacing the WebSocket relay with `BroadcastChannel` allows two tabs on `jmjlabs.github.io` (or an in-page loopback peer) to establish genuine `RTCPeerConnection` SRTP media streams with zero backend infrastructure.
- **Lexicographical Peer-ID Comparison Is a Universal Symmetry Breaker:** Any total ordering over unique peer IDs guarantees `isPolite(A, B) === !isPolite(B, A)` across every pair in an $N$-peer mesh without requiring a central coordinator to elect leaders.

---

## License

MIT License © 2026 Jinto Josan / jmjlabs
