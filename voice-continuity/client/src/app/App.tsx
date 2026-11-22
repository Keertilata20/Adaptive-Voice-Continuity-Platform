import { createContext, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { LegacyProductAdapter } from '../services/avcp-bridge/legacy-product-adapter';
import { initialAVCPSnapshot, type AVCPViewState, type AudioSettingsSnapshot, type ContactSummary, type VoiceMessageSummary } from '../services/avcp-bridge/contracts';

type AccountUser = { id: string; email: string; displayName: string; emailVerified: boolean };
type ProductContextValue = {
  adapter: LegacyProductAdapter | null;
  state: AVCPViewState;
  notify: (message: string) => void;
  account: AccountUser | null;
  setAccount: (account: AccountUser | null) => void;
  accountRequired: boolean;
};
const ProductContext = createContext<ProductContextValue>({ adapter: null, state: initialAVCPSnapshot, notify: () => undefined, account: null, setAccount: () => undefined, accountRequired: false });
const useProduct = () => useContext(ProductContext);

const navItems = [
  { to: '/conversations', label: 'Conversations', icon: 'conversation' },
  { to: '/contacts', label: 'Contacts', icon: 'people' },
  { to: '/calls', label: 'Calls', icon: 'phone' },
  { to: '/settings', label: 'Settings', icon: 'settings' },
  { to: '/research', label: 'Research', icon: 'research' },
];

function Icon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    conversation: 'M4 5.5h16v11H9l-5 3v-14ZM8 9h8m-8 4h5',
    people: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM3.5 20a5.5 5.5 0 0 1 11 0M16 6a3 3 0 0 1 0 5.8M17 14a5 5 0 0 1 3.5 5',
    phone: 'M6 3h3l2 5-2 2c1 2 3 4 5 5l2-2 5 2v3c0 1-1 2-2 2C11 20 4 13 4 5c0-1 1-2 2-2Z',
    settings: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7ZM19.4 15l1.1 1.9-1.8 3-2.2-.6a8 8 0 0 1-1.8 1l-.4 2.2h-3.5l-.4-2.2a8 8 0 0 1-1.8-1l-2.2.6-1.8-3L5.7 15a8 8 0 0 1 0-2l-1.1-1.9 1.8-3 2.2.6a8 8 0 0 1 1.8-1l.4-2.2h3.5l.4 2.2a8 8 0 0 1 1.8 1l2.2-.6 1.8 3-1.1 1.9a8 8 0 0 1 0 2Z',
    research: 'M4 19V5m0 14h16M8 15l3-4 3 2 5-7',
  };
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={paths[name] || paths.conversation} /></svg>;
}

function Mark() {
  return <svg viewBox="0 0 48 48" aria-hidden="true"><path d="M14 8C8 12 5 18 5 24s3 12 9 16M34 8c6 4 9 10 9 16s-3 12-9 16" /><path d="M15 24h6m6 0h6M21 20c2-2 4-2 6 0m-6 8c2 2 4 2 6 0" /></svg>;
}

function Navigation({ mobile = false }: { mobile?: boolean }) {
  const links = navItems.map((item) => <NavLink key={item.to} to={item.to} className={({ isActive }) => `nav-link${isActive ? ' is-active' : ''}`}>
    <span className="nav-symbol"><Icon name={item.icon} /></span><span>{item.label}</span>
  </NavLink>);
  return <nav className={mobile ? 'mobile-nav' : 'nav-items'} aria-label={mobile ? 'Primary navigation' : 'Main navigation'}>
    {mobile ? <div className="nav-items">{links}</div> : links}
  </nav>;
}

function PageHeading({ eyebrow, title, summary, count }: { eyebrow: string; title: string; summary?: string; count?: string }) {
  return <header className="page-heading"><div><p className="eyebrow">{eyebrow}</p><h1>{title}</h1>{summary && <p className="heading-summary">{summary}</p>}</div>{count && <span className="heading-count">{count}</span>}</header>;
}

function Avatar({ person, className = '' }: { person: ContactSummary | { displayName: string }; className?: string }) {
  const initials = person.displayName.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase();
  return <span className={`person-monogram ${className}`}>{initials || '?'}</span>;
}

function statusLabel(message: VoiceMessageSummary): string {
  if (message.state === 'expired') return 'Audio expired';
  if (message.direction === 'received') return message.state === 'delivered' ? 'Saved on this device' : 'Received';
  if (message.state === 'delivered') return 'Delivered';
  if (message.state === 'accepted') return 'Stored · waiting for recipient';
  if (message.state === 'sending') return 'Sending';
  if (message.state === 'failed') return 'Could not send';
  return 'Saved on this device';
}

