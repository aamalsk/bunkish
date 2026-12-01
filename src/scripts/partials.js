/** Prepare every HTML fragment before replacing any placeholders. */
export function loadPartials(templates, root = document) {
  const placeholders = [...root.querySelectorAll('template[data-partial]')];
  const fragments = placeholders.map(placeholder => {
    const path = placeholder.dataset.partial;

    if (!Object.hasOwn(templates, path)) {
      throw new Error(`Missing HTML fragment: ${path}`);
    }

    const template = root.createElement('template');
    template.innerHTML = templates[path];
    return template.content;
  });

  placeholders.forEach((placeholder, index) => {
    placeholder.replaceWith(fragments[index]);
  });
}
