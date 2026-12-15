import { describe, expect, test } from "bun:test";
import { evaluateIncomingSdpCollision, isPolitePeer } from "../src/negotiation";
import { SignalingHub } from "../src/signaling";

describe("W3C Perfect Negotiation Glare Resolution Math", () => {
  test("assigns strictly asymmetric polite/impolite roles for every distinct peer pair", () => {
    expect(isPolitePeer("peer_a", "peer_b")).toBe(true);
    expect(isPolitePeer("peer_b", "peer_a")).toBe(false);
    expect(() => isPolitePeer("peer_a", "peer_a")).toThrow();
  });

  test("resolves simultaneous SDP offer glare deterministically without deadlock", () => {
    // Impolite peer currently holding a local offer ignores incoming colliding offer
    expect(
      evaluateIncomingSdpCollision({
        descriptionType: "offer",
        polite: false,
        makingOffer: false,
        signalingState: "have-local-offer",
      })
    ).toBe("IGNORE_COLLISION");

    // Polite peer currently holding a local offer rolls back and accepts incoming offer!
    expect(
      evaluateIncomingSdpCollision({
        descriptionType: "offer",
        polite: true,
        makingOffer: false,
        signalingState: "have-local-offer",
      })
    ).toBe("ROLLBACK_AND_ACCEPT");

    // Normal SDP answer or stable offer is always accepted directly
    expect(
      evaluateIncomingSdpCollision({
        descriptionType: "answer",
        polite: false,
        makingOffer: false,
        signalingState: "have-local-offer",
      })
    ).toBe("ACCEPT");
  });
});

describe("SignalingHub Room Coordination, Isolation & Capacity Suite", () => {
  test("coordinates room joins, relays SDP/ICE strictly within matching rooms, and enforces capacity", () => {
    const hub = new SignalingHub(2); // Max 2 peers per room

    // 1. Peer A joins 'core-room'
    const p1 = hub.handleRawFrame(
      "peer_alpha",
      JSON.stringify({ type: "join", roomId: "core-room", displayName: "Alice" }),
      1000
    );
    expect(p1).toHaveLength(1);
    expect(p1[0]?.payload.type).toBe("welcome");

    // 2. Peer B joins 'core-room' -> Alice gets 'peer-joined' (polite=true), Bob gets 'welcome' (polite=false)
    const p2 = hub.handleRawFrame(
      "peer_beta",
      JSON.stringify({ type: "join", roomId: "core-room", displayName: "Bob" }),
      2000
    );
    const toAlice = p2.find((x) => x.toPeerId === "peer_alpha")!;
    const toBob = p2.find((x) => x.toPeerId === "peer_beta")!;
    expect(toAlice.payload.type).toBe("peer-joined");
    if (toAlice.payload.type === "peer-joined") {
      expect(toAlice.payload.polite).toBe(true);
    }
    if (toBob.payload.type === "welcome") {
      expect(toBob.payload.peers[0]?.polite).toBe(false);
    }

    // 3. Peer C tries joining full 'core-room' -> rejected with ROOM_FULL
    const fullOut = hub.handleRawFrame(
      "peer_gamma",
      JSON.stringify({ type: "join", roomId: "core-room", displayName: "Charlie" }),
      3000
    );
    expect(fullOut[0]?.payload).toMatchObject({ type: "error", code: "ROOM_FULL" });

    // 4. Peer C joins separate 'other-room' and tries sending SDP to Alice in 'core-room' -> blocked!
    hub.handleRawFrame(
      "peer_gamma",
      JSON.stringify({ type: "join", roomId: "other-room", displayName: "Charlie" })
    );
    const crossRoomAttack = hub.handleRawFrame(
      "peer_gamma",
      JSON.stringify({
        type: "sdp",
        targetPeerId: "peer_alpha",
        description: { type: "offer", sdp: "v=0..." },
      })
    );
    expect(crossRoomAttack[0]?.payload).toMatchObject({
      type: "error",
      code: "TARGET_UNREACHABLE",
    });

    // 5. Valid intra-room SDP & media-state broadcast between Alice and Bob
    const validSdp = hub.handleRawFrame(
      "peer_alpha",
      JSON.stringify({
        type: "sdp",
        targetPeerId: "peer_beta",
        description: { type: "offer", sdp: "v=0...valid" },
      })
    );
    expect(validSdp).toHaveLength(1);
    expect(validSdp[0]?.toPeerId).toBe("peer_beta");

    const muteBroadcast = hub.handleRawFrame(
      "peer_alpha",
      JSON.stringify({
        type: "media-state",
        media: { audioEnabled: false, videoEnabled: true, screenSharing: false },
      })
    );
    expect(muteBroadcast).toHaveLength(1);
    expect(muteBroadcast[0]?.toPeerId).toBe("peer_beta");

    // 6. Disconnect Alice -> Bob receives 'peer-left'
    const left = hub.disconnectPeer("peer_alpha");
    expect(left).toEqual([
      { toPeerId: "peer_beta", payload: { type: "peer-left", peerId: "peer_alpha" } },
    ]);
  });
});