function VoiceNote({ message }: { message: VoiceMessageSummary }) {
  const { adapter, notify } = useProduct();
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => () => { if (audioUrl) URL.revokeObjectURL(audioUrl); }, [audioUrl]);
  const play = async () => {
    if (!adapter || loading) return;
    setLoading(true);
    try { const blob = await adapter.commands.getVoiceAudio(message.id); setAudioUrl(URL.createObjectURL(blob)); }
    catch (error) { notify(error instanceof Error ? error.message : 'Voice message audio is unavailable.'); }
    finally { setLoading(false); }
  };
  const received = message.direction === 'received';
  return <article className={`voice-message ${received ? '' : 'is-sent'}`}>
    <div className="message-author"><span className={`mini-avatar ${received ? 'avatar-mia' : 'avatar-self'}`}>{received ? (message.senderName?.[0] || 'C') : 'Y'}</span><span><b>{received ? (message.senderName || 'Contact') : 'You'}</b><small>{message.createdAt ? new Date(message.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''}</small></span></div>
    <div className="message-audio">{audioUrl
      ? <audio className="voice-player" controls preload="none" src={audioUrl} aria-label="Voice message playback" />
      : <button className="play-button" type="button" onClick={play} disabled={!message.hasAudio || loading} aria-label={loading ? 'Loading voice message' : 'Load voice message'}>{loading ? '…' : '▶'}</button>}
      <span className="waveform" aria-hidden="true">{Array.from({ length: 30 }, (_, i) => <i key={i} style={{ '--bar': `${5 + ((i * 13 + message.id.length) % 20)}px` } as CSSProperties} />)}</span>
      <span className="message-duration">{Math.floor(message.durationMs / 1000)}s</span></div>
    <div className="message-meta"><span>VOICE NOTE</span><span className="delivery-mark">{statusLabel(message)}</span></div>
    {!received && message.state === 'failed' && <button className="inline-action" type="button" onClick={() => void adapter?.commands.retryVoice(message.id).then((result) => { if (!result.accepted) notify(result.message || 'Could not retry this message.'); })}>Retry sending</button>}
    {message.lastError && message.state === 'failed' && <p className="message-save-state">{message.lastError}</p>}
  </article>;
}

function ConversationsPage() {
  const { adapter, state, notify } = useProduct();
  const navigate = useNavigate();
  const [consent, setConsent] = useState(false);
  const selected = state.contacts.find((contact) => contact.id === state.selectedContactId) || null;
  const call = async () => {
    if (!selected || !adapter) return;
    const result = await adapter.commands.startCall(selected.id, consent);
    if (result.accepted) navigate('/calls'); else notify(result.message || 'Could not start the call.');
  };
  return <div className="conversation-page">
    <PageHeading eyebrow="RECENT ACTIVITY" title="Conversations" summary="Calls and voice notes, designed to keep conversations going when connections falter." count={`${state.contacts.length} people`} />
    <div className="conversation-grid"><aside className="thread-index">
      <div className="section-overline">PEOPLE <span>{String(state.contacts.length).padStart(2, '0')}</span></div>
      {state.contacts.length ? state.contacts.map((contact, index) => <button key={contact.id} className={`thread-person ${selected?.id === contact.id ? 'selected' : ''}`} type="button" onClick={() => void adapter?.commands.selectContact(contact.id)}>
        <Avatar person={contact} className={['monogram-clay', 'monogram-sage', 'monogram-sand'][index % 3]} />
        <span className="thread-person-copy"><b>{contact.displayName}</b><small>{contact.online ? 'Available now' : 'Tap to open conversation'}</small></span>
        {contact.online ? <span className="unread-mark presence-online" aria-label="Available" /> : <span className="thread-time">AWAY</span>}
      </button>) : <div className="empty-state"><p>Your conversations start with people you know.</p><Link to="/contacts" className="quiet-link">Add a contact</Link></div>}
      {!!state.calls.length && <p className="index-footnote">Good to hear from you.<small>Recent calls are saved on this device.</small></p>}
    </aside>
    {selected ? <section className="message-thread" aria-label={`Conversation with ${selected.displayName}`}>
      <div className="thread-title"><div><p className="section-overline">{selected.conversationId ? 'YOUR CONVERSATION' : 'PAIRED CONTACT'}</p><h2>{selected.displayName}<span><i className={`presence ${selected.online ? '' : 'presence-away'}`} />{selected.online ? 'Available' : 'Away'}</span></h2></div>
        <button className="text-action" type="button" onClick={() => void call()} disabled={!selected.online || !!state.call}><Icon name="phone" /><span>Call</span></button></div>
      <div className="voice-thread-list" aria-live="polite">{state.voiceMessages.length ? state.voiceMessages.map((message) => <VoiceNote key={message.id} message={message} />)
        : <div className="empty-state thread-empty">{selected.online ? 'No voice notes yet. Start with a call or leave a voice note when available.' : 'Voice notes will appear here when this person reconnects.'}</div>}</div>
      <div className="composer-preview"><span className="composer-mark"><Icon name="conversation" /></span><span><b>Voice notes</b><small>{state.manualVoiceCanRetry ? 'Save the previous note before recording another.' : 'No rush — leave a little hello.'}</small></span><button type="button" disabled={!state.continuityStorageReady || !!state.call || state.manualVoiceRecording || state.manualVoiceCanRetry} onClick={async () => { const result = await adapter?.commands.startVoiceNote(selected.conversationId || ''); if (!result?.accepted) notify(result?.message || 'Could not start recording.'); }}>{state.manualVoiceRecording ? 'Recording…' : 'Record'}</button></div>
      {state.manualVoiceRecording && <div className="manual-recording-state" role="status"><span>● Recording a voice note · up to 10 seconds</span><button type="button" className="inline-action" onClick={async () => { const result = await adapter?.commands.stopVoiceNote(); if (!result?.accepted) notify(result?.message || 'Voice note could not be saved.'); }}>Finish and save</button></div>}
      {state.manualVoiceError && state.manualVoiceFailureConversationId === selected.conversationId && <div className="manual-recording-error" role="alert"><span>{state.manualVoiceError}</span>{state.manualVoiceCanRetry && <button type="button" className="inline-action" onClick={async () => { const result = await adapter?.commands.retryVoiceNote(selected.conversationId || ''); if (result?.accepted) notify('Voice note saved and queued.'); else notify(result?.message || 'Could not save the voice note.'); }}>Retry saving</button>}</div>}
      {selected.online && !state.call && <label className="continuity-consent"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} disabled={!state.continuityStorageReady} /><span><b>Help keep this call going if the connection falters</b><small>{state.continuityStorageReady ? 'Both people must agree before automatic voice recording can start.' : 'Voice delivery storage is getting ready; calling remains available.'}</small></span></label>}
      {state.call && <button className="clay-button return-call" type="button" onClick={() => navigate('/calls')}>Return to your call <span>↗</span></button>}
    </section> : <section className="message-thread conversation-placeholder"><p className="eyebrow">YOUR PEOPLE</p><h2>Choose someone to talk with.</h2><p className="muted">Your conversations and voice notes will stay together here.</p><Link className="clay-button" to="/contacts">Find people <span>↗</span></Link></section>}
    </div>
  </div>;
}

