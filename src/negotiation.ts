import type { ClientSignalMessage } from "./types";

const ROOM_ID_REGEX = /^[a-zA-Z0-9_-]{2,48}$/;

export function validateRoomId(roomId: string): boolean {
  return ROOM_ID_REGEX.test(roomId);
}

/**
 * Deterministic asymmetric role assignment for WebRTC Perfect Negotiation:
 * For any distinct pair `(selfId, remoteId)`, exactly ONE peer is `polite`
 * (rolls back local colliding offer on glare) and the other is `impolite`
 * (ignores incoming colliding offer), completely eliminating SDP offer glare deadlocks.
 */
export function isPolitePeer(selfPeerId: string, remotePeerId: string): boolean {
  if (selfPeerId === remotePeerId) {
    throw new Error("Cannot negotiate peer role against identical peerId");
  }
  return selfPeerId.localeCompare(remotePeerId) < 0;
}

/**
 * Pure state evaluator implementing the W3C WebRTC Perfect Negotiation glare rule:
 * determines whether an incoming SDP description should be accepted, ignored (impolite glare),
 * or accepted after rolling back the local colliding offer (polite glare).
 */
export function evaluateIncomingSdpCollision(params: {
  descriptionType: "offer" | "answer";
  polite: boolean;
  makingOffer: boolean;
  signalingState: "stable" | "have-local-offer" | "have-remote-offer";
}): "ACCEPT" | "ROLLBACK_AND_ACCEPT" | "IGNORE_COLLISION" {
  const offerCollision =
    params.descriptionType === "offer" &&
    (params.makingOffer || params.signalingState !== "stable");

  if (!offerCollision) {
    return "ACCEPT";
  }

  if (!params.polite) {
    return "IGNORE_COLLISION";
  }

  return params.signalingState === "have-local-offer"
    ? "ROLLBACK_AND_ACCEPT"
    : "ACCEPT";
}

export function parseClientSignalMessage(raw: string):
  | { ok: true; message: ClientSignalMessage }
  | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "Malformed JSON signaling frame" };
  }

  if (!parsed || typeof parsed !== "object") {
    return { ok: false, error: "Signaling frame must be a JSON object" };
  }

  const obj = parsed as Record<string, unknown>;
  switch (obj.type) {
    case "join":
      if (typeof obj.roomId !== "string" || !validateRoomId(obj.roomId)) {
        return { ok: false, error: "Invalid roomId (expected 2-48 [a-zA-Z0-9_-] chars)" };
      }
      if (typeof obj.displayName !== "string" || obj.displayName.trim().length === 0) {
        return { ok: false, error: "Non-empty displayName is required" };
      }
      return { ok: true, message: obj as unknown as ClientSignalMessage };

    case "leave":
      return { ok: true, message: { type: "leave" } };

    case "sdp": {
      const desc = obj.description as Record<string, unknown> | undefined;
      if (
        typeof obj.targetPeerId !== "string" ||
        !desc ||
        (desc.type !== "offer" && desc.type !== "answer") ||
        typeof desc.sdp !== "string"
      ) {
        return { ok: false, error: "Invalid SDP relay payload" };
      }
      return { ok: true, message: obj as unknown as ClientSignalMessage };
    }

    case "ice":
      if (
        typeof obj.targetPeerId !== "string" ||
        !obj.candidate ||
        typeof obj.candidate !== "object"
      ) {
        return { ok: false, error: "Invalid ICE candidate payload" };
      }
      return { ok: true, message: obj as unknown as ClientSignalMessage };

    case "media-state": {
      const m = obj.media as Record<string, unknown> | undefined;
      if (
        !m ||
        typeof m.audioEnabled !== "boolean" ||
        typeof m.videoEnabled !== "boolean" ||
        typeof m.screenSharing !== "boolean"
      ) {
        return { ok: false, error: "Invalid media-state payload" };
      }
      return { ok: true, message: obj as unknown as ClientSignalMessage };
    }

    case "chat":
      if (typeof obj.text !== "string" || obj.text.trim().length === 0) {
        return { ok: false, error: "Chat message text must be non-empty" };
      }
      return { ok: true, message: { type: "chat", text: obj.text.trim().slice(0, 1000) } };

    default:
      return { ok: false, error: `Unsupported signaling frame type '${String(obj.type)}'` };
  }
}
