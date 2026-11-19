import type { AVCPEvent, AppliedMode } from './contracts';

type Listener = (event: AVCPEvent) => void;

const eventNames = [
  'avc:status', 'avc:media-ready', 'avc:mode-state', 'avc:applied-mode',
  'avc:recording-state', 'avc:policy-proposal', 'avc:continuity-error', 'avc:hangup',
] as const;

/**
 * A narrow compatibility seam for the legacy app's existing custom events.
 * It does not create a peer, acquire a microphone, or pretend call commands exist.
 */
export function subscribeToLegacyAVCEvents(target: Window, listener: Listener): () => void {
  const handlers = new Map<string, EventListener>();

  for (const name of eventNames) {
    const handler: EventListener = (rawEvent) => {
      const detail = (rawEvent as CustomEvent<unknown>).detail;
      let event: AVCPEvent;
      switch (name) {
        case 'avc:status': event = { type: 'connection-status', text: String(detail ?? '') }; break;
        case 'avc:media-ready': event = { type: 'media-ready' }; break;
        case 'avc:mode-state': event = { type: 'mode-state', detail }; break;
        case 'avc:applied-mode': {
          const value = detail as { mode?: unknown; source?: unknown } | undefined;
          const mode: AppliedMode = value?.mode === 'LIVE' || value?.mode === 'ASYNC' ? value.mode : 'unknown';
          event = { type: 'mode-applied', mode, source: String(value?.source ?? 'unknown') };
          break;
        }
        case 'avc:recording-state': event = { type: 'recording-state', recording: detail === true }; break;
        case 'avc:policy-proposal': event = { type: 'policy-proposal', detail }; break;
        case 'avc:continuity-error': event = { type: 'continuity-error', message: String(detail ?? 'Continuity error') }; break;
        case 'avc:hangup': event = { type: 'call-ended' }; break;
      }
      listener(event);
    };
    handlers.set(name, handler);
    target.addEventListener(name, handler);
  }

  return () => {
    for (const [name, handler] of handlers) target.removeEventListener(name, handler);
    handlers.clear();
  };
}
