export interface MediaTrackState {
  audioEnabled: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
}

export interface RoomPeerInfo {
  peerId: string;
  displayName: string;
  joinedAt: number;
  media: MediaTrackState;
}

export type ClientSignalMessage =
  | {
      type: "join";
      roomId: string;
      displayName: string;
      media?: Partial<MediaTrackState>;
    }
  | {
      type: "leave";
    }
  | {
      type: "sdp";
      targetPeerId: string;
      description: { type: "offer" | "answer"; sdp: string };
    }
  | {
      type: "ice";
      targetPeerId: string;
      candidate: Record<string, unknown>;
    }
  | {
      type: "media-state";
      media: MediaTrackState;
    }
  | {
      type: "chat";
      text: string;
    };

export type ServerSignalMessage =
  | {
      type: "welcome";
      selfPeerId: string;
      roomId: string;
      peers: Array<RoomPeerInfo & { polite: boolean }>;
    }
  | {
      type: "peer-joined";
      peer: RoomPeerInfo;
      /** Deterministic Perfect Negotiation role for the receiving peer toward the newcomer */
      polite: boolean;
    }
  | {
      type: "peer-left";
      peerId: string;
    }
  | {
      type: "sdp";
      fromPeerId: string;
      polite: boolean;
      description: { type: "offer" | "answer"; sdp: string };
    }
  | {
      type: "ice";
      fromPeerId: string;
      candidate: Record<string, unknown>;
    }
  | {
      type: "media-state";
      peerId: string;
      media: MediaTrackState;
    }
  | {
      type: "chat";
      fromPeerId: string;
      displayName: string;
      text: string;
      timestamp: number;
    }
  | {
      type: "error";
      code: string;
      message: string;
    };
