# DESIGN.md - OpenModelPlayground web

## Context (from discovery)

- Artifact type: SaaS application with a three-panel IDE at its centre; auth pages, a project list and settings share the same system.
- Positioning: technical, utilitarian.
- Audience: people who change open-weight model behaviour by hand and read the numbers that come back. Primary action: change the edits, run a benchmark, read the result.
- Adjectives: exact, instrumental, quiet, legible, physical.
- Visual word translations:
  - exact -> numbers in tabular figures, set in recessed readout windows; layer ranges drawn on a 24-cell scale, never only typed.
  - instrumental -> controls look like keys on a bench instrument: a defined lower edge, a 1px press.
  - quiet -> one grey panel colour carries 60 percent of the screen; colour appears only on the action key, focus and the lit readouts.
  - legible -> semi-condensed labels, 14px minimum, sentence case, no all caps.
  - physical -> panels meet at seams (a dark line over a light line), the frame is a darker bezel.
- Aesthetic essence: bench, readout, key.
- Single-minded proposition: the page is an instrument you adjust and read.
- References: admire the front panels of 1980s HP bench instruments (3478A multimeter, 8640B signal generator): warm-neutral grey panel, charcoal bezel, a single blue shift key, lit amber digits in a dark window; admire the density of a code editor's three panels. Avoid: the SaaS card kit; near-black with an acid accent; cream with terracotta.
- Mode: light (dark bezel frame); no dark theme in this release. Density: dense.
- Constraints: plain HTML, CSS, ES modules; no build step; no CDN; fonts vendored under `web/fonts/`; no explanatory copy; labels of one or two words; icons with `title` and `aria-label`; no dots of any kind as decoration or status.

## Aesthetic

- Direction: bespoke, "Bench". Industrial/utilitarian base, transposed from a specific produced system (HP bench-instrument front panels) rather than a mood.
- Candidates considered: "Bench" (instrument front panel), "Channel strip" (mixing console, edits as strips with mute and fader), "Drafting sheet" (engineering drawing with dimension lines). Picked by a fixed external rule (letters in the product name, mod 3), which landed on Bench.
- Defining trait: two materials only. Grey panel for everything you set; a charcoal bezel for the frame and for every reading the machine gives back.
- Signature move: readout windows. Every number the worker produces (credits, time running, benchmark original -> edited, separation, tune results) sits in a small recessed charcoal window in lit amber tabular figures. Nothing else on the page uses amber.
- Supporting device: the layer scale, a 24-cell strip that shows which layers an edit touches (in the edits list and inside every layer range control). It carries information; it is never decoration.

## Typography

- UI and body: Barlow | source: Google Fonts repository (github.com/google/fonts, ofl/barlow) | license: OFL 1.1. A grotesk drawn from California highway signage; reads like engraved panel lettering.
- Labels, headings, tabs: Barlow Semi Condensed | same source | OFL 1.1. Narrower so labels fit dense panels without shrinking below 13px.
- Mono: IBM Plex Mono | Google Fonts repository (ofl/ibmplexmono) | OFL 1.1. Used for the readout digits, the edits TOML text and endpoint paths only. Never for small grey labels.
- Scale: ratio 1.125 (major second), a deliberate tight choice for a dense tool, base 14px for UI.

| step | size | line-height | use |
|------|------|-------------|-----|
| xs | 12px | 1.35 | scale numbers, table meta |
| sm | 13px | 1.4 | labels, tabs, list rows |
| base | 14px | 1.5 | body, inputs, buttons |
| md | 16px | 1.4 | readouts, chat text |
| lg | 18px | 1.3 | section heads |
| xl | 22px | 1.2 | page titles |

- Weights: 400 body, 500 labels and keys, 600 page titles. Weight never changes between states.
- Tracking: 0 on body; +0.01em on semi-condensed labels; readouts 0.

## Color

- Strategy: instrument grey is the dominant, slightly cool (hue 240) so it never reads as beige. A charcoal bezel is the secondary mass. The only chromatic colours: key blue for the primary action, focus and selection; amber light inside readouts. Far from the indigo band (accent hue 240 at chroma 0.13 is a steel blue, the colour of the HP shift key).
- Distribution: 60 panel grey / 30 bezel charcoal and work surfaces / 10 blue and amber.
- Palette (role -> OKLCH | hex):
  - bg (panel): oklch(0.885 0.006 240) | #d6dadd
  - surface (work areas, inputs, editors): oklch(0.968 0.003 240) | #f3f5f6
  - sunk (wells, inactive tabs, scale cells): oklch(0.93 0.005 240) | #e5e8eb
  - bezel (frame, readout windows): oklch(0.285 0.012 240) | #252b30
  - bezel-2 (raised items on the bezel): oklch(0.35 0.012 240) | #353b40
  - bezel-fg: oklch(0.86 0.008 240) | #ccd2d6
  - fg: oklch(0.25 0.012 240) | #1d2227
  - muted: oklch(0.46 0.012 240) | #52595e
  - line (seams): oklch(0.79 0.007 240) | #b7bbbf
  - edge (control boundaries, 3:1 on panel): oklch(0.57 0.01 240) | #72787d
  - accent: oklch(0.47 0.13 240) | #00619b
  - accent-fg: oklch(0.985 0.004 240) | #f8fafd
  - select: oklch(0.89 0.045 240) | #c1dff6
  - lit (readout digits): oklch(0.83 0.135 75) | #faba59
  - lit-dim (readout units): oklch(0.66 0.07 75) | #ac8c61
  - success: oklch(0.5 0.11 150) | #2b7440
  - warning: oklch(0.55 0.12 65) | #a0600b
  - error: oklch(0.49 0.17 28) | #ac2722