function ContactsPage() {
  const { adapter, state, notify } = useProduct();
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  const [working, setWorking] = useState(false);
  const [continuityConsent, setContinuityConsent] = useState(false);
  const create = async () => {
    if (!adapter) return;
    setWorking(true);
    const result = await adapter.commands.createInvitation();
    setWorking(false);
    if (result.accepted && result.code) notify('Invitation code is ready to share.'); else notify(result.message || 'Could not create an invitation.');
  };
  const pair = async (event: FormEvent) => {
    event.preventDefault(); if (!adapter || !code.trim()) return;
    const result = await adapter.commands.pairWithCode(code.trim());
    if (result.accepted) { setCode(''); notify('You’re paired.'); } else notify(result.message || 'Could not pair with that code.');
  };
  return <div className="people-page"><PageHeading eyebrow="YOUR PEOPLE" title="Contacts" summary="People you can call and share voice notes with." count={`${state.contacts.length} people`} />
    <div className="people-layout"><section className="people-list"><div className="section-overline">PAIRED CONTACTS <span>{String(state.contacts.length).padStart(2, '0')}</span></div>
      {!!state.contacts.length && <label className="continuity-consent contact-continuity-consent"><input type="checkbox" checked={continuityConsent} onChange={(event) => setContinuityConsent(event.target.checked)} disabled={!state.continuityStorageReady} /><span><b>Help keep calls going if the connection falters</b><small>{state.continuityStorageReady ? 'Automatic voice notes start only if the other person also agrees.' : 'Voice-note storage is getting ready; you can still make a regular call.'}</small></span></label>}
      {state.contacts.length ? state.contacts.map((person, index) => <article className="person-large" key={person.id}><Avatar person={person} className={['monogram-clay', 'monogram-sage', 'monogram-sand'][index % 3]} /><div><h2>{person.displayName}</h2><p><i className={`presence ${person.online ? '' : 'presence-away'}`} />{person.online ? 'Available now' : 'Not available right now'}</p></div><div className="person-actions"><button type="button" className="inline-action" onClick={() => { void adapter?.commands.selectContact(person.id); navigate('/conversations'); }}>Message</button><button type="button" className="inline-action" disabled={!person.online || !!state.call} onClick={async () => { const result = await adapter?.commands.startCall(person.id, continuityConsent && state.continuityStorageReady); if (result?.accepted) navigate('/calls'); else notify(result?.message || 'Could not start the call.'); }}>Call</button></div></article>)
        : <div className="empty-state">No contacts yet. Pair with someone using an invitation code.</div>}</section>
      <aside className="invitation-essay"><p className="eyebrow">PAIR A DEVICE</p><h2>Invite someone</h2><p>Invite someone you’d like to hear from.</p>
        {state.invitationCode ? <div className="invitation-code"><span>INVITATION CODE</span><b>{state.invitationCode}</b><small>Share this one-time code. It expires in 30 minutes.</small><div className="invite-actions"><button className="inline-action" type="button" onClick={() => void navigator.clipboard?.writeText(state.invitationCode || '').then(() => notify('Code copied.')).catch(() => notify('Select and copy the invitation code.'))}>Copy code</button><button className="inline-action" type="button" onClick={async () => { const result = await adapter?.commands.revokeInvitation(state.invitationCode || ''); if (result?.accepted) notify('Invitation code revoked.'); else notify(result?.message || 'Could not revoke the code.'); }}>Revoke</button></div></div>
          : <button className="clay-button" type="button" disabled={working} onClick={() => void create()}>{working ? 'Creating code…' : 'Create an invitation'} <span>↗</span></button>}
        <form className="pair-form" onSubmit={pair}><label htmlFor="pair-code">Have an invitation code?</label><input id="pair-code" className="field" value={code} onChange={(event) => setCode(event.target.value)} placeholder="Enter code" autoComplete="off" /><button className="join-button" type="submit" disabled={!code.trim()}>Pair contact</button></form>
      </aside>
    </div>
  </div>;
}

