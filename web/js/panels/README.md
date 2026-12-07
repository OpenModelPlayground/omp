<!--
Main-panel variants: web/js/panels/{a,b,c}.js. project.html?panel=a loads a.js;
without `panel` (or if the module fails to load) plain.js is used.

  export function mount(el, ctx) -> { update(state), destroy() }

el      the main-panel area below the tab strip (the shell owns the tabs and the
        stack text view; `state.active === 'toml'` hides `el`).

ctx.pid                project id
ctx.project            { id, model, name }
ctx.model              model facts: { id, name, layers, hidden, experts,
                       expertsPerToken, loop: { start, end, passes }, block }
ctx.models             MODELS (js/models.js); ctx.loopBounds(model) -> valid loop ends
ctx.store              get(), subscribe(fn) -> unsubscribe, set(patch)
                       addEdit(type, extra) -> id, updateEdit(id, patch) (undefined
                       removes an optional key), removeEdit(id), moveEdit(id, index) (no-op:
                       edits keep the fixed order merge, direction, expert, structure),
                       toggleEdit(id), undo(), redo(), flush() -> current TOML
                       addProbe(), updateProbe(id, patch), flushProbe(id),
                       setProbe(id, patch), removeProbe(id), reloadProbes(),
                       reloadBenches(), addBench(extra) -> id (opens bench:<id>),
                       updateBench(id, patch) (debounced PUT), flushBench(id),
                       removeBench(id), rename(name), open(ref), close(ref), select(ref)
                       Every stack change is one undo step and autosaves (debounced PATCH).
ctx.api                js/api.js: one function per HTTP route
ctx.jobs               start(kind, input, {onProgress}) -> job {id, promise, cancel()}
                       run(kind, input, opts) -> result; fraction(state) -> 0..1 | null
                       402 and 429 are reported in the frame automatically.
ctx.tune               start(editId, method, trials), stop(), choose(trialIndex)
ctx.bench              shared benchmark results (js/project/results.js); keys are
                       tier ids or "custom:<id>": run(key), runAll(), list(state),
                       get(key) -> {orig, edit, running, fraction, error},
                       anyRunning(), subscribe(fn) -> unsubscribe
ctx.controls           shared builders (each returns an Element):
                       editEditor(ctx, edit), directionEditor, expertEditor,
                       structureEditor, mergeEditor, probeEditor(ctx, probe),
                       galleryView(ctx, g), probeResults(probe), tuneControl(ctx, edit),
                       benchEditor(ctx, bench), tryIt(ctx),
                       mountEditor(el, ctx) -> {update, destroy},
                       rangeNum, layerRange, layerOptional, ratioOptional, optional,
                       segField, selectField, probePicker, checks, numberList,
                       loopRange, promptList, separationChart, histChart, tuneChart,
                       editLabel(edit, state), editTitle(type), editLayers(edit, model),
                       miniScale(edit, model), probeName(state, ref), itemFor(state, ref)
                       instruments: probeTiles, pictoPicker, fader, layerStrip,
                       targetBlocks, expertGrid, loopDiagram, countCells, blendBar,
                       optionalInst, choiceList, parseChoices, normChoice
ctx.ui                 h(), icon(), key(), iconKey(), toggle(), seg(), readout(), fmt(), busy()
ctx.refOf(kind, id), ctx.parseRef(ref)   refs: "edit:e1", "probe:pr_x", "gallery:refusal", "bench:b_x" or
                       "bench:quick", "toml"
ctx.layout             showBottom('bench'|'tune'|'exports'), setTabsVisible(bool)

state (passed to update):
  project { id, name, model, stack (TOML), fp, base_fp }, edits [...], probes [...],
  gallery [...] (id "gallery:<name>"), benches [...], open [refs], active ref | null,
  saving, saveError, canUndo, canRedo,
  tune { editId, method, total, trials [{params, refusal, drift}], front [i], status, chosen },
  lease, me, exports
-->
# Main-panel variants

`plain.js` is the reference: it mounts the shared editor and the try-it area.