- Measured contrast: fg/panel 11.3, muted/panel 5.0, muted/surface 6.5, accent/panel 4.7, accent-fg/accent 6.3, lit/bezel 8.3, lit-dim/bezel 4.6, error/panel 4.8, edge/panel 3.2.

## Spacing, radius, shadow

- Spacing base: 4px; scale 4, 8, 12, 16, 24, 32, 48.
- Radius: 3px (keys, inputs, readouts, tabs) and 999px (switch track only). One exception: `--r-lg` 16px for the trial composer and the user's chat bubble, which follow the shape of a chat client.
- Shadow approach: defined edge only. Keys carry a 1px edge plus a 2px darker bottom edge; readouts carry an inset 1px dark top edge. No diffuse drop shadows anywhere; popovers use the bezel colour edge and a 2px hard offset line beneath, no blur.

## Layout and composition

- Grid: application frame. A 44px bezel bar across the top of every page. The IDE is a three-panel grid (side | main / bottom) with draggable seams; sizes persist in localStorage.
- Spacing rhythm: 4-8px inside a control group, 16px between groups, 24-32px between page sections; seams instead of boxes.
- Signature layout move: the frame bar is the instrument's display strip. Left: a neutral placeholder box for the mark (a link to Projects) and the project name, which is renamed in place (click or Enter turns it into an input of the same type; Enter or blur saves, Escape cancels, an empty name reverts). Right: the runtime control and settings on every page after login.
- Runtime control (after Colab's Connect button): one joined key with a chevron. Off = accent "Connect"; starting = "Connecting" with the sweep line; ready = "CPU" or "GPU" (the worker's device) plus the running time in a lit readout. The key or the chevron opens a bezel popover: state, running time, credits, rate per hour, time left, idle timeout, Disconnect (or Connect) and "Buy credits". Jobs still connect on their own. The balance is not in the frame; it is the main readout on the settings page.
- Auth pages: the same frame bar (without account controls); the form sits in a 27rem surface column on the left, closed by a seam, the same shape as the IDE side panel. No centred card. The rest of the page holds the scene (see Imagery).
- Main panel: the open editor only. Replies are read in the Evals tab of the bottom panel.
- Bottom panel tabs: Benchmarks, Evals, Tune, Exports. Evals is a per-project prompt list (kept in localStorage) with three columns: Prompt, Original, Edited. Edited replies are shaded by how far each token moved (five steps each way, legend less/more); replies that share under 20 percent of their words are shown apart without shading. An edit change marks edited replies stale and re-runs them after 800ms, only while the tab is shown; one job runs at a time; Run becomes Stop. Under 640px of pane width the columns stack.
- Density: dense. Scanning: F; the edits list sits top-left.
- Side panel: Edits, Probes (with Gallery), Benchmarks. Edits render in the API's fixed order (merge, direction, expert, structure); there is no reordering. Benchmarks list the three built-in tiers as fixed rows and custom benchmarks with their kind and a delete key; a row opens its editor as a main-panel tab.
- Dashboard: a card grid (the one place cards are allowed). The first card creates a project: a name field and Create; the model defaults to Inkling 2 Mini. Each project card shows name, model, the Refusals (instant tier) and Accuracy (quick tier) pairs as Original and Edited numbers with bars on one 0-100 scale, and last change; a measure without results is left out, a missing side shows a dash. The card opens on click and has a delete key.
- Settings: a 15rem sidebar (Credits, Compute, API keys, Profile) beside one section at a time; the section is kept in the URL hash, and `profile.html` redirects to `#profile`. Credits leads with the balance in a large lit readout and the GPU time it buys, then Buy (packs) and Subscription side by side, then history. Without a subscription the plans are keys like the packs (credits / month, price); with one, a sunk box shows plan, credits, status (Active, Canceling, Past due), the renew or end date and Manage. API keys: create form, the one-time secret, the key list, then Agent setup, a read-only monospace block with a copy key whose key placeholder is filled in once a key is created. Profile: email, name, password, then Sign out and Delete account.
- Trial: one centred reading column (max 46rem). Before the first message the composer sits in the middle; after it, it docks at the bottom. The composer is one rounded box: an auto-growing textarea, then a row with the model picker, the Chat/Agent switch and a round send key that becomes stop. Enter sends, Shift+Enter breaks the line. User messages are soft right-aligned bubbles; replies are plain text; agent steps are collapsible blocks. A + key starts a new chat.
- Responsive: desktop-first (1024px is the narrowest IDE target); under 900px the side panel stacks above the main panel.

