# AVCP Phase 2 — Visual Identity Exploration

**Status:** Three isolated visual prototypes for review. These are design studies, not product interfaces.

## Open and compare

From the repository root, start the existing Node server:

```powershell
cd voice-continuity
npm start
```

Open `http://localhost:3000/design-exploration/index.html`. The legacy app at `/` and React foundation at `/foundation/` are unchanged. The exploration is plain HTML, CSS and JavaScript; no build step, API, WebRTC, media permission, or new dependency is involved. Use the navigation at the top of each study to switch concept; use the prototype navigation to move through Conversations, Contacts, Active call, Settings and Research. Resize the browser to compare desktop and mobile; at 780px and below, the shell changes to a mobile layout with labeled bottom navigation. Prototype controls are illustrative and deliberately disabled.

For a direct concept link:

- `http://localhost:3000/design-exploration/quiet-editorial.html`
- `http://localhost:3000/design-exploration/atmospheric.html`
- `http://localhost:3000/design-exploration/humanist.html`

If you want to preview from disk instead, open `client/design-exploration/index.html` in a browser. Running through Node is preferable because it uses the same local origin as the existing project.

## Three directions

### A — Quiet editorial

**Feeling:** patient, composed, readable. The interface borrows the rhythm of a printed correspondence journal rather than a dashboard.

- **Composition:** warm paper, a wide typographic masthead, thin rules and a horizontal navigation row. Conversation content sits in open columns; selected people are rows rather than nested cards. The call screen centers the person and timer inside generous whitespace. Research becomes a ruled field notebook with tabular measurement lines.
- **Typography:** Georgia for display, Segoe UI/Arial for controls, Consolas for identifiers and measurements. Georgia's moderate contrast gives headings a human, literary note. Keep body copy in a familiar sans for fast scanning. Monospaced type is reserved for run IDs, times and measurements.
- **Palette tokens:** paper `#F4F0E6`; surface `#FAF8F1`; ink `#26261F`; muted `#77766C`; terracotta accent `#A74731`; olive status `#63806C`; rule `#D8D2C5`.
- **Mark:** two open vertical strokes with three short line marks between them. It can be recognized in one color as a conversation held open; it does not depend on a blue tile or a gradient.
- **Iconography and motifs:** spare 1.6px line icons, margin labels, small folio numbers, continuous hairline rules and an occasional terracotta editorial mark.
- **Interaction:** active navigation gets a simple underline and text change; selection uses a quiet paper tint. Motion is limited to a short color transition. Focus remains high contrast.

### B — Atmospheric

**Feeling:** intimate, calm and present. The deeper surfaces make the active conversation feel like a quiet room, while the navigation stays stable and legible.

- **Composition:** a persistent vertical rail sits beside a dark, spacious conversation surface. The conversation list and message timeline share one field, separated by fine lines. The call screen uses a restrained concentric halo around the caller. Research resembles a separate instrument panel without turning the product screens into a monitoring dashboard.
- **Typography:** Palatino Linotype/Book Antiqua for select display moments, Segoe UI for navigation and controls, Consolas for measurements. Serif use is intentionally limited to names and large headings; content stays in a clear sans.
- **Palette tokens:** deep ground `#15151A`; surface `#211F28`; raised surface `#292730`; ink `#E6DFD3`; muted `#AAA19A`; warm accent `#CF9271`; quiet status `#B3C1A5`; rule `#46414A`.
- **Mark:** a single interrupted orbit with a small point and an inner return arc. In monochrome it suggests a connection that can leave and come back.
- **Iconography and motifs:** low-detail line drawings, quiet orbit geometry and stable spatial anchors. No blur, glass panels or decorative gradients.
- **Interaction:** selection changes the surface and accent, never only the hue. Call and reconnecting states use a label and symbol. Avoid animated pulsing that could be mistaken for real network health.

### C — Unconventional humanist

**Feeling:** warm, observant and a little unexpected. It gives everyday communication a more personal character while retaining crisp status language.

- **Composition:** an asymmetrical, softly patterned conversation field; open, irregularly rounded message forms; and compact navigation chips. Contacts/pairing uses a calm split composition. The call view uses a looser drawn orbit, not a generic avatar card. Research borrows the same type hierarchy but removes the playful surface treatment around measurements.
- **Typography:** Cambria for display, Trebuchet MS for functional labels and copy, Consolas for technical values. Cambria's sturdy forms and Trebuchet's open shapes create a more conversational tone. Use the humanist face for body text only where it remains comfortable at small sizes.
- **Palette tokens:** oat `#F1E9DD`; soft surface `#F9F5ED`; forest ink `#26352E`; muted green-gray `#68756D`; coral `#BD5542`; moss status `#617361`; warm line `#D6CBBB`; pale clay `#F0DACE`.
- **Mark:** an open speech contour with two unequal text strokes. Its slightly asymmetric shape is memorable in monochrome and can extend into paired brackets or message illustrations.
- **Iconography and motifs:** line symbols with subtly varied geometry, imperfect oval outlines, corner radii that vary by component, small dotted paper texture and a consistent coral/forest contrast.
- **Interaction:** direct state changes with a small shape or fill adjustment; no bounce or playful motion in error/call recovery states. The visual warmth never replaces explicit text feedback.

