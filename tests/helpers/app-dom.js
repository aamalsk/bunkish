import { readFile } from 'node:fs/promises';

const decode = value => value.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const dataName = name => name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());

// Only the DOM boundary is doubled. App startup, fragments, navigation, dialog
// handlers, controllers and both JS storage layers all execute production code.
class Element {
  constructor(tag = 'fragment') {
    this.tagName = tag;
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.events = {};
    this.hidden = false;
    this.open = false;
    this.classList = { toggle() {} };
    if (tag === 'template') this.content = new Element();
  }
  setAttribute(name, value = '') {
    this.attributes[name] = String(value);
    if (name.startsWith('data-')) this.dataset[dataName(name)] = String(value);
    if (name === 'hidden') this.hidden = true;
    if (name === 'value') this.value = decode(String(value));
  }
  removeAttribute(name) { delete this.attributes[name]; }
  get className() { return this.attributes.class || ''; }
  set className(value) { this.setAttribute('class', value); }
  get innerHTML() { return this.html || ''; }
  set innerHTML(html) {
    this.html = html;
    const root = this.content || this;
    root.children = [];
    const stack = [root];
    for (const match of html.matchAll(/<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>|[^<]+/g)) {
      const token = match[0];
      if (token.startsWith('<!--')) continue;
      if (token.startsWith('</')) { if (stack.length > 1) stack.pop(); continue; }
      if (!token.startsWith('<')) { stack.at(-1).text = (stack.at(-1).text || '') + decode(token); continue; }
      const tag = token.match(/^<([\w-]+)/)[1].toLowerCase();
      const child = new Element(tag);
      const attributes = token.slice(tag.length + 1).replace(/\/?\s*>$/, '');
      for (const attr of attributes.matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+)))?/g)) child.setAttribute(attr[1], decode(attr[2] ?? attr[3] ?? attr[4] ?? ''));
      stack.at(-1).append(child);
      if (!token.endsWith('/>') && !['input', 'meta', 'link', 'br', 'hr', 'img'].includes(tag)) stack.push(child);
    }
  }
  get textContent() { return (this.text || '') + this.children.map(child => child.textContent).join(''); }
  set textContent(value) { this.text = String(value); this.children = []; }
  get firstElementChild() { return this.children[0]; }
  append(...nodes) { for (const node of nodes) { node.remove(); node.parent = this; this.children.push(node); } }
  prepend(node) { node.remove(); node.parent = this; this.children.unshift(node); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); this.parent = null; }
  replaceWith(node) {
    const parent = this.parent;
    const index = parent.children.indexOf(this);
    const nodes = node.tagName === 'fragment' ? [...node.children] : [node];
    parent.children.splice(index, 1, ...nodes);
    nodes.forEach(child => { child.parent = parent; });
    this.parent = null;
  }
  matches(selector) {
    if (selector.includes(',')) return selector.split(',').some(part => this.matches(part.trim()));
    const tag = selector.match(/^[a-zA-Z][\w-]*/)?.[0];
    if (tag && tag !== this.tagName) return false;
    const id = selector.match(/#([\w-]+)/)?.[1];
    if (id && this.attributes.id !== id) return false;
    const cls = selector.match(/\.([\w-]+)/)?.[1];
    if (cls && !(this.attributes.class || '').split(/\s+/).includes(cls)) return false;
    for (const [, name, value] of selector.matchAll(/\[([^=\]]+)(?:="?([^"\]]+)"?)?\]/g)) {
      if (!(name in this.attributes) || (value !== undefined && this.attributes[name] !== value)) return false;
    }
    return true;
  }
  querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  closest(selector) { return this.matches(selector) ? this : this.parent?.closest(selector) || null; }
  addEventListener(name, handler) { (this.events[name] ||= []).push(handler); }
  removeEventListener(name, handler) { this.events[name] = (this.events[name] || []).filter(item => item !== handler); }
  async emit(name, event = {}) {
    event.target ||= this;
    event.preventDefault ||= () => {};
    for (const handler of this.events[name] || []) await handler(event);
    if (this.parent && ['click', 'submit', 'change'].includes(name)) await this.parent.emit(name, event);
  }
  showModal() { this.open = true; }
  close() { this.open = false; void this.emit('close'); }
  focus() {}
  scrollTo() {}
}

export async function appDom() {
  const root = new Element('document');
  root.createElement = tag => new Element(tag);
  root.innerHTML = await readFile(new URL('../../index.html', import.meta.url), 'utf8');
  const host = new Element('window');
  host.location = { hash: '', pathname: '/', search: '' };
  host.history = { replaceState() {} };
  host.confirm = () => true;
  host.FormData = class {
    constructor(form) { this.form = form; }
    get(name) { return this.form.querySelector(`[name="${name}"]`)?.value ?? ''; }
    getAll(name) { return this.form.querySelectorAll(`[name="${name}"]`).filter(item => item.checked).map(item => item.value); }
  };
  root.defaultView = host;
  return { root, host,
    async click(selector) {
      const element = root.querySelector(selector);
      if (!element) throw new Error(`Missing element: ${selector}`);
      if (element.disabled || element.hidden) throw new Error(`Inactive element: ${selector}`);
      await element.emit('click');
    },
  };
}