## Components and states

- Keys (buttons): primary = accent fill; secondary = surface fill, edge border, 2px darker bottom edge; tertiary = text in accent. Hover darkens fill one step; active moves 1px down and drops the bottom edge to 1px; focus = 2px accent ring via box-shadow with a 1px panel gap; disabled = 45 percent opacity, no pointer; busy = label replaced by a 3-bar progress mark, width kept.
- Icon keys: 28px square target (32px in the frame), icon 16px, `title` and `aria-label` with the action name.
- Switch: track 28x16 pill; on = accent track; off = sunk track with edge; the knob slides by transform only.
- Inputs: surface fill, edge border, label above in semi-condensed 13px; error = error border plus the API's message in error text directly under the field. Input text 14px (16px on touch widths).
- Segmented control: a row of joined keys; selected key = select fill and accent text.
- Tables and lists: text left, numbers right in tabular figures; rows separated by line seams, no zebra.
- Tabs: semi-condensed 13px; active tab = surface fill joined to the panel below, inactive = sunk.
- Instruments (editor bodies): controls are drawn as bench hardware, at the standard set by the layer strip. Probe tiles carry a mini separation trace; modes are pictogram keys (the selected one lit in the bezel); strength is a fader with a lit readout; the layer strip carries a peak knob and a source pin; targets are a block diagram (Attention, MLP); experts are a paint grid; structure is a loop diagram with pass keys; merge ratios are crossfaders; expert counts are cell rows. Every drag has a key equivalent and commits one undo step on release.
- Benchmark results: one table. Rows are benchmarks with plain measure names (Refusals, Drift, Accuracy, Score); columns Original and Edited, each a number then a bar on the same scale; the verdict is a word (Better, Worse, Same, Fewer, More) with a check or cross icon, so it never relies on colour. Run per row and Run all. No arrows. Custom benchmarks are rows like the built-ins.
- Benchmark editor: name, kind (Refusal or Choice) and Run in the header; refusal = a prompt list (paste, or drop .txt/.json/.jsonl); choice = question rows with lettered options and a radio for the correct one (paste or drop JSON). The bottom panel shows results only.
- Overlays: popover menus only (add edit, model picker, runtime); dialog only for account deletion. Focus moves in and returns to the trigger; Escape closes.
- Empty states: the action itself (an "Add" key or the create form) stands in the empty space, over a faint mark (see Imagery). No sentences.
- Loading: readouts show "--" until a value arrives; running jobs show a thin progress line on the key that started them.
- Errors: the API's short message, inline next to what failed. 402 shows "No credits" with a "Buy" link; 429 shows "GPU busy".
- Focus ring: `box-shadow: 0 0 0 1px var(--panel), 0 0 0 3px var(--accent)`.

## Motion

- Durations: 100ms (press, switch), 150ms (popover), 200ms (panel reveal).
- Easing: --ease-out cubic-bezier(0.23, 1, 0.32, 1); --ease-in-out cubic-bezier(0.77, 0, 0.175, 1).
- What animates: transform and opacity only; the switch knob, popover open from its trigger corner, the job progress line. The auth scene is the one continuous animation (canvas, 60fps, paused while the tab is hidden). Reduced motion: transitions removed, progress line stays static at its value, the scene draws one still frame.

## Iconography

- Set: custom, drawn for this project (see `web/icons/SOURCES.md`). Grid 20px, live area 16px, stroke 1.5px, square caps, miter joins, corners 0 to match the near-square 3px radius. Outline only; `currentColor`.

## Imagery and illustration

- Mode: drawn from the product's own forms, never pictures. The product's charts (separation per layer, histograms, tune scatter) are drawn as instrument traces: amber on bezel inside readout windows, or ink on surface in editors.
- Auth scene (`js/scene.js`): a canvas beside the form showing a slowly orbiting 3D bench: a ridgeline of layers that parts and closes, the 24-cell layer scale on the floor, lanes and an expert grid. Ink and accent tokens only, no text, `aria-hidden`; hidden under 900px.
- Marks (`js/marks.js`): faint static SVG line drawings behind empty areas: a ridgeline in the empty main panel, layer lanes under the edits list, a layer strip in empty bottom panes. Line colour at low contrast, `aria-hidden`, no pointer events, no text.
- Avoid: stock imagery, blobs, figurative illustration.

