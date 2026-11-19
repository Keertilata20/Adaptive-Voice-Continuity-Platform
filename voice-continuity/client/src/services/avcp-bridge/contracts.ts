/** Serializable view state only. Browser media objects belong to communication services. */
export type CallPhase = 'idle' | 'incoming' | 'outgoing' | 'connecting' | 'live' | 'reconnecting' | 'ending' | 'ended' | 'failed';
export type AppliedMode = 'LIVE' | 'ASYNC' | 'unknown';
export type VoiceDeliveryState = 'queued' | 'sending' | 'accepted' | 'delivered' | 'failed' | 'expired';

export interface CallViewState {
  phase: CallPhase;
  callId: string | null;
  conversationId: string | null;
  peerName: string | null;
  startedAt: number | null;
  mediaHealthy: boolean;
  appliedMode: AppliedMode;
  recording: boolean;
}

export interface AVCPViewState {
  serverConnection: 'connecting' | 'online' | 'offline';
  call: CallViewState;
}

export type AVCPEvent =
  | { type: 'connection-status'; text: string }
  | { type: 'media-ready' }
  | { type: 'mode-state'; detail: unknown }
  | { type: 'mode-applied'; mode: AppliedMode; source: string }
  | { type: 'recording-state'; recording: boolean }
  | { type: 'policy-proposal'; detail: unknown }
  | { type: 'continuity-error'; message: string }
  | { type: 'call-ended' };

export interface CommandResult {
  accepted: boolean;
  reason?: 'unavailable' | 'invalid-state' | 'unsupported';
  message?: string;
}

/** Commands are implemented by a service adapter, never by React components. */
export interface AVCPCommands {
  startCall(contactId: string, automaticContinuity: boolean): Promise<CommandResult>;
  acceptCall(callId: string, automaticContinuity: boolean): Promise<CommandResult>;
  endCall(callId: string): Promise<CommandResult>;
  setMuted(muted: boolean): Promise<CommandResult>;
  retryVoice(messageId: string): Promise<CommandResult>;
}

/** Snapshot + subscription prevent the UI from polling or owning the engine. */
export interface AVCPAdapter {
  getSnapshot(): AVCPViewState;
  subscribe(listener: (event: AVCPEvent, snapshot: AVCPViewState) => void): () => void;
  commands: AVCPCommands;
}

export const initialAVCPSnapshot: AVCPViewState = {
  serverConnection: 'connecting',
  call: {
    phase: 'idle', callId: null, conversationId: null, peerName: null,
    startedAt: null, mediaHealthy: false, appliedMode: 'unknown', recording: false,
  },
};
