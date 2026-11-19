import {
  initialAVCPSnapshot,
  type AVCPAdapter,
  type AVCPAudioCommands,
  type AVCPCommands,
  type AVCPEvent,
  type AVCPViewState,
  type AudioDeviceSnapshot,
  type AudioSettingsSnapshot,
  type CommandResult,
} from './contracts';

type PendingCommand = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: number };
type EngineMessage = {
  source?: string;
  type?: string;
  id?: string;
  ok?: boolean;
  value?: unknown;
  error?: string;
  snapshot?: AVCPViewState;
};

/**
 * Typed, same-origin message adapter to the existing product runtime.
 * The runtime owns WebSocket signaling, WebRTC, tracks, recording and storage;
 * this adapter only exchanges serializable snapshots and user intents.
 */
export class LegacyProductAdapter implements AVCPAdapter {
  private snapshot: AVCPViewState = initialAVCPSnapshot;
  private listeners = new Set<(event: AVCPEvent, snapshot: AVCPViewState) => void>();
  private pending = new Map<string, PendingCommand>();
  private sequence = 0;
  private readonly origin = window.location.origin;
  private disposed = false;

  readonly commands: AVCPCommands;
  readonly audio: AVCPAudioCommands;

  constructor(private readonly frame: HTMLIFrameElement) {
    this.commands = {
      showResearch: (visible) => this.result('showResearch', visible),
      saveDisplayName: (name) => this.result('saveDisplayName', name),
      selectContact: (id) => this.result('selectContact', id),
      createInvitation: async () => {
        try { return { accepted: true, code: await this.command<string>('createInvitation') }; }
        catch (error) { return { accepted: false, message: this.message(error) }; }
      },
      revokeInvitation: (code) => this.result('revokeInvitation', code),
      pairWithCode: (code) => this.result('pairWithCode', code),
      startCall: (contactId, automaticContinuity) => this.result('startCall', contactId, automaticContinuity),
      acceptCall: (callId, automaticContinuity) => this.result('acceptCall', callId, automaticContinuity),
      declineCall: (callId) => this.result('declineCall', callId),
      endCall: (callId) => this.result('endCall', callId),
      setMuted: (muted) => this.result('setMuted', muted),
      retryVoice: (id) => this.result('retryVoice', id),
      deleteVoice: (id) => this.result('deleteVoice', id),
      getVoiceAudio: (id) => this.command<Blob>('getVoiceAudio', id),
      refreshVoice: async () => { await this.command('refreshVoice'); },
      startVoiceNote: (conversationId) => this.result('startVoiceNote', conversationId),
      stopVoiceNote: () => this.result('stopVoiceNote'),
      retryVoiceNote: (conversationId) => this.result('retryVoiceNote', conversationId),
    };
    this.audio = {
      getSettings: () => this.command<AudioSettingsSnapshot>('getAudioSettings'),
      enumerateDevices: () => this.command<AudioDeviceSnapshot>('enumerateAudioDevices'),
      selectMicrophone: (id) => this.result('selectMicrophone', id),
      selectOutput: (id) => this.result('selectOutput', id),
      setProcessing: (name, enabled) => this.result('setAudioProcessing', name, enabled),
      startMicrophoneTest: () => this.result('startMicrophoneTest'),
      stopMicrophoneTest: () => this.result('stopMicrophoneTest'),
      recordMicrophoneSample: () => this.command<Blob>('recordMicrophoneSample'),
    };
    window.addEventListener('message', this.onMessage);
    frame.addEventListener('load', this.onFrameLoad);
    if (frame.contentWindow && frame.contentDocument?.readyState === 'complete') this.subscribeToRuntime();
  }

  getSnapshot(): AVCPViewState { return this.snapshot; }

  subscribe(listener: (event: AVCPEvent, snapshot: AVCPViewState) => void): () => void {
    this.listeners.add(listener);
    listener({ type: 'product-state' }, this.snapshot);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    this.disposed = true;
    window.removeEventListener('message', this.onMessage);
    this.frame.removeEventListener('load', this.onFrameLoad);
    for (const pending of this.pending.values()) {
      window.clearTimeout(pending.timer);
      pending.reject(new Error('The AVCP service connection was closed.'));
    }
    this.pending.clear();
    this.listeners.clear();
  }

  private onFrameLoad = (): void => this.subscribeToRuntime();

  private subscribeToRuntime(): void {
    if (!this.disposed) this.post({ source: 'avcp-ui', type: 'subscribe' });
  }

  private onMessage = (event: MessageEvent<EngineMessage>): void => {
    if (event.source !== this.frame.contentWindow || event.origin !== this.origin) return;
    const message = event.data;
    if (!message || message.source !== 'avcp-engine') return;
    if (message.type === 'snapshot' && message.snapshot) {
      this.snapshot = message.snapshot;
      this.emit({ type: 'product-state' });
    } else if (message.type === 'command-result' && message.id) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      window.clearTimeout(pending.timer);
      if (message.ok) pending.resolve(message.value);
      else pending.reject(new Error(message.error || 'The AVCP action failed.'));
    }
  };

  private emit(event: AVCPEvent): void {
    this.listeners.forEach((listener) => listener(event, this.snapshot));
  }

  private post(message: Record<string, unknown>): void {
    this.frame.contentWindow?.postMessage(message, this.origin);
  }

  private command<T = unknown>(name: string, ...args: unknown[]): Promise<T> {
    if (this.disposed || !this.frame.contentWindow) return Promise.reject(new Error('The AVCP service is not available.'));
    const id = `ui-${Date.now().toString(36)}-${(++this.sequence).toString(36)}`;
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('AVCP did not respond. Check the connection and try again.'));
      }, 15000);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      this.post({ source: 'avcp-ui', type: 'command', id, name, args });
    });
  }

  private async result(name: string, ...args: unknown[]): Promise<CommandResult> {
    try {
      const value = await this.command<unknown>(name, ...args);
      if (value === false) return { accepted: false, reason: 'invalid-state', message: 'This action is not available right now.' };
      if (value && typeof value === 'object' && 'accepted' in value) {
        const result = value as { accepted: boolean; message?: string };
        return { accepted: result.accepted, message: result.message };
      }
      return { accepted: true };
    } catch (error) {
      return { accepted: false, reason: 'unavailable', message: this.message(error) };
    }
  }

  private message(error: unknown): string { return error instanceof Error ? error.message : String(error); }
}