function durationText(call: NonNullable<AVCPViewState['call']>, now: number): string {
  if (!call.startedAt) return '—:—';
  const seconds = Math.max(0, Math.floor((now + call.serverClockOffset - call.startedAt) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function callResultLabel(result: string): string {
  const labels: Record<string, string> = { completed: 'Completed', declined: 'Declined', busy: 'Busy', missed: 'Missed', cancelled: 'Cancelled', failed: 'Failed' };
  return labels[result] || 'Call ended';
}

function CallsPage() {
  const { adapter, state, notify } = useProduct();
  const navigate = useNavigate();
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  const call = state.call;
  const end = async () => {
    if (!call || !adapter) return;
    const result = await adapter.commands.endCall(call.callId || '');
    if (!result.accepted) notify(result.message || 'Could not end the call.');
  };
  const phaseLabel = call?.phase === 'outgoing' ? 'Calling' : call?.phase === 'connecting' ? 'Connecting' : call?.phase === 'reconnecting' ? 'Reconnecting' : call?.appliedMode === 'ASYNC' ? call.recording ? 'Voice notes active' : call.continuity?.status === 'failed' ? 'Continuity paused' : 'Voice notes starting' : call?.phase === 'live' && call.appliedMode === 'LIVE' && call.mediaHealthy ? 'Live' : call?.phase === 'live' ? 'Connected' : 'On a call';
  const explanatory = !call ? '' : call.phase === 'outgoing' ? 'Waiting for them to answer.' : call.continuity?.message || (call.phase === 'reconnecting' ? 'Your call is still here while audio reconnects.' : call.appliedMode === 'ASYNC' && call.recording ? 'Voice notes are keeping the conversation going while the live connection recovers.' : call.mediaHealthy ? 'You’re talking live.' : 'Connecting your call.');
  return <div className={`call-page product-call call-${call?.phase || 'idle'}`}>
    {call ? <><div className="call-mast"><span className="call-state-label" role="status"><i />{phaseLabel}</span><span className="call-duration">{durationText(call, now)}</span></div>
      <div className="call-portrait"><div className="call-orbit orbit-one" /><div className="call-orbit orbit-two" /><div className="call-orbit orbit-three" /><div className="portrait-initials">{(call.peerName || '?').split(/\s+/).map((word) => word[0]).join('').slice(0, 2)}</div></div>
      <div className="call-copy"><p className="eyebrow">AVCP VOICE CALL</p><h1>{call.peerName || 'Your contact'}</h1><p className="call-description">{explanatory}</p>{call.recording && <p className="recording-notice" role="status">● Recording voice notes</p>}{call.startedAt && <div className="call-elapsed"><b>{durationText(call, now)}</b><span>CALL DURATION</span></div>}</div>
      <div className="call-bottom"><div className="call-controls"><button type="button" onClick={() => void adapter?.commands.setMuted(!call.muted)}><span>{call.muted ? '◌' : '◉'}</span><small>{call.muted ? 'Unmute' : 'Mute'}</small></button><button className="end-call" type="button" onClick={() => void end()}><span><Icon name="phone" /></span><small>End call</small></button><button type="button" onClick={() => navigate('/settings')}><span>⌁</span><small>Audio</small></button></div><div className="call-footnote"><span>VOICE WITH {call.peerName?.toUpperCase()}</span><span>{call.appliedMode === 'ASYNC' ? call.recording ? 'VOICE NOTES ACTIVE' : 'VOICE NOTES STARTING' : call.mediaHealthy ? 'AUDIO CONNECTED' : 'AUDIO CONNECTING'}</span></div></div>
    </> : <div className="no-active-call"><p className="eyebrow">CALLS</p><h1>No call in progress</h1><p>Choose someone from Contacts or Conversations to start a call.</p><Link to="/contacts" className="clay-button">Go to contacts <span>↗</span></Link></div>}
    {!call && <section className="call-history"><div className="section-overline">RECENT CALLS <span>GUEST PROFILE</span></div>{state.calls.length ? state.calls.map((item) => <div className="history-item" key={item.id}><span className="person-monogram monogram-sage">{item.name?.[0] || '?'}</span><span><b>{item.name}</b><small>{callResultLabel(item.result)} · {new Date(item.at).toLocaleString()}{item.startedAt && item.durationMs !== null ? ` · ${Math.floor(item.durationMs / 60000)}:${String(Math.floor((item.durationMs % 60000) / 1000)).padStart(2, '0')}` : ''}</small></span></div>) : <p className="empty-state">Calls from this guest profile will appear here. Older device-only entries are not available in this profile history.</p>}</section>}
  </div>;
}

function SettingsPage() {
  const { adapter, state, notify, account, setAccount } = useProduct();
  const [audio, setAudio] = useState<AudioSettingsSnapshot | null>(null);
  const [devices, setDevices] = useState<{ inputs: Array<{ deviceId: string; label: string; kind: string }>; outputs: Array<{ deviceId: string; label: string; kind: string }> }>({ inputs: [], outputs: [] });
  const [busy, setBusy] = useState(false);
  const [sampleUrl, setSampleUrl] = useState<string | null>(null);
  const outputSupported = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
  const refresh = async () => {
    if (!adapter) return;
    try { const [settings, list] = await Promise.all([adapter.audio.getSettings(), adapter.audio.enumerateDevices()]); setAudio(settings); setDevices(list); }
    catch (error) { notify(error instanceof Error ? error.message : 'Audio settings are unavailable.'); }
  };
  useEffect(() => { void refresh(); return () => { void adapter?.audio.stopMicrophoneTest(); }; }, [adapter]);
  useEffect(() => () => { if (sampleUrl) URL.revokeObjectURL(sampleUrl); }, [sampleUrl]);
  const replaceBlocked = !!audio && (audio.recording || audio.recorderStopping || state.audioTest.active || state.audioTest.recordingSample || (!!state.call && (!audio.mediaConnected || audio.appliedMode !== 'LIVE' || audio.transitionPending)));
  const testBlocked = !!audio && (audio.recording || audio.recorderStopping || (!!state.call && (!audio.mediaConnected || audio.appliedMode !== 'LIVE' || audio.transitionPending)));
  const change = async (action: () => Promise<{ accepted: boolean; message?: string }>, success: string) => {
    setBusy(true); const result = await action(); setBusy(false);
    if (result.accepted) { notify(success); await refresh(); } else notify(result.message || 'Could not apply this audio setting.');
  };
  const processing = [
    ['echoCancellation', 'Echo cancellation'], ['noiseSuppression', 'Noise suppression'], ['autoGainControl', 'Automatic gain control'],
  ] as const;
  return <div className="settings-page"><PageHeading eyebrow="THIS DEVICE" title="Settings" summary="Set up the sound that feels right for your calls." />
    <div className="settings-layout"><section className="settings-group"><div className="settings-group-head"><div><p className="section-overline">AUDIO</p><h2>Devices and processing</h2></div></div>
      <label className="setting-row"><span><b>Microphone</b><small>For calls and voice notes</small></span><select value={audio?.preferences.inputDeviceId || ''} disabled={busy || !audio?.supported.inputSelection || replaceBlocked} onChange={(event) => void change(() => adapter!.audio.selectMicrophone(event.target.value), 'Microphone preference saved.')}><option value="">Default microphone</option>{devices.inputs.map((device) => <option key={device.deviceId} value={device.deviceId}>{device.label || 'Microphone'}</option>)}</select></label>
      <label className="setting-row"><span><b>Speaker / output</b><small>Output for calls</small></span><select value={audio?.preferences.outputDeviceId || ''} disabled={!outputSupported || busy} onChange={(event) => void change(() => adapter!.audio.selectOutput(event.target.value), 'Speaker preference saved.')}><option value="">System audio</option>{devices.outputs.map((device) => <option key={device.deviceId} value={device.deviceId}>{device.label || 'Audio output'}</option>)}</select></label>
      {!outputSupported && <p className="audio-help">This browser does not offer output-device selection. On Android, use system audio routing or connected earphones.</p>}
      {audio?.supported.secureContext === false && <p className="audio-help" role="status">This page is using an insecure HTTP address. Android blocks microphone access, calls and voice recording here. Open AVCP through trusted HTTPS; localhost is only considered secure on the device running the browser.</p>}
      {processing.map(([name, label]) => <label className="setting-row processing-setting" key={name}><span><b>{label}</b><small>{audio?.effective[name] === undefined ? 'Browser default' : `Effective now: ${audio.effective[name] ? 'On' : 'Off'}`}</small></span><input type="checkbox" checked={audio?.preferences.processing?.[name] ?? audio?.effective[name] ?? false} disabled={busy || !audio?.supported.processing?.[name] || replaceBlocked} onChange={(event) => void change(() => adapter!.audio.setProcessing(name, event.target.checked), `${label} preference saved.`)} /></label>)}
      {replaceBlocked && <p className="audio-help">Microphone changes are paused while a test, voice recording or an audio transition is in progress.</p>}
      <section className="microphone-test" aria-labelledby="microphone-test-title"><div><p className="section-overline">MICROPHONE TEST</p><h3 id="microphone-test-title">Check your input</h3></div>
        <p className="audio-help" role="status">{state.audioTest.error || (state.audioTest.active ? state.audioTest.detected ? 'Microphone input detected.' : 'Waiting for microphone input…' : 'Start the test to see whether your microphone is picking up sound.')}</p>
        <div className="meter" role="meter" aria-label="Microphone input level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={state.audioTest.level}><span style={{ width: `${state.audioTest.level}%` }} /></div>
        <div className="settings-actions"><button className="inline-action" type="button" disabled={busy || !audio?.supported.microphoneTest || testBlocked || state.audioTest.active} onClick={() => void change(() => adapter!.audio.startMicrophoneTest(), 'Microphone test started.')}>Start level test</button>
          <button className="inline-action" type="button" disabled={!state.audioTest.active} onClick={() => void adapter?.audio.stopMicrophoneTest()}>Stop test</button>
          <button className="inline-action" type="button" disabled={busy || !audio?.supported.microphoneSample || testBlocked || state.audioTest.recordingSample} onClick={async () => { try { const blob = await adapter!.audio.recordMicrophoneSample(); setSampleUrl((previous) => { if (previous) URL.revokeObjectURL(previous); return URL.createObjectURL(blob); }); notify('Sample ready. Press Play when you want to listen.'); } catch (error) { notify(error instanceof Error ? error.message : 'Could not record a microphone sample.'); } }}>Record 5-second sample</button></div>
        {sampleUrl && <audio className="microphone-sample-player" controls preload="none" src={sampleUrl} aria-label="Recorded microphone sample" />}
      </section>
      <div className="settings-actions"><button className="inline-action" type="button" onClick={() => void refresh()}>Refresh devices</button></div>
    </section><aside className="settings-note"><p className="eyebrow">YOUR IDENTITY</p><h2>{account?.displayName || state.profileName || 'Guest profile'}</h2><p>{account ? account.email + ' · verified account' : 'Your guest identity and audio preferences stay on this device.'}</p>
      {account ? <button className="text-action" type="button" disabled={!!state.call} onClick={async () => { const response = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }); if (response.ok) { setAccount(null); window.location.assign('/account'); } else notify('Could not sign out right now.'); }}>Sign out</button> : <Link className="text-action" to="/account">Create an account or sign in</Link>}
      <button className="text-action" type="button" onClick={async () => {
        const name = window.prompt('What should people call you?', account?.displayName || state.profileName || '');
        if (!name?.trim() || !adapter) return;
        const result = await adapter.commands.saveDisplayName(name.trim());
        if (!result.accepted) { notify(result.message || 'Could not update your name.'); return; }
        if (account) {
          try { const response = await fetch('/api/auth/session', { credentials: 'same-origin' }); const data = await response.json(); if (response.ok && data.user) setAccount(data.user); }
          catch { notify('Name saved. Reopen Settings if the updated name is not shown yet.'); return; }
        }
        notify('Name updated.');
      }}>Change name</button>
      <div className="identity-line"><span className="person-monogram monogram-forest">{(account?.displayName || state.profileName || 'A')[0]}</span><span><b>{account?.displayName || state.profileName || 'AVCP guest'}</b><small>{account ? account.email : 'Guest identity · this device'}</small></span></div></aside></div>
  </div>;
}

function AccountPage() {
  const { account, setAccount, state, accountRequired } = useProduct();
  const navigate = useNavigate();
  const location = useLocation();
  const [actionTokens] = useState(() => { const params = new URLSearchParams(location.search); return { verify: params.get('verify'), reset: params.get('reset') }; });
  const verificationToken = actionTokens.verify;
  const resetToken = actionTokens.reset;
  const [mode, setMode] = useState<'login' | 'register' | 'forgot' | 'reset'>(resetToken ? 'reset' : 'login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [emailLink, setEmailLink] = useState('');
  const verificationStarted = useRef('');

  useEffect(() => {
    if (!verificationToken || verificationStarted.current === verificationToken) return;
    verificationStarted.current = verificationToken;
    setBusy(true);
    window.history.replaceState({}, '', '/account');
    fetch('/api/auth/verify', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: verificationToken }) })
      .then(async (response) => { const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Could not verify email.'); return data; })
      .then((data) => { setAccount(data.user); window.location.assign('/conversations'); })
      .catch((reason) => { setError(reason instanceof Error ? reason.message : 'Could not verify email.'); })
      .finally(() => setBusy(false));
  }, [verificationToken, setAccount]);

  useEffect(() => { if (resetToken) window.history.replaceState({}, '', '/account'); }, [resetToken]);

  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError(''); setMessage(''); setEmailLink('');
    try {
      const route = mode === 'register' ? '/api/auth/register' : mode === 'login' ? '/api/auth/login' : mode === 'forgot' ? '/api/auth/forgot-password' : '/api/auth/reset-password';
      const body = mode === 'register' ? { email, password, displayName } : mode === 'forgot' ? { email } : mode === 'reset' ? { token: resetToken, password } : { email, password };
      const response = await fetch(route, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Account request failed.');
      if (mode === 'login') { setAccount(data.user); window.location.assign('/conversations'); return; }
      if (mode === 'register') {
        setEmail(email.toLowerCase()); setMessage('Your account is ready. Verify your email before signing in.');
        if (data.verificationUrl) setEmailLink(data.verificationUrl);
      } else if (mode === 'forgot') {
        setMessage('If an account exists for that address, a password-reset email is on its way.');
        if (data.resetUrl) setEmailLink(data.resetUrl);
      } else {
        setMessage('Password updated. Please sign in with your new password.'); setMode('login'); window.history.replaceState({}, '', '/account');
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Account request failed.'); }
    finally { setBusy(false); }
  };

  const resend = async () => {
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/auth/verification/resend', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Could not send a verification email.');
      setMessage('If this account still needs verification, a new email is on its way.'); if (data.verificationUrl) setEmailLink(data.verificationUrl);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not send a verification email.'); }
    finally { setBusy(false); }
  };

  if (account && !verificationToken && !resetToken) return <div className="account-page"><PageHeading eyebrow="YOUR AVCP ACCOUNT" title="You’re signed in" summary="Your verified account can be used on another device." /><section className="account-card"><div className="identity-line"><span className="person-monogram monogram-forest">{account.displayName[0]}</span><span><b>{account.displayName}</b><small>{account.email} · verified</small></span></div><p>Pairing and call history are held by this AVCP server. Existing guest profiles remain separate until their owners deliberately pair again.</p><button className="clay-button" type="button" onClick={() => navigate('/conversations')}>Back to conversations <span>↗</span></button><button className="text-action" type="button" disabled={!!state.call} onClick={async () => { const response = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }); if (response.ok) { setAccount(null); window.location.assign('/account'); } }}>Sign out</button></section></div>;

  const title = mode === 'register' ? 'Create your account' : mode === 'forgot' ? 'Reset your password' : mode === 'reset' ? 'Choose a new password' : 'Sign in';
  return <div className="account-page"><PageHeading eyebrow="YOUR AVCP ACCOUNT" title={title} summary="Use a verified account to keep the same identity when you change devices." />
    <form className="account-card" onSubmit={(event) => void submit(event)}>
      {mode === 'register' && <><label className="form-label" htmlFor="account-name">Name</label><input id="account-name" name="avcp-registration-display-name" className="field" autoComplete="off" maxLength={48} required value={displayName} onChange={(event) => setDisplayName(event.target.value)} /><small className="account-help">This is the name your contacts will see.</small></>}
      {mode !== 'reset' && <><label className="form-label" htmlFor="account-email">Email</label><input id="account-email" className="field" type="email" autoComplete="email" maxLength={254} required value={email} onChange={(event) => setEmail(event.target.value)} disabled={mode === 'forgot' ? false : undefined} /></>}
      {mode !== 'forgot' && <><label className="form-label" htmlFor="account-password">Password</label><input id="account-password" className="field" type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={12} maxLength={128} required value={password} onChange={(event) => setPassword(event.target.value)} /><small className="account-help">Use 12–128 characters.</small></>}
      {error && <p className="account-error" role="alert">{error}</p>}{message && <p className="account-message" role="status">{message}</p>}
      {emailLink && <p className="account-message">Local development email link: <a href={emailLink}>open link</a></p>}
      <button className="clay-button" type="submit" disabled={busy}>{busy ? 'Please wait…' : mode === 'register' ? 'Create account' : mode === 'forgot' ? 'Send reset link' : mode === 'reset' ? 'Update password' : 'Sign in'} <span>↗</span></button>
      {mode === 'register' && (message || error) && email && <button className="text-action" type="button" disabled={busy} onClick={() => void resend()}>Send verification email again</button>}
      {mode === 'login' && error.toLowerCase().includes('verify your email') && email && <button className="text-action" type="button" disabled={busy} onClick={() => void resend()}>Resend verification email</button>}
      <div className="account-links">{mode === 'login' && <><button type="button" onClick={() => setMode('register')}>Create account</button><button type="button" onClick={() => setMode('forgot')}>Forgot password?</button></>}{mode !== 'login' && <button type="button" onClick={() => { setMode('login'); setError(''); setMessage(''); }}>Back to sign in</button>}</div>
      {!accountRequired ? <p className="account-help">Already using AVCP as a guest? Your guest identity remains available on this device. <Link to="/conversations">Continue as guest</Link></p> : <p className="account-help">A verified account is required to use AVCP in this environment.</p>}
    </form>
  </div>;
}

