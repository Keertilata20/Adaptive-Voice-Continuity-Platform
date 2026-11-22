/** Serializable view state only. Browser media objects belong to communication services. */
export type CallPhase = 'idle' | 'incoming' | 'outgoing' | 'connecting' | 'live' | 'reconnecting' | 'ending' | 'ended' | 'failed';
export type AppliedMode = 'LIVE' | 'ASYNC' | 'unknown';
export type VoiceDeliveryState = 'queued' | 'sending' | 'accepted' | 'delivered' | 'failed' | 'expired';
export type ContinuityStatus = 'held' | 'pending' | 'applied' | 'recording' | 'recovering' | 'failed';

export interface ContinuityViewState {
  decisionId: string | null;
  policyMode: AppliedMode;
  status: ContinuityStatus;
  message: string;
}

export interface ContactSummary {
  id: string;
  displayName: string;
  conversationId?: string;
  online: boolean;
}

export interface VoiceMessageSummary {
  id: string;
  direction: 'sent' | 'received';
  state: VoiceDeliveryState;
  durationMs: number;
  createdAt: number;
  senderName: string | null;
  lastError: string | null;
  hasAudio: boolean;
}

export interface IncomingCallSummary {
  callId: string;
  conversationId: string | null;
  peerId: string;
  peerName: string;
  continuityAvailable: boolean;
}

export interface CallHistoryItem {
  id: string;
  name: string;
  result: string;
  at: number;
  startedAt: number | null;
  durationMs: number | null;
}

export interface CallViewState {
  phase: CallPhase;
  callId: string | null;
  conversationId: string | null;
  peerName: string | null;
  startedAt: number | null;
  serverClockOffset: number;
  mediaHealthy: boolean;
  appliedMode: AppliedMode;
  peerMode: AppliedMode;
  recording: boolean;
  continuityEnabled: boolean;
  continuity: ContinuityViewState | null;
  muted: boolean;
}

export interface AVCPViewState {
  serverConnection: 'connecting' | 'online' | 'offline';
  profileName: string | null;
  needsProfile: boolean;
  contacts: ContactSummary[];
  selectedContactId: string | null;
  call: CallViewState | null;
  incoming: IncomingCallSummary | null;
  calls: CallHistoryItem[];
  voiceMessages: VoiceMessageSummary[];
  manualVoiceRecording: boolean;
  manualVoiceError: string | null;
  manualVoiceCanRetry: boolean;
  manualVoiceFailureConversationId: string | null;
  audioTest: { active: boolean; level: number; detected: boolean; recordingSample: boolean; error: string | null };
  invitationCode: string | null;
  continuityStorageReady: boolean;
}

export type AVCPEvent =
  | { type: 'product-state' }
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
  showResearch(visible: boolean): Promise<CommandResult>;
  saveDisplayName(name: string): Promise<CommandResult>;
  selectContact(contactId: string): Promise<CommandResult>;
  createInvitation(): Promise<{ accepted: boolean; code?: string; message?: string }>;
  revokeInvitation(code: string): Promise<CommandResult>;
  pairWithCode(code: string): Promise<CommandResult>;
  startCall(contactId: string, automaticContinuity: boolean): Promise<CommandResult>;
  acceptCall(callId: string, automaticContinuity: boolean): Promise<CommandResult>;
  declineCall(callId: string): Promise<CommandResult>;
  endCall(callId: string): Promise<CommandResult>;
  setMuted(muted: boolean): Promise<CommandResult>;
  retryVoice(messageId: string): Promise<CommandResult>;
  deleteVoice(messageId: string): Promise<CommandResult>;
  getVoiceAudio(messageId: string): Promise<Blob>;
  refreshVoice(): Promise<void>;
  startVoiceNote(conversationId: string): Promise<CommandResult>;
  stopVoiceNote(): Promise<CommandResult>;
  retryVoiceNote(conversationId: string): Promise<CommandResult>;
}

export interface AudioSettingsSnapshot {
  preferences: { inputDeviceId?: string; outputDeviceId?: string; processing?: Record<string, boolean | undefined> };
  supported: { inputSelection?: boolean; outputSelection?: boolean; processing?: Record<string, boolean>; [key: string]: unknown };
  effective: Record<string, boolean | undefined>;
  recording: boolean;
  recorderStopping: boolean;
  mediaConnected: boolean;
  appliedMode: AppliedMode;
  transitionPending: boolean;
  hasCall: boolean;
}

export interface AudioDeviceSnapshot {
  inputs: Array<{ deviceId: string; label: string; kind: string }>;
  outputs: Array<{ deviceId: string; label: string; kind: string }>;
  capabilities: Record<string, unknown>;
}

export interface AVCPAudioCommands {
  getSettings(): Promise<AudioSettingsSnapshot>;
  enumerateDevices(): Promise<AudioDeviceSnapshot>;
  selectMicrophone(deviceId: string): Promise<CommandResult>;
  selectOutput(deviceId: string): Promise<CommandResult>;
  setProcessing(name: 'echoCancellation' | 'noiseSuppression' | 'autoGainControl', enabled: boolean): Promise<CommandResult>;
  startMicrophoneTest(): Promise<CommandResult>;
  stopMicrophoneTest(): Promise<CommandResult>;
  recordMicrophoneSample(): Promise<Blob>;
}

/** Snapshot + subscription prevent the UI from polling or owning the engine. */
export interface AVCPAdapter {
  getSnapshot(): AVCPViewState;
  subscribe(listener: (event: AVCPEvent, snapshot: AVCPViewState) => void): () => void;
  commands: AVCPCommands;
  audio: AVCPAudioCommands;
}

export const initialAVCPSnapshot: AVCPViewState = {
  serverConnection: 'connecting',
  profileName: null, needsProfile: true, contacts: [], selectedContactId: null, call: null,
  incoming: null, calls: [], voiceMessages: [], invitationCode: null,
  manualVoiceRecording: false, manualVoiceError: null, manualVoiceCanRetry: false, manualVoiceFailureConversationId: null,
  audioTest: { active: false, level: 0, detected: false, recordingSample: false, error: null }, continuityStorageReady: false,
};