## Typography, availability and licensing

These prototypes use local system fonts only; they do not request fonts from a third-party host or bundle font files. Georgia, Segoe UI, Arial, Consolas, Cambria, Trebuchet MS, Palatino Linotype and Book Antiqua are common desktop system fonts, but availability varies by operating system and installed font set. Each CSS stack includes a generic fallback. The visual previews were authored against Windows system-font stacks; compare on Android before choosing a final family.

The prototype does not redistribute or embed font software. The named fonts are supplied under the applicable operating-system/font licenses; those licenses should be checked before packaging font files with the product. If AVCP later self-hosts a brand family, choose a family with a clear web-embedding license (for example, an SIL Open Font License family), retain its license and notices, and test the actual files across platforms. Do not assume a system font license permits redistribution.

## Tokens and accessible color use

Each concept's custom properties are defined near the beginning of `client/design-exploration/prototype.css`; its identity mark and type stacks are defined in `prototype.js` and the page-level CSS. The palette descriptions above are the same values used in the prototypes.

The palette is not the only carrier of state. Availability has a written label, unread state uses both a dot and accessible name, and delivery status includes a check/arrow and text. `aria-current` marks the active navigation destination. Disabled prototype controls cannot start calls, change audio settings or issue pairing requests. The mobile bottom navigation keeps visible labels. Keyboard focus is visible and reduced-motion settings are respected.

These are exploratory contrast choices, not a completed accessibility certification. Before selecting a direction, verify every foreground/background pair at final text size against WCAG AA, inspect the page at 200% zoom, verify keyboard order and screen-reader announcements, and test mobile touch targets on a real device. In particular, review small muted labels and the atmospheric palette carefully.

## Comparison

| Measure | Quiet editorial | Atmospheric | Unconventional humanist |
|---|---|---|---|
| Distinctiveness | High through editorial spacing and rules | High through dark room-like composition and orbit mark | Very high through asymmetric form and humanist marks |
| Typography | Literary display, very readable functional text | Intimate display accents; calm sans body | Most expressive pair; needs careful body-size testing |
| Visual hierarchy | Strong and quiet; relies on scale and whitespace | Strong in low light; persistent rail anchors movement | Strong but more active; composition must not compete with message content |
| Desktop usability | Excellent for focused conversation reading | Excellent for a persistent multi-destination workspace | Good; asymmetry should be moderated on dense screens |
| Mobile usability | Very good: compact, linear and spacious | Good: immersive, but dark surfaces need glare/contrast review | Very good when rounded shapes are restrained; keep nav labels legible |
| Accessibility | Strongest baseline for reading and low cognitive load | Good if muted text and subtle states pass contrast tests | Good if texture, small labels and expressive type stay secondary |
| Communication fit | Thoughtful and personal, but could feel literary | Intimate and present; stronger emotional atmosphere | Most explicitly human, approachable and memorable |
| Research fit | Very good as a field notebook | Very good as an instrument room | Good if research panels become more neutral and information-dense |
| Long-term recognition | Margin mark + folio/rule system | Orbit mark + quiet, layered dark space | Speech contour + asymmetry and shape language |

### Recommendation for the next review

Use **Unconventional Humanist** as the lead direction to test because its mark and form language are the easiest to recognize without color, and the product is about human connection. Borrow Quiet Editorial's restraint, message readability and uncluttered hierarchy as guardrails. Keep Atmospheric as an alternative for the active-call experience, but do not mix all three palettes or motifs into a single system.

This is a recommendation for the next design review, not a final selection. Compare all three with the same content at desktop and mobile scale before choosing. A refinement round should test the selected direction on incoming call, reconnecting, voice-message failure, settings permission denial and a dense Research measurement state.

## Implementation techniques and limits

- Each prototype is an independent HTML entry point with shared screen templates and a separate `data-concept` CSS theme. Screen navigation is small vanilla JavaScript; there is no React mount, adapter, API call, service worker change or product-service dependency.
- All five destinations are represented. The required Conversations, Contacts/pairing, Active call and Research screens are present, and Settings is included to exercise the full proposed information architecture.
- Responsive CSS reflows the conversation list, selected conversation and controls to a phone layout below 780px. The same content can be viewed by resizing the browser; it is not a screenshot mockup.
- Names, status, durations, delivery labels and measurement values are illustrative. No call, pairing, measurement, recording or delivery operation occurs.

## Desktop and mobile captures

The rendered desktop and 390px mobile captures were reviewed in the browser during this exploration. The three pages below are the live responsive prototypes; resizing the browser reproduces the same layouts without relying on static mockup images:

- [Quiet editorial](http://localhost:3000/design-exploration/quiet-editorial.html)
- [Atmospheric](http://localhost:3000/design-exploration/atmospheric.html)
- [Unconventional humanist](http://localhost:3000/design-exploration/humanist.html)

The browser captures are included inline in the accompanying design review. No screenshot image files are committed in this exploration area.
