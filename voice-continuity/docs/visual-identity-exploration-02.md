# AVCP Design Exploration 02 — Humanist Unbound

**Status:** Separate visual direction for product review. This is a standalone, illustrative prototype and is not connected to AVCP services.

## Open the prototype

From the repository root, run:

```powershell
cd voice-continuity
npm start
```

Then open `http://localhost:3000/design-exploration-02/index.html`. This route uses the existing Node static server. It does not require a build step or new dependency. The prototype has its own HTML, CSS and JavaScript in `client/design-exploration-02/`; it does not mount React or call the adapter, API, WebSocket, WebRTC, media, recording, messaging, pairing or research services.

Select any of the five destinations from the left rail on desktop or the labeled bottom navigation on mobile. In the masthead, buttons 01–03 switch between the three identity mark studies. On the call screen, use “Preview the call experience” to see calling, connecting, live, reconnecting and ended treatments. The pairing, call, audio and recording actions only show a prototype explanation. No microphone or audio file is accessed.

## Design direction

**Humanist Unbound** keeps the warmth and people-first intent of the original Unconventional Humanist concept, then pushes its composition and type contrast harder. A large editorial serif carries emotion and wayfinding; the interface remains a clean sans-serif; technical notes use a restrained monospace. Warm paper and forest green establish the field, and signal clay is reserved for emphasis, active navigation and important transitions.

The direction uses asymmetry where it helps the story: voice notes sit in an intentionally uneven thread, people are treated as a circle rather than cards, and the active call gets a deep-green stage. Functional settings use calm ruled rows. Research shifts into a small technical notebook with aligned sample measurements and explicit example labels.

### Color tokens

| Token | Value | Use |
|---|---|---|
| `paper` | `#EEE5D7` | Main canvas |
| `paper-light` | `#F7F1E8` | Voice note and reading surfaces |
| `paper-deep` | `#DFD0BB` | Deeper paper tones |
| `forest` | `#20352E` | Navigation, headings, active-call stage |
| `forest-2` | `#314A3F` | Secondary forest detail and presence |
| `clay` | `#A23E2D` | Editorial emphasis, action and active state |
| `clay-light` | `#F1DED3` | Selected conversation background |
| `sand` | `#D5C3A8` | Warm secondary tone |
| `sage` | `#78816F` | Quiet supporting color |
| `muted` | `#59635B` | Secondary text |
| `rule` | `#C9BDA9` | Dividers and field boundaries |

The clay value was darkened from the starting suggestion to `#A23E2D` so it reads more clearly against the warm paper while retaining a warm signal color. Forest is the main anchor; paper carries most of the product; clay is an accent rather than an equal third field. Sage and sand are used sparingly.

Calculated contrast for key text pairs is 10.45:1 for forest on paper, 5.16:1 for clay on paper, 5.01:1 for muted text on paper, and 4.94:1 for clay on the selected conversation surface. On the forest call stage, the main light text is 9.13:1 and clay display text is 5.54:1. These sample checks meet WCAG AA contrast for normal text; they do not certify every combination or replace accessibility review.

### Typography roles

| Role | Stack | Use |
|---|---|---|
| Display | `Bodoni MT`, `Didot`, `Georgia`, `Times New Roman`, serif | Large editorial headings, selected names, expressive italics |
| Interface | `Trebuchet MS`, `Segoe UI`, Arial, sans-serif | Navigation, controls, names, body copy |
| Technical | `Consolas`, `Courier New`, monospace | Times, identifiers, research values and evidence labels |

Only system font stacks are used; there are no downloaded or embedded font files. Availability and appearance vary by platform. If Bodoni or Didot is absent, Georgia is the practical fallback. Typography should be revisited on Android and on systems without those high-contrast faces before a product implementation is chosen. No font license is redistributed by this prototype.

## Three AVCP mark studies

Use 01–03 in the masthead to see the marks at prototype size. All three are original inline SVG line forms and work in a single color.

1. **Signals meeting:** two unlike forms turn toward a common space. It suggests two people arriving in the same conversation.
2. **Continuity through an interval:** a single path crosses a visible interruption and resumes on the other side. It gives the most direct visual account of AVCP’s continuity idea without a network icon.
3. **Shared space:** two participant forms face outward from a common center, held together by aligned strokes. It emphasizes the conversation as a shared place.

The mark picker is exploratory. It does not persist a brand choice and is not a settings control from the product.

## Five screen studies

### Conversations

The emotional center is a large “The things we keep” headline followed by a compact people index and one broad voice-note thread. Uneven message alignment, a human-scale note between recordings and a restrained waveform differentiate voice messages from ordinary chat bubbles. The device-local activity note avoids implying synchronized history.

On mobile, the people index becomes a compact strip above the selected thread so a conversation remains a single vertical reading surface.

### People

Names and availability carry more weight than utility buttons. Invitation pairing sits beside the circle as a personal note, with a clear one-time-code area and plain explanation. The mobile version stacks the circle first and the invite below it, keeping the people visible before the form.

