# AVCP Humanist Unbound — Focused Visual Refinement

Humanist Unbound is the selected visual foundation for this study. This refinement makes it read like a communication product people can open throughout the day: conversations, contacts and call actions come first; the continuity identity supports them quietly.

## Open the study

From the repository root:

```powershell
cd voice-continuity
npm start
```

Open `http://localhost:3000/design-exploration-02/index.html`. The study is plain HTML, CSS and JavaScript, served by the existing Node server. It does not call the API, React foundation, WebSocket, WebRTC, recording, pairing, messaging or delivery services. Its people, activity, call duration, delivery labels and Research measurements are illustrative.

## What changed

- Removed the oversized editorial introductions and repeated explanatory copy. Each destination now uses a compact title and puts its main content near the top.
- Made Conversations the clear opening screen, with a short first-visit introduction to calls, voice notes and the quieter continuity benefit, followed by a scannable recent list, an unmistakable selected contact, a direct Call action and compact voice-message rows.
- Made the sample outgoing note show **Saved on this device** separately from **Sending**. Inbound examples say **Delivered**. These are static illustrations, not delivery claims from AVCP.
- Simplified Contacts and pairing into a recognizable list, clear availability, one-time code creation and a straightforward code-entry area.
- Kept the deep forest call stage as the visual signature. The participant, plain-language call state, duration and call controls take priority; state motion was removed. The preview can show Calling, Connecting, Live, Reconnecting and Ended.
- Made Settings more compact while retaining microphone, speaker, echo cancellation, noise suppression, automatic gain control and a short privacy note.
- Kept policy names, technical measurements and example labels inside Research. Research data remains explicitly marked as illustrative.
- Replaced symbolic navigation glyphs with familiar line icons and visible labels. The mobile bottom navigation stays labeled and touch-friendly.
- Removed the in-header mark selector. Refined the single AVCP mark into two open participant arcs with a small bridge across an interval; no alternate logo set was added.
- Added two small human touches in context: “No rush — leave a little hello” beside voice recording, and “Invite someone you’d like to hear from” in pairing. The rest of the interface stays concise.

## Identity and system

The warm paper, deep forest and terracotta identity remains. Forest anchors navigation and the call stage; paper carries most reading surfaces; terracotta signals active selections and a few important actions. The single mark's paired arcs frame a short bridge over a deliberate interval, expressing people staying connected through a pause without relying on color alone.

| Token | Value | Main use |
|---|---|---|
| Paper | `#EEE5D7` | Main canvas |
| Light paper | `#F7F1E8` | Voice-note surfaces |
| Forest | `#20352E` | Navigation, headings, active-call stage |
| Forest secondary | `#314A3F` | Secondary details and presence |
| Signal clay | `#A23E2D` | Selected state and primary action |
| Clay wash | `#F1DED3` | Selected conversation |
| Muted text | `#59635B` | Supporting interface text |
| Rule | `#C9BDA9` | Dividers |

Typography still has three roles: Bodoni MT / Didot / Georgia for selected display moments; Trebuchet MS / Segoe UI / Arial for the interface; Consolas / Courier New for Research and technical metadata. These are system stacks only; no fonts or dependencies are downloaded. Appearance depends on installed fonts, so Android font fallback still needs review.

Calculated contrast for key pairs: forest on paper **10.45:1**, clay on paper **5.16:1**, muted text on paper **5.01:1**, and clay on the selected conversation surface **4.94:1**. These checks support the chosen hierarchy but are not a full accessibility audit.

## Screen behavior

### Conversations

The opening view now briefly explains that AVCP is for calling people and sharing voice notes, with connection resilience as a supporting benefit. Recent conversations and activity remain the focus below it. The selected thread shows identity, availability, an obvious call action, compact audio waveforms and readable delivery labels. The local-save status is separate from the transfer state. The prototype banner clarifies that sample statuses are not live data.

### Contacts

Names and presence are the main scanning cues. Invitation creation and code entry use familiar labels and a compact panel.

### On a call

The forest stage remains distinct from the rest of the app. The participant name is the display-typography moment; the state and controls use the interface face. Duration appears after a call is connected and remains visible during reconnecting and ended previews. The small state selector is a prototype review control, not a product feature.

### Settings

Audio preferences are organized as short, consistent rows. The controls are disabled examples and do not change the device. Privacy information is present without dominating the page.

### Research

Research is the only screen with P1/P2/P3 policy names and WebRTC-style metrics. `ILLUSTRATIVE STUDY` and `DEMO` labeling makes the sample values explicit; proposed and applied modes remain distinct.

## Responsive and interaction notes

Desktop uses a compact navigation rail beside the current destination. At 740px and below, it becomes labeled bottom navigation and each screen reflows for phone use. Conversations show the recent list before the selected thread; the call becomes a dedicated vertical stage with controls grouped at the bottom. Reduced-motion preferences are respected, and keyboard focus remains visible.

The sample call-state control previews Calling, Connecting, Live, Reconnecting and Ended in plain language. Pairing, call, mute, speaker and recording actions only explain that the prototype is disconnected. Sample audio is not played and no microphone permission is requested.

## Scope and verification

Only `client/design-exploration-02/index.html`, `unbound.css`, `unbound.js` and this document were changed. The first three studies, production app, React foundation, server and communication engine remain untouched. No dependency was added and no commit was made.

The JavaScript syntax check and `git diff --check` passed. The prototype was reviewed in the browser at desktop and phone sizes, including its five destinations and call-state preview. No automated test suite or physical-device test was run. Contrast checks, Android font appearance, screen-reader behavior and actual touch comfort still need device-level review before this direction becomes the production interface.