function ResearchPage() {
  const { adapter } = useProduct();
  useEffect(() => { void adapter?.commands.showResearch(true); return () => { void adapter?.commands.showResearch(false); }; }, [adapter]);
  return <div className="research-page"><PageHeading eyebrow="RESEARCH WORKSPACE" title="Research" summary="Diagnostics and experimental tools live separately from everyday conversations." /><div className="research-alert"><b>RESEARCH TOOLS</b><span>Live readings come from an active call. Simulator values are illustrative and never drive real call changes.</span></div></div>;
}

function ProfileDialog() {
  const { adapter, state, notify } = useProduct();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  if (!state.needsProfile || state.profileName) return null;
  return <div className="product-modal-backdrop"><form className="product-modal" onSubmit={async (event) => { event.preventDefault(); if (!adapter) return; setBusy(true); const result = await adapter.commands.saveDisplayName(name); setBusy(false); if (!result.accepted) notify(result.message || 'Could not save your name.'); }}>
    <div className="wordmark-symbol"><Mark /></div><p className="eyebrow">YOUR AVCP PROFILE</p><h2>What should people call you?</h2><p className="muted">Your guest identity stays on this device. You can change it later.</p><label className="form-label" htmlFor="profile-name">Your name</label><input id="profile-name" className="field" maxLength={48} required autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} /><button className="clay-button" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Continue'} <span>↗</span></button>
  </form></div>;
}