## Accessibility

- Contrast: AA verified for every text pair above. Focus: visible ring on every control; never obscured by the frame.
- Keyboard: all controls reachable; instruments are sliders, radios or toggles with arrow, Space and Enter handling; seams resize with arrow keys; Ctrl/Cmd+Z and Shift+Z for edits undo and redo outside text fields.
- Targets: at least 24px; icon keys 28px.
- Colour independence: on/off is a switch position plus state; selection is fill plus a left notch in the bezel colour; the trade-off front is filled markers joined by a line, other trials hollow.
- Reduced motion: honoured.

## Tokens (source of truth)

```css
:root {
  --font-ui: "Barlow", "Helvetica Neue", Arial, sans-serif;
  --font-label: "Barlow Semi Condensed", "Barlow", "Arial Narrow", sans-serif;
  --font-mono: "IBM Plex Mono", ui-monospace, Menlo, monospace;
  --t-xs: 0.75rem; --t-sm: 0.8125rem; --t-base: 0.875rem; --t-md: 1rem; --t-lg: 1.125rem; --t-xl: 1.375rem;
  --s-1: 4px; --s-2: 8px; --s-3: 12px; --s-4: 16px; --s-5: 24px; --s-6: 32px; --s-7: 48px;
  --r: 3px; --r-pill: 999px;
  --panel: oklch(0.885 0.006 240); --surface: oklch(0.968 0.003 240); --sunk: oklch(0.93 0.005 240);
  --bezel: oklch(0.285 0.012 240); --bezel-2: oklch(0.35 0.012 240); --bezel-fg: oklch(0.86 0.008 240);
  --fg: oklch(0.25 0.012 240); --muted: oklch(0.46 0.012 240);
  --line: oklch(0.79 0.007 240); --edge: oklch(0.57 0.01 240);
  --accent: oklch(0.47 0.13 240); --accent-fg: oklch(0.985 0.004 240); --select: oklch(0.89 0.045 240);
  --lit: oklch(0.83 0.135 75); --lit-dim: oklch(0.66 0.07 75);
  --ok: oklch(0.5 0.11 150); --warn: oklch(0.55 0.12 65); --err: oklch(0.49 0.17 28);
  --ease-out: cubic-bezier(0.23, 1, 0.32, 1); --ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);
  --d-1: 100ms; --d-2: 150ms; --d-3: 200ms;
}
```

- Adapter: plain CSS custom properties in `web/css/tokens.css` (with hex fallbacks).

## Cards and surfaces

- No cards, except the project grid on the dashboard. Areas are panel grey separated by seams; work areas (editors, lists, inputs) are surface. Nothing nests a bordered box inside another bordered box.

## Slop audit

- Date: 2026-12-07 | Result: fixed 6 tells and defects found in the screenshot pass (1440x900 and 1024x700).
- Fixed: a selected-row notch and a coloured left edge on tune rows (both read as side-tab borders; replaced by fill and square markers); a mark that looked like a menu icon (now a readout window with a step trace); a bare login page (now a side column); chart labels at 8px (now drawn 1:1 at 11px); form controls stretched to 800px (capped at 320px).
- Defects fixed: a class collision that collapsed the layer scale; "null" text in the tune header; benchmark form overlapping the table at 1024px; profile actions stretched full width.
- Checked: accent outside 250-320; no gradients; no cream; primary face is not on the ban list; no all-caps labels, no eyebrows, no numbered markers; no dot separators or status dots; no cards, no side-tab borders, no diffuse shadows; tabular numerals in every number column; focus visible; one signature (readouts).

- Revision 2026-12-07 (second round): one main panel (variants retired), Evals tab, dashboard stats without arrows, subscription, agent setup, profile in settings, auth scene and faint marks; no helper text added.

- Revision 2026-12-07: removed the credits readout and stop key from the frame (one runtime control instead); no status dots added for the runtime (state is the label); no arrow glyphs in results; no helper text in the new editors; cards limited to the dashboard.

## Changelog

- 2026-12-07: first version. Bench direction, tokens, components, IDE frame.
- 2026-12-07: screenshot pass; auth side column, plain panel two columns, chart sizes, markers instead of edge bars.
- 2026-12-07: owner review. Placeholder mark, in-place rename, gear icon, runtime Connect control, dashboard cards, settings sidebar, instruments for every editor, Edits in fixed order, benchmark results table and editor, chat-style trial.
- 2026-12-07: second round. Variants retired for one main panel; Evals bottom tab replaces try-it; dashboard stats; subscription and agent setup in settings; profile moved into settings; auth scene and empty-area marks.
