import * as api from '../api.js';
import { h, icon, iconKey, seg, clear, listOf, menu } from '../ui.js';

const show = (x) => (typeof x === 'string' ? x
  : x && typeof x === 'object' && !Array.isArray(x)
    ? Object.entries(x).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n')
    : JSON.stringify(x));

// Trial mode: one reading column. Before the first message the composer sits in the
// middle; after it the conversation scrolls above and the composer stays at the bottom.
// The model picker and the chat/agent switch live inside the composer.
export function mountTrial(el, ctx) {
  const { store, pid } = ctx;
  let mode = 'chat';
  let messages = [];
  let job = null;
  let exports = [];
  let target = 'edited';

  const log = h('div.tr-log', { role: 'log', 'aria-live': 'polite', 'aria-label': 'Conversation' });
  const scroller = h('div.tr-scroll', h('div.tr-col', log));
  const input = h('textarea', { id: 'trial-input', rows: 1, 'aria-label': 'Message', placeholder: 'Message', spellcheck: true });
  const pickLabel = h('span', 'Edited');
  const pick = h('button.cmp-pick', { type: 'button', id: 'trial-pick', 'aria-haspopup': 'menu', 'aria-expanded': 'false', title: 'Model', onclick: openPicker }, pickLabel, icon('chevron'));
  const modeSeg = seg([['chat', 'Chat'], ['agent', 'Agent']], mode, (v) => { mode = v; }, 'Mode');
  modeSeg.classList.add('cmp-mode');
  const send = h('button.cmp-send', { type: 'submit', title: 'Send', 'aria-label': 'Send', disabled: true }, icon('send'));
  const err = h('p.err.tr-err', { role: 'alert' });
  const form = h('form.cmp', { onsubmit: onSend },
    input,
    h('div.cmp-row', pick, modeSeg, h('span.grow'), send));
  form.addEventListener('click', (e) => { if (e.target === form || e.target.classList.contains('cmp-row')) input.focus(); });
  const dock = h('div.tr-dock', h('div.tr-col', err, form));
  const newChat = iconKey('plus', 'New chat', () => reset());
  newChat.classList.add('tr-new');
  const root = h('div.trial.empty', scroller, dock, newChat);
  el.append(root);

  const grow = () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, Math.round(innerHeight * 0.4))}px`;
  };
  const sync = () => { send.disabled = !job && !input.value.trim(); };
  input.addEventListener('input', () => { grow(); sync(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!job) form.requestSubmit(); }
  });

  function reset() {
    if (job) job.cancel();
    messages = [];
    clear(log);
    err.textContent = '';
    root.classList.add('empty');
    input.focus();
  }

  async function loadModels() {
    try { exports = listOf(await api.listExports(pid), 'exports'); } catch { exports = []; }
    if (!options().some((o) => o.v === target)) target = 'edited';
    pickLabel.textContent = options().find((o) => o.v === target)?.l || 'Edited';
  }

  function options() {
    const ready = exports.filter((x) => !x.status || x.status === 'ready' || x.status === 'done');
    return [{ v: 'edited', l: 'Edited' }, { v: 'original', l: 'Original' }, ...ready.map((x) => ({ v: 'x:' + x.id, l: x.name || x.id }))];
  }

  function openPicker() {
    menu(pick, options().map((o) => ({
      label: o.l,
      icon: o.v === target ? 'check' : 'blank',
      onclick: () => { target = o.v; pickLabel.textContent = o.l; input.focus(); },
    })));
  }

  async function editsFor(v) {
    if (v === 'original') return '';
    if (v === 'edited') return store.flush();
    const x = exports.find((e) => 'x:' + e.id === v);
    return x?.toml ?? '';
  }

  const nearBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
  const toBottom = () => { scroller.scrollTop = scroller.scrollHeight; };

  function userMsg(text) {
    const m = h('div.m-user', h('div.bubble', text));
    log.append(m);
    return m;
  }

  function botMsg() {
    const text = h('div.m-text');
    const wait = h('span.m-wait', { 'aria-label': 'Working' });
    const m = h('div.m-bot', { 'aria-busy': 'true' }, wait, text);
    log.append(m);
    return { el: m, text, wait };
  }

  // Worker steps: {type: 'text', text}, {type: 'call', name, args}, {type: 'result', name, content}.
  // Each call is shown with its result; text before a call is its thought.
  function toolSteps(steps) {
    const out = [];
    let thought = null;
    for (const s of steps || []) {
      if (s.type === 'text') thought = s.text;
      else if (s.type === 'call') { out.push({ tool: s.name, input: s.args, thought }); thought = null; }
      else if (s.type === 'result') {
        const call = out.findLast((x) => x.tool === s.name && x.output === undefined);
        if (call) call.output = s.content;
        else out.push({ tool: s.name, output: s.content });
      }
    }
    return out;
  }

  function renderSteps(target_, steps) {
    steps = toolSteps(steps);
    let box = target_.el.querySelector('.m-steps');
    if (!box) { box = h('div.m-steps'); target_.el.insertBefore(box, target_.text); }
    const open = new Set([...box.querySelectorAll('details[open]')].map((d) => d.dataset.i));
    clear(box);
    (steps || []).forEach((s, i) => {
      if (!(s.tool || s.name)) return;
      const name = s.tool || s.name;
      const inp = s.input ?? s.args ?? s.arguments;
      const out = s.output ?? s.result ?? s.observation;
      const brief = inp == null ? '' : typeof inp === 'string' ? inp : Object.values(inp).map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join(' ');
      box.append(h('details.step', { 'data-i': String(i), open: open.has(String(i)) },
        h('summary', icon('chevron'), h('span.step-name', name), h('span.step-brief', brief)),
        h('div.step-body',
          s.thought || s.text ? h('p.step-text', s.thought || s.text) : null,
          inp != null ? h('div.step-io', h('span.step-k', 'Input'), h('pre', show(inp))) : null,
          out != null ? h('div.step-io', h('span.step-k', 'Output'), h('pre', show(out))) : null)));
    });
  }

  function running(on) {
    send.type = on ? 'button' : 'submit';
    send.replaceChildren(icon(on ? 'stop' : 'send'));
    send.title = on ? 'Stop' : 'Send';
    send.setAttribute('aria-label', on ? 'Stop' : 'Send');
    send.classList.toggle('stop', on);
    // the cancel turns the key back into a submit key before the click's default action runs
    send.onclick = on ? (e) => { e.preventDefault(); job?.cancel(); } : null;
    sync();
  }

  async function onSend(ev) {
    ev.preventDefault();
    if (job) return;
    const text = input.value.trim();
    if (!text) return;
    err.textContent = '';
    input.value = '';
    root.classList.remove('empty');
    grow();
    messages.push({ role: 'user', content: text });
    const mine = userMsg(text);
    const out = botMsg();
    toBottom();
    // Stop pressed before the job exists cancels it as soon as it does.
    const asked = job = { cancel() { this.cancelled = true; } };
    const stopped = () => Object.assign(new Error('Cancelled'), { cancelled: true });
    running(true);
    try {
      const toml = await editsFor(target);
      const kind = mode === 'agent' ? 'agent' : 'chat';
      if (asked.cancelled) throw stopped();
      job = await ctx.jobs.start(kind, kind === 'chat' ? { messages, toml, max_tokens: 512 } : { messages, toml }, {
        onProgress: (s) => {
          const p = s.progress || {};
          const stick = nearBottom();
          if (kind === 'chat' && p.text != null) { out.text.textContent = p.text; out.wait.hidden = !!p.text; }
          if (kind === 'agent' && p.steps) renderSteps(out, p.steps);
          if (stick) toBottom();
        },
      });
      if (asked.cancelled) { job.cancel(); throw stopped(); }
      const r = await job.promise;
      let reply = r?.text ?? '';
      if (kind === 'agent') {
        renderSteps(out, r?.steps);
        reply = (r?.steps || []).findLast((x) => x.type === 'text')?.text ?? '';
      }
      out.text.textContent = reply;
      messages.push({ role: 'assistant', content: reply });
      if (nearBottom()) toBottom();
    } catch (e) {
      out.el.remove();
      mine.remove();
      messages.pop();
      if (!e.cancelled) err.textContent = e.message;
      input.value = input.value || text;
      grow();
      if (!messages.length) root.classList.add('empty');
    } finally {
      job = null;
      out.el.removeAttribute('aria-busy');
      out.wait.remove();
      running(false);
    }
  }

  loadModels();
  return {
    show() { loadModels(); input.focus(); },
  };
}
