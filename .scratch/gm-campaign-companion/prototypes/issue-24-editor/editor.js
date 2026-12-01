const $ = (id) => document.getElementById(id);
const paper = $('paper');
const preview = $('preview');
const picker = $('picker');
const query = $('query');
const variants = ['A', 'B', 'C'];
const historyStack = [];

let notes, path, source, cursor;
let variant = new URLSearchParams(location.search).get('variant')?.toUpperCase();
if (!variants.includes(variant)) variant = 'A';

let command;
let choices = [];
let choiceIndex = 0;

const note = () => notes.get(path);
const slug = (value) => value.toLocaleLowerCase().trim();
const titleOf = (file) => file.split('/').at(-1).replace(/\.md$/i, '');
const syntax = /\[\[([^\]\n]+)\]\]|\[([^\]\n]+)\]\(([^)\n]+)\)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|`([^`\n]+)`/g;
const linkSyntax = /\[\[([^\]\n]+)\]\]|\[([^\]\n]+)\]\(([^)\n]+)\)/g;
const offset = (index, start = 0, end = start) => ({ index, start, end });

function resolveWiki(target) {
  const clean = slug(target.replace(/\.md$/i, ''));
  const exact = [...notes.keys()].find((file) => slug(file.slice(0, -3)) === clean);
  if (exact) return exact;
  const matches = [...notes.keys()].filter((file) => slug(titleOf(file)) === clean);
  if (matches.length === 1) return matches[0];
}

function resolveRelative(target) {
  const parts = path.split('/').slice(0, -1);
  try {
    for (const piece of decodeURIComponent(target).split('/')) {
      if (piece === '..') parts.pop();
      else if (piece !== '.') parts.push(piece);
    }
  } catch {
    return;
  }
  const file = parts.join('/');
  if (notes.has(file)) return file;
}

function relativeLink(target) {
  const from = path.split('/').slice(0, -1);
  const to = target.split('/');
  while (from.length && to.length && from[0] === to[0]) {
    from.shift();
    to.shift();
  }
  return '../'.repeat(from.length) + to.map(encodeURIComponent).join('/');
}

function token(match) {
  const [whole, wiki, label, href, bold, italic, code] = match;
  if (wiki) {
    const [target, alias] = wiki.split('|');
    const text = alias || target.split('/').at(-1);
    return { tag: 'a', text, open: whole.slice(0, -text.length - 2), close: ']]', target: resolveWiki(target) };
  }
  if (label) return { tag: 'a', text: label, open: '[', close: `](${href})`, target: resolveRelative(href) };
  if (bold) return { tag: 'strong', text: bold, open: '**', close: '**' };
  if (italic) return { tag: 'em', text: italic, open: '*', close: '*' };
  return { tag: 'code', text: code, open: '`', close: '`' };
}

function formatted(element, markdown) {
  const heading = markdown.startsWith('## ');
  element.dataset.prefix = heading ? '## ' : '';
  const content = markdown.slice(heading ? 3 : 0);
  formatContent(element, content, element.matches('[contenteditable]'));
}

function formatContent(element, content, editable) {
  let start = 0;
  for (const match of content.matchAll(syntax)) {
    element.append(content.slice(start, match.index));
    const { tag, text, open, close, target } = token(match);
    const child = document.createElement(tag);
    child.dataset.open = open;
    child.dataset.close = close;
    if (tag === 'strong' || tag === 'em') formatContent(child, text, editable);
    else child.textContent = text;
    if (tag === 'a') {
      child.href = '#';
      if (target) child.dataset.target = target;
      else child.dataset.missing = '';
      if (editable) child.contentEditable = 'false';
    }
    element.append(child);
    start = match.index + match[0].length;
  }
  element.append(content.slice(start));
}

function boundary(node) {
  const opening = node.dataset?.open ?? node.dataset?.prefix ?? '';
  const closing = node.dataset?.close ?? '';
  return [opening, closing];
}

function serialize(node) {
  if (node.nodeType === Node.TEXT_NODE) return node.data;
  if (node.nodeName === 'BR') return node.previousSibling || node.nextSibling ? '\n' : '';
  const [opening, closing] = boundary(node);
  return opening + Array.from(node.childNodes, serialize).join('') + closing;
}

function measure(root, target, at) {
  if (!root.contains(target)) return null;
  let length = 0;
  function walk(node) {
    const [opening, closing] = boundary(node);
    length += opening.length;
    if (node === target) {
      length += node.nodeType === Node.TEXT_NODE
        ? at
        : Array.from(node.childNodes).slice(0, at).map(serialize).join('').length;
      return true;
    }
    if (!node.contains(target)) {
      length += serialize(node).length - opening.length;
      return false;
    }
    for (const child of node.childNodes) {
      if (walk(child)) return true;
    }
    length += closing.length;
    return false;
  }
  walk(root);
  return length;
}

function locate(root, at) {
  function walk(node, index) {
    if (node.nodeType === Node.TEXT_NODE) return [node, Math.min(Math.max(0, index), node.length)];
    let position = Math.max(0, index - boundary(node)[0].length);
    for (const [i, child] of Array.from(node.childNodes).entries()) {
      const length = serialize(child).length;
      if (position <= length) {
        if (child.nodeName === 'A') return [node, position < length / 2 ? i : i + 1];
        return walk(child, position);
      }
      position -= length;
    }
    return [node, node.childNodes.length];
  }
  return walk(root, at);
}

function activeBlock() {
  return $('blocks').querySelector(`[data-block="${cursor.index}"]`);
}

function readCursor(element = document.activeElement) {
  if (!element.matches?.('.block.editable[data-block]') || !paper.contains(element)) return cursor;
  const index = Number(element.dataset.block);
  if (element instanceof HTMLTextAreaElement) {
    return offset(index, element.selectionStart, element.selectionEnd);
  }
  const selection = document.getSelection();
  if (!selection.rangeCount) return cursor;
  const range = selection.getRangeAt(0);
  const start = measure(element, range.startContainer, range.startOffset);
  const end = measure(element, range.endContainer, range.endOffset);
  return start === null || end === null ? cursor : offset(index, start, end);
}

function focusCursor({ scroll = true } = {}) {
  const element = activeBlock();
  if (!element?.matches('.editable')) return;
  element.focus({ preventScroll: true });
  const { start, end } = cursor;
  if (element instanceof HTMLTextAreaElement) {
    element.setSelectionRange(start, end);
  } else {
    const range = document.createRange();
    range.setStart(...locate(element, start));
    range.setEnd(...locate(element, end));
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }
  if (scroll) element.scrollIntoView({ block: 'nearest' });
  showState();
}

function modeLabel() {
  if (variant === 'B' && source) return 'Source + preview';
  if (source) return 'Markdown source';
  return variant === 'C' ? 'Focused paragraph' : 'Inline';
}

function showState() {
  $('state').textContent = `${note().title} · ${modeLabel()} · paragraph ${cursor.index + 1} of ${note().blocks.length} · ${cursor.start === cursor.end ? `caret ${cursor.start}` : `selection ${cursor.start}–${cursor.end}`} · ${historyStack.length} back`;
}

function editBlock(markdown, index, mode) {
  const heading = markdown.startsWith('## ');
  if (mode === 'source') {
    const field = document.createElement('textarea');
    field.className = `block editable${heading ? ' source-heading' : ''}`;
    field.dataset.block = index;
    field.setAttribute('aria-label', `${heading ? 'Heading' : 'Paragraph'} ${index + 1} Markdown`);
    field.rows = 1;
    field.spellcheck = false;
    field.placeholder = 'Write here…';
    field.value = markdown;
    if (variant === 'C' && !source) field.dataset.active = '';
    return field;
  }

  const field = document.createElement(heading ? 'h2' : 'p');
  field.className = `block rendered${heading ? ' heading' : ''}`;
  if (mode === 'inline') {
    field.classList.add('editable');
    field.contentEditable = 'true';
    field.role = 'textbox';
    field.setAttribute('aria-multiline', 'true');
    field.setAttribute('aria-label', `${heading ? 'Heading' : 'Paragraph'} ${index + 1}`);
  }
  if (mode === 'static') {
    field.classList.add('static');
    field.tabIndex = 0;
    field.title = 'Edit paragraph';
  }
  if (mode !== 'preview') field.dataset.block = index;
  formatted(field, markdown);
  return field;
}

function drawPreview() {
  preview.hidden = !(variant === 'B' && source);
  if (preview.hidden) return;
  const heading = document.createElement('h1');
  heading.textContent = note().title;
  $('preview-content').replaceChildren(
    heading,
    ...note().blocks.map((markdown, index) => editBlock(markdown, index, 'preview')),
  );
}

function draw() {
  document.body.dataset.variant = variant;
  $('variant').value = variant;
  $('note-title').textContent = note().title;
  $('note-path').textContent = path;
  $('back').disabled = historyStack.length === 0;
  $('source-toggle').setAttribute('aria-pressed', String(source));
  $('source-toggle').textContent = source ? 'Formatted view' : 'Markdown source';
  $('notes-list').replaceChildren(...Array.from(notes, ([file, item]) => {
    const button = document.createElement('button');
    button.className = 'note-item';
    button.dataset.note = file;
    if (file === path) button.setAttribute('aria-current', 'page');
    const folder = document.createElement('small');
    folder.textContent = file.includes('/') ? file.split('/').slice(0, -1).join('/') : 'Campaign';
    button.append(item.title, folder);
    return button;
  }));

  $('blocks').replaceChildren(...note().blocks.map((markdown, index) => {
    let mode = 'inline';
    if (source || (variant === 'C' && index === cursor.index)) mode = 'source';
    else if (variant === 'C') mode = 'static';
    return editBlock(markdown, index, mode);
  }));
  drawPreview();
  showState();
}

function snapshot() {
  cursor = readCursor();
  return { path, source, cursor: { ...cursor }, top: paper.scrollTop, previewTop: preview.scrollTop };
}

function restore(view) {
  ({ path, source, cursor } = view);
  draw();
  focusCursor({ scroll: false });
  paper.scrollTop = view.top;
  preview.scrollTop = view.previewTop;
}

function say(message) {
  $('feedback').textContent = message;
}

function openNote(target, from = snapshot()) {
  if (target === path) {
    focusCursor();
    return;
  }
  historyStack.push(from);
  path = target;
  source = variant === 'B';
  cursor = offset(note().blocks[0]?.startsWith('## ') ? 1 : 0, 0);
  draw();
  paper.scrollTop = 0;
  preview.scrollTop = 0;
  focusCursor({ scroll: false });
  say(`Opened ${note().title}`);
}

function back() {
  const origin = historyStack.pop();
  if (!origin) return;
  restore(origin);
  say('Writing position restored');
}

function toggleSource() {
  const view = snapshot();
  const element = activeBlock();
  const currentY = element?.getBoundingClientRect().top;
  source = !source;
  draw();
  const nextY = activeBlock()?.getBoundingClientRect().top;
  if (currentY !== undefined && nextY !== undefined) paper.scrollTop += nextY - currentY;
  focusCursor();
  say(modeLabel());
}

function changeVariant(value) {
  const selection = snapshot();
  variant = value;
  source = variant === 'B';
  historyStack.forEach((view) => { view.source = source; });
  const url = new URL(location.href);
  url.searchParams.set('variant', variant);
  history.replaceState(null, '', url.href);
  draw();
  focusCursor({ scroll: false });
  paper.scrollTop = selection.top;
  say(`Variant ${variant}`);
}

function cycle(step) {
  changeVariant(variants[(variants.indexOf(variant) + step + variants.length) % variants.length]);
}

function reset() {
  notes = new Map(structuredClone(sample).map((item) => [item.path, item]));
  path = sample[0].path;
  source = variant === 'B';
  cursor = offset(2, note().blocks[2].length);
  historyStack.length = 0;
  draw();
  paper.scrollTop = 0;
  preview.scrollTop = 0;
  say('Sample ready');
}

function replaceSelection(text, selection = readCursor(), keep = 0) {
  const { index, start, end } = selection;
  const markdown = note().blocks[index];
  note().blocks[index] = markdown.slice(0, start) + text + markdown.slice(end);
  cursor = keep ? offset(index, start + keep, start + text.length - keep) : offset(index, start + text.length);
  draw();
  focusCursor();
}

function format(marker) {
  const selection = readCursor();
  const { index, start, end } = selection;
  const markdown = note().blocks[index];
  const text = markdown.slice(start, end);
  const size = marker.length;
  if (text.startsWith(marker) && text.endsWith(marker) && text.length > size * 2) {
    replaceSelection(text.slice(size, -size), selection);
  } else if (markdown.slice(start - size, start) === marker && markdown.slice(end, end + size) === marker) {
    replaceSelection(text, offset(index, start - size, end + size));
  } else {
    replaceSelection(`${marker}${text || 'text'}${marker}`, selection, size);
  }
}

function addParagraph(split = false) {
  const { index, start, end } = readCursor();
  const markdown = note().blocks[index];
  if (split) note().blocks[index] = markdown.slice(0, start);
  note().blocks.splice(index + 1, 0, split ? markdown.slice(end) : '');
  cursor = offset(index + 1);
  draw();
  focusCursor();
}

function follow() {
  cursor = readCursor();
  const markdown = note().blocks[cursor.index];
  const links = Array.from(markdown.matchAll(linkSyntax));
  const match = links.find((link) => cursor.start >= link.index && cursor.start <= link.index + link[0].length)
    ?? (links.length === 1 ? links[0] : null);
  if (!match) {
    say('Place the caret by the link to follow');
    return;
  }
  const target = token(match).target;
  if (target) openNote(target);
  else say('Linked note could not be found');
}

function showPicker(kind) {
  command = { kind, from: snapshot() };
  $('picker-title').textContent = kind === 'link' ? 'Link a note' : 'Find a note';
  const { index, start, end } = command.from.cursor;
  const picked = note().blocks[index].slice(start, end).replace(/[*`]/g, '');
  query.value = kind === 'link' && picked ? picked : '';
  picker.showModal();
  drawChoices(true);
  query.focus();
  query.select();
}

