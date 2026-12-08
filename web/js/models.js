const INKLING = {
  layers: 24,
  hidden: 2304,
  experts: 128,
  expertsPerToken: 8,
  loop: { start: 6, end: 18, passes: 3 },
  block: 6,
};

export const MODELS = {
  'inkling-2-mini': { id: 'inkling-2-mini', name: 'Inkling 2 Mini', ...INKLING },
  'caveling-2-mini': { id: 'caveling-2-mini', name: 'Caveling 2 Mini', ...INKLING },
};

export function modelFacts(id) {
  return MODELS[id] || MODELS['inkling-2-mini'];
}

// Valid loop boundaries: multiples of the block size from 0 to the layer count.
export function loopBounds(m) {
  const out = [];
  for (let x = 0; x <= m.layers; x += m.block) out.push(x);
  return out;
}
