// 20px grid, 16px live area, 1.5px stroke, square caps, miter joins. Drawn for this project.
const P = {
  mark: '<path d="M3 4.75h14M3 10h10M3 15.25h6"/><path d="M15 12.5v5.5M12.25 15.25h5.5"/>',
  settings: '<path d="M3 5.5h14M3 10h14M3 14.5h14"/><path d="M7 3.5v4M13 8v4M9 12.5v4"/>',
  profile: '<path d="M10 3.5a3 3 0 1 1 0 6a3 3 0 1 1 0-6z"/><path d="M4 17c0-3 2.5-5 6-5s6 2 6 5"/>',
  stop: '<path d="M5.5 5.5h9v9h-9z"/>',
  plus: '<path d="M10 4v12M4 10h12"/>',
  trash: '<path d="M4 5.5h12M8 5.5V3.75h4V5.5M5.5 5.5l.75 11h7.5l.75-11"/><path d="M8.5 8.5v5M11.5 8.5v5"/>',
  undo: '<path d="M4 8h8.5a3.75 3.75 0 0 1 0 7.5H8"/><path d="M7 5L4 8l3 3"/>',
  redo: '<path d="M16 8H7.5a3.75 3.75 0 0 0 0 7.5H12"/><path d="M13 5l3 3-3 3"/>',
  up: '<path d="M10 16V4.5M5.5 9L10 4.5 14.5 9"/>',
  down: '<path d="M10 4v11.5M5.5 11l4.5 4.5 4.5-4.5"/>',
  grip: '<path d="M5 7.5h10M5 12.5h10"/>',
  close: '<path d="M5 5l10 10M15 5L5 15"/>',
  run: '<path d="M6 4.25v11.5L15.5 10z"/>',
  direction: '<path d="M4 16L15.5 4.5"/><path d="M9 4.5h6.5V11"/>',
  expert: '<path d="M3.75 3.75h5v5h-5zM11.25 3.75h5v5h-5zM3.75 11.25h5v5h-5zM11.25 11.25h5v5h-5z"/><path d="M12.75 12.75h2v2h-2z"/>',
  structure: '<path d="M4 6.5h9.5v7H4"/><path d="M6.5 4L4 6.5 6.5 9"/><path d="M13.5 10h3"/>',
  merge: '<path d="M4 3.5v3.5l6 5v4.5M16 3.5v3.5l-6 5"/>',
  probe: '<path d="M10 3a7 7 0 1 1 0 14a7 7 0 1 1 0-14z"/><path d="M10 1.5v5M10 13.5v5M1.5 10h5M13.5 10h5"/>',
  text: '<path d="M7 3.5H5.5v5L4 10l1.5 1.5v5H7M13 3.5h1.5v5L16 10l-1.5 1.5v5H13"/>',
  export: '<path d="M10 12.5V3.5M6.5 7L10 3.5 13.5 7"/><path d="M4 11v5.5h12V11"/>',
  download: '<path d="M10 3.5v9M6.5 9L10 12.5 13.5 9"/><path d="M4 11v5.5h12V11"/>',
  chat: '<path d="M3.5 4h13v9H9l-4 3.5V13H3.5z"/>',
  tune: '<path d="M3.5 3v13.5H17"/><path d="M6 5.5c1 5 4 8 10 8.5"/>',
  gallery: '<path d="M4 3.5h3v13H4zM8.5 3.5h3v13h-3z"/><path d="M13 4.5l2.75-.75 3 12.25-2.75.75z"/>',
  copy: '<path d="M7 7h9.5v9.5H7z"/><path d="M4 13V3.5h9.5"/>',
  chevron: '<path d="M5.5 8l4.5 4.5L14.5 8"/>',
  signout: '<path d="M11 3.5H4v13h7"/><path d="M8.5 10H17M14 7l3 3-3 3"/>',
  bench: '<path d="M3.5 16.5h13"/><path d="M5 16.5V10h2.5v6.5M8.75 16.5V5h2.5v11.5M12.5 16.5v-4H15v4"/>',
  served: '<path d="M3.5 4h13v5h-13zM3.5 11h13v5h-13z"/><path d="M6 6.5h2M6 13.5h2"/>',
  agent: '<path d="M4 5h12v9H4z"/><path d="M7 8.5l2 1.5-2 1.5M10.5 11.5h2.5"/><path d="M10 2.5V5M7 14l-1 3.5M13 14l1 3.5"/>',
  send: '<path d="M3.5 10h11M10 5l5 5-5 5"/>',
};

const NS = 'http://www.w3.org/2000/svg';

export function icon(name) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('class', 'i');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'square');
  svg.setAttribute('stroke-linejoin', 'miter');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.innerHTML = P[name] || '';
  return svg;
}

export const iconNames = Object.keys(P);