function IncomingDialog() {
  const { adapter, state, notify } = useProduct();
  const navigate = useNavigate();
  const [consent, setConsent] = useState(false);
  const incoming = state.incoming;
  if (!incoming) return null;
  const accept = async () => { const result = await adapter?.commands.acceptCall(incoming.callId, consent); if (result?.accepted) navigate('/calls'); else notify(result?.message || 'Could not answer the call.'); };
  const decline = async () => { const result = await adapter?.commands.declineCall(incoming.callId); if (!result?.accepted) notify(result?.message || 'Could not decline the call.'); };
  return <div className="product-modal-backdrop"><section className="product-modal" role="dialog" aria-modal="true" aria-labelledby="incoming-title"><p className="eyebrow">INCOMING CALL</p><div className="incoming-avatar">{incoming.peerName.split(/\s+/).map((word) => word[0]).join('').slice(0, 2)}</div><h2 id="incoming-title">{incoming.peerName} is calling</h2><p className="muted">AVCP voice call</p><label className="continuity-consent"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} disabled={!incoming.continuityAvailable || !state.continuityStorageReady} /><span><b>Help keep the call going if the connection falters</b><small>Both people must agree before automatic voice recording can start.</small></span></label><div className="modal-actions"><button className="join-button" type="button" onClick={() => void decline()}>Decline</button><button className="clay-button" type="button" onClick={() => void accept()}>Answer <span>↗</span></button></div></section></div>;
}

