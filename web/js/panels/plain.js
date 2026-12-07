// Default main panel: the editor for the active item above the try-it area.
export function mount(el, ctx) {
  const { h } = ctx.ui;
  const host = h('div.plain-editor');
  const tryHost = h('section.plain-try', { 'aria-label': 'Try it' }, ctx.controls.tryIt(ctx));
  el.append(h('div.plain', host, tryHost));
  const editor = ctx.controls.mountEditor(host, ctx);
  return {
    update(state) {
      editor.update(state);
      host.hidden = !state.active || state.active === 'toml';
    },
    destroy() {
      editor.destroy();
      el.replaceChildren();
    },
  };
}
