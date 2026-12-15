import { isPolitePeer, parseClientSignalMessage } from "./negotiation";
import type { MediaTrackState, RoomPeerInfo, ServerSignalMessage } from "./types";

export interface OutboundPacket {
  toPeerId: string;
  payload: ServerSignalMessage;
}

interface InternalPeer extends RoomPeerInfo {
  roomId: string;
}

/**
 * Pure, transport-agnostic WebRTC Room & Signaling Coordinator.
 * Decouples room membership, capacity limits, Perfect Negotiation polite/impolite assignment,
 * and cross-room isolation from WebSocket sockets so the entire signaling protocol can be
 * verified synchronously and deterministically.
 */
export class SignalingHub {
  private readonly maxPeersPerRoom: number;
  private readonly peers = new Map<string, InternalPeer>();
  private readonly rooms = new Map<string, Set<string>>();

  constructor(maxPeersPerRoom = 6) {
    this.maxPeersPerRoom = Math.max(2, maxPeersPerRoom);
  }

  public handleRawFrame(
    senderPeerId: string,
    rawJson: string,
    nowMs = Date.now()
  ): OutboundPacket[] {
    const parsed = parseClientSignalMessage(rawJson);
    if (!parsed.ok) {
      return [
        {
          toPeerId: senderPeerId,
          payload: { type: "error", code: "BAD_FRAME", message: parsed.error },
        },
      ];
    }

    const msg = parsed.message;

    switch (msg.type) {
      case "join": {
        // Leave any previous room cleanly first
        const leavePackets = this.disconnectPeer(senderPeerId);

        let roomMembers = this.rooms.get(msg.roomId);
        if (!roomMembers) {
          roomMembers = new Set<string>();
          this.rooms.set(msg.roomId, roomMembers);
        }

        if (roomMembers.size >= this.maxPeersPerRoom) {
          return [
            ...leavePackets,
            {
              toPeerId: senderPeerId,
              payload: {
                type: "error",
                code: "ROOM_FULL",
                message: `Room '${msg.roomId}' has reached capacity (${this.maxPeersPerRoom} peers)`,
              },
            },
          ];
        }

        const defaultMedia: MediaTrackState = {
          audioEnabled: msg.media?.audioEnabled ?? true,
          videoEnabled: msg.media?.videoEnabled ?? true,
          screenSharing: msg.media?.screenSharing ?? false,
        };

        const existingPeersInfo: Array<RoomPeerInfo & { polite: boolean }> = [];
        const packets: OutboundPacket[] = [...leavePackets];

        const newcomerPublic: RoomPeerInfo = {
          peerId: senderPeerId,
          displayName: msg.displayName.trim().slice(0, 48),
          joinedAt: nowMs,
          media: defaultMedia,
        };

        for (const memberId of roomMembers) {
          const member = this.peers.get(memberId);
          if (!member) continue;
          existingPeersInfo.push({
            peerId: member.peerId,
            displayName: member.displayName,
            joinedAt: member.joinedAt,
            media: { ...member.media },
            polite: isPolitePeer(senderPeerId, member.peerId),
          });

          packets.push({
            toPeerId: member.peerId,
            payload: {
              type: "peer-joined",
              peer: structuredClone(newcomerPublic),
              polite: isPolitePeer(member.peerId, senderPeerId),
            },
          });
        }

        this.peers.set(senderPeerId, {
          ...newcomerPublic,
          roomId: msg.roomId,
        });
        roomMembers.add(senderPeerId);

        packets.push({
          toPeerId: senderPeerId,
          payload: {
            type: "welcome",
            selfPeerId: senderPeerId,
            roomId: msg.roomId,
            peers: existingPeersInfo,
          },
        });

        return packets;
      }

      case "leave":
        return this.disconnectPeer(senderPeerId);

      case "sdp": {
        const sender = this.peers.get(senderPeerId);
        const target = this.peers.get(msg.targetPeerId);
        if (!sender || !target || sender.roomId !== target.roomId || senderPeerId === msg.targetPeerId) {
          return [
            {
              toPeerId: senderPeerId,
              payload: {
                type: "error",
                code: "TARGET_UNREACHABLE",
                message: "Target peer is not in the same active room",
              },
            },
          ];
        }

        return [
          {
            toPeerId: target.peerId,
            payload: {
              type: "sdp",
              fromPeerId: senderPeerId,
              polite: isPolitePeer(target.peerId, senderPeerId),
              description: msg.description,
            },
          },
        ];
      }

      case "ice": {
        const sender = this.peers.get(senderPeerId);
        const target = this.peers.get(msg.targetPeerId);
        if (!sender || !target || sender.roomId !== target.roomId || senderPeerId === msg.targetPeerId) {
          return [
            {
              toPeerId: senderPeerId,
              payload: {
                type: "error",
                code: "TARGET_UNREACHABLE",
                message: "Target peer is not in the same active room",
              },
            },
          ];
        }

        return [
          {
            toPeerId: target.peerId,
            payload: {
              type: "ice",
              fromPeerId: senderPeerId,
              candidate: msg.candidate,
            },
          },
        ];
      }

      case "media-state": {
        const sender = this.peers.get(senderPeerId);
        if (!sender) return [];
        sender.media = { ...msg.media };
        const members = this.rooms.get(sender.roomId);
        if (!members) return [];

        const packets: OutboundPacket[] = [];
        for (const memberId of members) {
          if (memberId === senderPeerId) continue;
          packets.push({
            toPeerId: memberId,
            payload: {
              type: "media-state",
              peerId: senderPeerId,
              media: { ...sender.media },
            },
          });
        }
        return packets;
      }

      case "chat": {
        const sender = this.peers.get(senderPeerId);
        if (!sender) return [];
        const members = this.rooms.get(sender.roomId);
        if (!members) return [];

        const packets: OutboundPacket[] = [];
        for (const memberId of members) {
          packets.push({
            toPeerId: memberId,
            payload: {
              type: "chat",
              fromPeerId: senderPeerId,
              displayName: sender.displayName,
              text: msg.text,
              timestamp: nowMs,
            },
          });
        }
        return packets;
      }
    }
  }

  public disconnectPeer(peerId: string): OutboundPacket[] {
    const peer = this.peers.get(peerId);
    if (!peer) return [];
    this.peers.delete(peerId);

    const members = this.rooms.get(peer.roomId);
    if (!members) return [];
    members.delete(peerId);

    if (members.size === 0) {
      this.rooms.delete(peer.roomId);
      return [];
    }

    const notifications: OutboundPacket[] = [];
    for (const remainingId of members) {
      notifications.push({
        toPeerId: remainingId,
        payload: { type: "peer-left", peerId },
      });
    }
    return notifications;
  }

  public getActiveRoomStats(): Array<{ roomId: string; peerCount: number }> {
    return Array.from(this.rooms.entries()).map(([roomId, set]) => ({
      roomId,
      peerCount: set.size,
    }));
  }
}