function App() {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [adapter, setAdapter] = useState<LegacyProductAdapter | null>(null);
  const [state, setState] = useState<AVCPViewState>(initialAVCPSnapshot);
  const [notice, setNotice] = useState('');
  const [account, setAccount] = useState<AccountUser | null>(null);
  const [accountRequired, setAccountRequired] = useState(false);
  const location = useLocation();
  const notify = (message: string) => { setNotice(message); window.setTimeout(() => setNotice(''), 3600); };

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const service = new LegacyProductAdapter(frame);
    const unsubscribe = service.subscribe((_event, snapshot) => setState(snapshot));
    setAdapter(service);
    return () => { unsubscribe(); service.dispose(); };
  }, []);

  useEffect(() => {
    let alive = true;
    fetch('/api/auth/session', { credentials: 'same-origin' }).then((response) => response.json()).then((data) => { if (alive) { setAccount(data.user || null); setAccountRequired(data.accountRequired === true); } }).catch(() => undefined);
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (location.pathname.endsWith('/research')) void adapter?.commands.showResearch(true);
    else void adapter?.commands.showResearch(false);
  }, [adapter, location.pathname]);

  const context = useMemo(() => ({ adapter, state, notify, account, setAccount, accountRequired }), [adapter, state, notify, account, accountRequired]);
  const connectionText = state.serverConnection === 'online' ? 'Ready to call' : state.serverConnection === 'connecting' ? 'Connecting…' : 'Reconnecting…';
  const protectedScreen = (screen: ReactNode) => accountRequired && !account ? <Navigate to={`/account${location.search}`} replace /> : screen;
  return <ProductContext.Provider value={context}>
    <iframe ref={frameRef} className={`engine-frame${location.pathname.endsWith('/research') ? ' engine-frame-research' : ''}`} src="/__avcp_legacy/index.html?runtime=1" title="AVCP communication services" allow="microphone; autoplay" tabIndex={-1} aria-hidden="true" />
    <header className="masthead"><Link className="wordmark" to="/conversations" aria-label="AVCP conversations"><span className="wordmark-symbol"><Mark /></span><span>AVCP</span></Link><Link className="profile-chip account-entry" to="/account"><span className={`connection-dot ${state.serverConnection}`} />{account?.displayName || state.profileName || connectionText}</Link></header>
    <div className="application-frame"><aside className="side-rail"><div className="rail-label">YOUR AVCP</div><Navigation /><div className="rail-bottom"><span className="rail-avatar">{state.profileName?.[0] || 'A'}</span><span><b>{state.profileName || 'Guest profile'}</b><small>On this device</small></span></div></aside>
      <main className={`screen screen-${location.pathname.split('/').filter(Boolean).at(-1) || 'conversations'}`}><Routes>
        <Route path="/" element={new URLSearchParams(location.search).has('verify') || new URLSearchParams(location.search).has('reset') ? <Navigate to={`/account${location.search}`} replace /> : <Navigate to="/conversations" replace />} />
        <Route path="/conversations" element={protectedScreen(<ConversationsPage />)} />
        <Route path="/contacts" element={protectedScreen(<ContactsPage />)} />
        <Route path="/calls" element={protectedScreen(<CallsPage />)} />
        <Route path="/settings" element={protectedScreen(<SettingsPage />)} />
        <Route path="/research" element={protectedScreen(<ResearchPage />)} />
        <Route path="/account" element={<AccountPage />} />
        <Route path="*" element={<Navigate to="/conversations" replace />} />
      </Routes></main>
    </div>
    <Navigation mobile />
    <ProfileDialog /><IncomingDialog />
    {notice && <div className="product-toast" role="status">{notice}</div>}
  </ProductContext.Provider>;
}

export { App };
