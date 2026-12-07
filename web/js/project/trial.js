import * as api from '../api.js';
import { h, icon, iconKey, seg, clear, listOf } from '../ui.js';

const show = (x) => (typeof x === 'string' ? x
  : x && typeof x === 'object' && !Array.isArray(x)
    ? Object.entries(x).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n')
    : JSON.stringify(x));

export function mountTrial(el, ctx) {
  const { store, pid } = ctx;
  let mode = 'chat';
  let messages = [];
  let job = null;
  let exports = [];

  const model = h('select', { id: 'trial-model', 'aria-label': 'Model' });
  const modeSeg = seg([['chat', 'Chat'], ['agent', 'Agent']], mode, (v) => { mode = v; }, 'Mode');
  const log = h('div.log', { role: 'log', 'aria-live': 'polite', 'aria-label': 'Conversation' });
  const input = h('textarea', { id: 'trial-input', rows: 3, 'aria-label': 'Message' });
  const send = h('button.key.primary', { type: 'submit', title: 'Send', 'aria-label': 'Send' }, icon('send'), 'Send');
  const err = h('span.err', { role: 'alert' });
  const form = h('form.composer', { onsubmit: onSend }, input, h('div.keys', send, err));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
  });

  el.append(h('div.trial',
    h('div.trial-bar.keys',
      h('label', { for: 'trial-model' }, 'Model'), model, modeSeg, h('span.grow'),
      iconKey('plus', 'New chat', () => { if (job) job.cancel(); messages = []; clear(log); input.focus(); })),
    log,
    form));

  async function loadModels() {
    try { exports = listOf(await api.listExports(pid), 'exports'); } catch { exports = []; }
    const keep = model.value;
    clear(model);
    model.append(h('option', { value: 'stack' }, 'Current stack'), h('option', { value: 'original' }, 'Original'));
    const ready = exports.filter((x) => !x.status || x.status === 'ready' || x.status === 'done');
    if (ready.length) {
      const g = h('optgroup', { label: 'Exports' });
      for (const x of ready) g.append(h('option', { value: 'x:' + x.id }, x.name || x.id));
      model.append(g);
    }
    model.value = keep && [...model.options].some((o) => o.value === keep) ? keep : 'stack';
  }

  async function stackFor(v) {
    if (v === 'original') return '';
    if (v === 'stack') return store.flush();
    const x = exports.find((e) => 'x:' + e.id === v);
    return x?.stack ?? '';
  }

  function bubble(role, text) {
    const body = h('div.msg-text', text || '');
    const m = h('div.msg', { class: role }, h('span.who', role === 'user' ? 'You' : model.selectedOptions[0]?.textContent || 'Model'), body);
    log.append(m);
    log.scrollTop = log.scrollHeight;
    return { el: m, body };
  }

  function renderSteps(target, steps) {
    let ol = target.el.querySelector('ol.steps');
    if (!ol) { ol = h('ol.steps'); target.el.insertBefore(ol, target.body); }
    clear(ol);
    for (const s of steps || []) {
      if (!(s.tool || s.name)) continue;
      const name = s.tool || s.name;
      const io = [s.input ?? s.args ?? s.arguments, s.output ?? s.result ?? s.observation].filter((x) => x != null);
      ol.append(h('li.step',
        h('span.step-name', name),
        s.thought || s.text ? h('div.step-text', s.thought || s.text) : null,
        ...io.map((x) => h('pre.mono', show(x)))));
    }
    log.scrollTop = log.scrollHeight;
  }

  async function onSend(ev) {
    ev.preventDefault();
    if (job) { job.cancel(); return; }
    const text = input.value.trim();
    if (!text) return;
    err.textContent = '';
    input.value = '';
    messages.push({ role: 'user', content: text });
    const mine = bubble('user', text);
    const out = bubble('assistant', '');
    out.el.setAttribute('aria-busy', 'true');
    send.replaceChildren(icon('stop'), 'Stop');
    try {
      const stack = await stackFor(model.value);
      const kind = mode === 'agent' ? 'agent' : 'chat';
      job = await ctx.jobs.start(kind, kind === 'chat' ? { messages, stack, max_tokens: 512 } : { messages, stack }, {
        onProgress: (s) => {
          const p = s.progress || {};
          if (kind === 'chat' && p.text != null) out.body.textContent = p.text;
          if (kind === 'agent' && p.steps) renderSteps(out, p.steps);
          log.scrollTop = log.scrollHeight;
        },
      });
      const r = await job.promise;
      let reply = r?.text ?? '';
      if (kind === 'agent') {
        renderSteps(out, r?.steps);
        const lastStep = (r?.steps || []).at(-1);
        reply = r?.text ?? lastStep?.answer ?? lastStep?.final ?? (lastStep && !lastStep.tool ? lastStep.text : '') ?? '';
      }
      out.body.textContent = reply;
      messages.push({ role: 'assistant', content: reply });
    } catch (e) {
      out.el.remove();
      mine.el.remove();
      messages.pop();
      if (!e.cancelled) err.textContent = e.message;
      input.value = input.value || text;
    } finally {
      job = null;
      out.el.removeAttribute('aria-busy');
      send.replaceChildren(icon('send'), 'Send');
    }
  }

  loadModels();
  return {
    show() { loadModels(); input.focus(); },
  };
}
