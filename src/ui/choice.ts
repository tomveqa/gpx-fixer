import { $, h } from './dom';

export interface Choice {
  value: string;
  label: string;
  kind?: 'primary' | 'danger' | 'quiet';
}

/** Asks the user to pick one of a few actions. Resolves to the chosen value, or null if dismissed. */
export function choose(title: string, text: string[], choices: Choice[]): Promise<string | null> {
  const dlg = $<HTMLDialogElement>('choice');
  $('choice-title').textContent = title;
  $('choice-text').replaceChildren(...text.map((t) => h('p', { textContent: t })));
  $('choice-actions').replaceChildren(
    ...choices.map((c) => h('button', { type: 'submit', value: c.value, textContent: c.label, class: c.kind ?? '' })),
  );
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((resolve) => dlg.addEventListener('close', () => resolve(dlg.returnValue || null), { once: true }));
}