function drawChoices(resetChoice = false) {
  if (!command) return;
  const term = slug(query.value);
  const matches = Array.from(notes.values()).filter((item) => slug(`${item.title} ${item.path}`).includes(term));
  const allowCreate = command.kind === 'link' && term && !notes.has(`Notes/${query.value.trim()}.md`)
    && !matches.some((item) => slug(item.title) === term) && !/[\\/:*?"<>|[\]()]/.test(query.value);
  choices = matches.map((item) => ({ name: item.title, path: item.path }));
  if (allowCreate) choices.push({ name: `Create “${query.value.trim()}”`, create: query.value.trim() });
  if (resetChoice) choiceIndex = 0;
  $('results').replaceChildren(...choices.map((item, index) => {
    const element = document.createElement('div');
    element.className = 'result';
    element.role = 'option';
    element.id = `choice-${index}`;
    element.dataset.choice = index;
    element.setAttribute('aria-selected', String(index === choiceIndex));
    const detail = document.createElement('small');
    detail.textContent = item.path ?? 'New note';
    element.append(item.name, detail);
    return element;
  }));
  if (choices.length) {
    const current = $(`choice-${choiceIndex}`);
    query.setAttribute('aria-activedescendant', current.id);
    current.scrollIntoView({ block: 'nearest' });
  } else {
    query.removeAttribute('aria-activedescendant');
    const empty = document.createElement('p');
    empty.className = 'empty-results';
    empty.textContent = 'No matching notes.';
    $('results').append(empty);
  }
}

function choose(item) {
  if (!item) return;
  const { kind, from } = command;
  command = null;
  picker.close();
  if (kind === 'find') {
    openNote(item.path, from);
    return;
  }
  const target = item.path ?? `Notes/${item.create}.md`;
  if (item.create) notes.set(target, { title: item.create, path: target, blocks: [''] });
  const { index, start, end } = from.cursor;
  const selection = note().blocks[index].slice(start, end).replace(/[*`]/g, '');
  const label = selection && !/[\]\n]/.test(selection) ? selection : notes.get(target).title;
  replaceSelection(`[${label}](${relativeLink(target)})`, from.cursor);
  say(item.create ? `Created and linked ${item.create}` : `Linked ${notes.get(target).title}`);
}

$('blocks').addEventListener('focusin', (event) => {
  const element = event.target;
  if (!element.matches('.editable')) return;
  const index = Number(element.dataset.block);
  if (index !== cursor.index) cursor = offset(index);
  showState();
});

$('blocks').addEventListener('input', (event) => {
  const field = event.target.closest('.editable');
  if (!field) return;
  const index = Number(field.dataset.block);
  note().blocks[index] = field instanceof HTMLTextAreaElement ? field.value : serialize(field);
  cursor = readCursor(field);
  drawPreview();
  showState();
});

$('blocks').addEventListener('focusout', (event) => {
  const field = event.target;
  if (!field.matches('.editable[contenteditable]') || !field.isConnected) return;
  const markdown = serialize(field);
  field.replaceChildren();
  formatted(field, markdown);
});

document.addEventListener('selectionchange', () => {
  if (!document.activeElement?.matches('.block.editable')) return;
  cursor = readCursor();
  showState();
});

$('panes').addEventListener('click', (event) => {
  const link = event.target.closest('a');
  if (link) {
    event.preventDefault();
    if (link.dataset.target) openNote(link.dataset.target);
    else say('Linked note could not be found');
    return;
  }
  const field = event.target.closest('.static');
  if (!field) return;
  const point = document.caretPositionFromPoint?.(event.clientX, event.clientY);
  const range = point ? null : document.caretRangeFromPoint?.(event.clientX, event.clientY);
  const inside = point?.offsetNode ?? range?.startContainer;
  const position = inside ? measure(field, inside, point?.offset ?? range.startOffset) : null;
  cursor = offset(Number(field.dataset.block), position ?? 0);
  draw();
  focusCursor();
});

$('notes-list').addEventListener('click', (event) => {
  const item = event.target.closest('[data-note]');
  if (item) openNote(item.dataset.note);
});

query.addEventListener('input', () => drawChoices(true));
query.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault();
    dismissPicker();
    return;
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    choose(choices[choiceIndex]);
  }
  if (choices.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    choiceIndex = (choiceIndex + step + choices.length) % choices.length;
    drawChoices();
  }
});

$('results').addEventListener('click', (event) => {
  const option = event.target.closest('[data-choice]');
  if (option) choose(choices[Number(option.dataset.choice)]);
});

function dismissPicker() {
  const { from } = command;
  command = null;
  picker.close();
  restore(from);
  say('Returned to writing');
}

picker.addEventListener('cancel', (event) => {
  event.preventDefault();
  dismissPicker();
});
$('cancel-picker').onclick = dismissPicker;

for (const id of ['bold', 'italic', 'source-toggle', 'link', 'add', 'find', 'back']) {
  $(id).addEventListener('mousedown', (event) => {
    if (event.button === 0) event.preventDefault();
  });
}

$('find').onclick = () => showPicker('find');
$('link').onclick = () => showPicker('link');
$('back').onclick = back;
$('bold').onclick = () => format('**');
$('italic').onclick = () => format('*');
$('source-toggle').onclick = toggleSource;
$('add').onclick = () => addParagraph();
$('prev').onclick = () => cycle(-1);
$('next').onclick = () => cycle(1);
$('variant').onchange = (event) => changeVariant(event.target.value);
$('reset').onclick = () => { reset(); focusCursor(); };
$('show-trial').onclick = () => {
  $('trial').hidden = !$('trial').hidden;
  $('show-trial').setAttribute('aria-expanded', String(!$('trial').hidden));
};
$('hide-trial').onclick = () => {
  $('trial').hidden = true;
  $('show-trial').setAttribute('aria-expanded', 'false');
  $('show-trial').focus();
};

document.addEventListener('keydown', (event) => {
  if (picker.open || event.isComposing || event.defaultPrevented) return;
  const key = event.key.toLowerCase();
  const edit = event.target.matches('.editable');
  const mod = event.metaKey || event.ctrlKey;

  if (mod && !event.altKey) {
    const shortcut = event.shiftKey ? `shift+${key}` : key;
    const actions = {
      b: () => format('**'),
      i: () => format('*'),
      k: () => showPicker('link'),
      'shift+k': () => showPicker('find'),
      'shift+m': toggleSource,
      enter: follow,
      'shift+enter': back,
    };
    const action = actions[shortcut];
    if (action) {
      event.preventDefault();
      action();
    }
    return;
  }
  if (key === 'enter' && edit && (!event.shiftKey || event.altKey)) {
    if (!event.target.matches('textarea') || event.altKey) {
      event.preventDefault();
      addParagraph(true);
    }
    return;
  }
  if (key === 'enter' && event.target.matches('.static')) {
    event.preventDefault();
    cursor = offset(Number(event.target.dataset.block));
    draw();
    focusCursor();
    return;
  }
  if (!event.target.matches('input, textarea, select, [contenteditable], [contenteditable] *')
      && !event.altKey && !event.shiftKey && !mod && ['arrowleft', 'arrowright'].includes(key)) {
    event.preventDefault();
    cycle(key === 'arrowleft' ? -1 : 1);
  }
});

reset();
focusCursor({ scroll: false });