### On a call

The call view is the signature composition: a forest stage, layered but static orbit lines, a distinctive participant monogram, large name typography and familiar, thumb-sized call controls. The illustrative state preview demonstrates five distinct states:

- **Calling:** “Calling” / “The invitation is on its way.”
- **Connecting:** “Connecting” / “Finding a clear path between you.”
- **Live:** “Here with you” / “Connected · sound is carrying.”
- **Reconnecting:** “Finding our way back” / “Your call is still here while sound reconnects.”
- **Ended:** “Until next time” / “This conversation has ended.”

The internal sample state is not evidence of actual media or connection health. The prototype labels itself as illustrative and says that no microphone is active.

### Settings

Audio preferences appear in calm, predictable rows rather than expressive cards. Device controls are disabled previews, and explanatory copy makes clear they are not active settings. A privacy note separates settings from voice capture.

### Research

Research uses technical typography, ruled measurement lines and explicit `ILLUSTRATIVE STUDY` / `DEMO` language. Proposed and applied modes are separate fields to avoid implying that a policy decision proves a completed handoff. All numeric values are examples, not measurements from AVCP.

## Comparison with the first Humanist direction

| Area | Original Unconventional Humanist | Humanist Unbound |
|---|---|---|
| Character | Warm, approachable, softly asymmetrical | Bolder, editorial, more identity-led |
| Display typography | Cambria paired with Trebuchet MS | Bodoni/Didot-style contrast with explicit sans and mono roles |
| Conversation composition | Familiar split list and thread | Oversized story heading, broad uneven thread, leaner visual furniture |
| Message language | Rounded, calm voice-note rows | Paper-like voice slips, a more visible rhythm and authored waveforms |
| Contact focus | Split contact and pairing panel | People-first list with a personal invitation note |
| Active call | Loose orbit treatment in a lighter surface | Dedicated forest stage with participant signature and distinct previewable states |
| Research | Existing product-like sample panels | Separate field notebook with prominent demo labeling |
| Main risk | Could be read as a gentle, familiar app template | Expressive serif and headline scale could compete with daily content |

The original studies remain untouched. This direction uses the approved warm palette as a starting point but refines the contrast and hierarchy. It is a new composition rather than a restyle of the previous screens.

## Responsive behavior and accessibility

- At 740px and below, the rail becomes a five-item labeled bottom navigation, with safe-area padding for phone screens.
- Conversations, people, settings and research switch to one-column reading layouts. The call becomes a dedicated vertical stage with controls grouped at the bottom.
- Motion is limited to screen arrival and a quiet connection-state cue; `prefers-reduced-motion` disables both.
- Navigation uses buttons with `aria-current`; focus rings remain visible; mark choices have accessible names; the call preview has a label; research example status is written in text.
- The screenshot review used 1440 × 1000 desktop and 390 × 844 mobile viewport overrides. Mobile screens scroll vertically and keep navigation fixed; no horizontal overflow was visible at the checked 390px viewport.

This is an exploration, not an accessibility sign-off. Before adoption, run contrast checks for all text and state combinations, test at 200% zoom, and validate touch targets, keyboard order and screen-reader announcements on desktop and Android. System font fallback differences require a cross-device review.

## Captures and review

The browser review captured all five destinations at desktop and phone viewport sizes: Conversations, People, On a call, Settings and Research. The captures were displayed in the design review conversation. This repository does not store screenshot image files; the responsive prototype itself is the reusable visual artifact.

For a repeatable review, open the five destinations in the prototype and capture at **1440 × 1000** and **390 × 844** viewport sizes. The mobile screens are intentionally scrollable; for longer pages, capture the top and the lower content after scrolling. The active-call screen contains a state selector; make additional captures for its five states if the call-state treatment is under review.

## Recommendation

Take **Humanist Unbound** forward as the lead direction for the next comparison, with **mark 02 (Continuity through an interval)** as the strongest mark candidate. It expresses the product’s promise most directly while remaining distinct from a generic speech or telephone symbol. Keep mark 01 as the warmer alternative and mark 03 as a more partnership-oriented alternative.

Keep the concept’s expressive headline scale as a design tool, not a rule for every screen. The final product should reduce headline size on dense or task-focused views, and use the interface face for routine actions. Before choosing, compare the three marks at favicon size and in monochrome, test the live/reconnecting call states on an actual phone, and review the Research page with a genuinely dense evidence set. This is a recommendation only; no direction has been selected or implemented in the product.

## Scope and limitations

- Only this new design exploration directory and this document belong to this milestone.
- Existing production frontend, first three explorations, React foundation, API and communication engine are not changed.
- All people, timestamps, delivery states and measurements are sample content.
- The call and invitation controls do not perform real actions, and sample audio does not play.
- The screenshots are browser-rendered design-review captures, not physical-device validation.
