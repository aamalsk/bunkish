// Replaced DOM cannot retain CSS transitions. Use short, cancellable effects
// only for explicit changes; never wait for them or use them to drive app state.
const effects = new WeakMap();
const timing = { duration: 180, easing: 'cubic-bezier(.2, .7, .3, 1)' };

export function animateChange(element, frames = [
  { opacity: .55, transform: 'translateY(4px)' },
  { opacity: 1, transform: 'translateY(0)' },
]) {
  if (!element) return;
  effects.get(element)?.cancel();
  const host = element.ownerDocument?.defaultView;
  const preference = host?.matchMedia?.('(prefers-reduced-motion: reduce)');
  if (preference?.matches) return;
  if (typeof element.animate !== 'function') return;
  const effect = element.animate(frames, timing);
  effects.set(element, effect);
  const reduce = event => { if (event.matches) effect.cancel(); };
  preference?.addEventListener?.('change', reduce);
  const cleanup = () => preference?.removeEventListener?.('change', reduce);
  effect.finished?.then(cleanup, cleanup);
}

export function readSwitchMotion(content) {
  const host = content.ownerDocument?.defaultView;
  if (!host?.getComputedStyle) return [];
  return [...content.querySelectorAll('button[role="switch"]')].map(button => ({
    action: button.dataset.settingsAction,
    checked: button.getAttribute('aria-checked'),
    transform: host.getComputedStyle(button.querySelector('.settings-toggle-thumb')).transform,
  }));
}

export function restoreSwitchMotion(content, previous) {
  if (!previous.length) return;
  for (const button of content.querySelectorAll('button[role="switch"]')) {
    const old = previous.find(item => item.action === button.dataset.settingsAction);
    const checked = button.getAttribute('aria-checked');
    if (!old) continue;
    const target = checked === 'true' ? 'matrix(1, 0, 0, 1, 18, 0)' : 'none';
    if (old.checked === checked && old.transform === target) continue;
    // Leave the row's press feedback free while the replaced thumb moves.
    animateChange(button.querySelector('.settings-toggle-thumb'), [
      { transform: old.transform }, { transform: target },
    ]);
  }
}
