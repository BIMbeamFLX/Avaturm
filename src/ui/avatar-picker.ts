import { type Look, lookName, looks } from '../avatar/looks';
import { find } from './dom';

/** A list of avatars, and a button that opens the file of another one. */
export class AvatarPicker {
  onpick: (look: Look) => void = () => {};

  private readonly list: HTMLSelectElement;

  constructor(private readonly root: HTMLElement) {
    const list = find<HTMLSelectElement>(root, 'select');
    const file = find<HTMLInputElement>(root, '[type="file"]');
    this.list = list;
    let withMouse = false;
    list.addEventListener('pointerdown', () => {
      withMouse = true;
    });
    list.addEventListener('keydown', () => {
      withMouse = false;
    });
    list.addEventListener('change', () => {
      this.onpick(looks[list.selectedIndex]!);
      // As behind a click on a button, the keys go on to work the desk.
      if (withMouse) list.blur();
    });
    find(root, 'button').addEventListener('click', () => file.click());
    file.addEventListener('change', () => {
      const [glb] = file.files ?? [];
      if (glb) this.onpick({ name: lookName(glb.name), source: glb });
      // The same file can be chosen again when it has been exported anew.
      file.value = '';
    });
  }

  set disabled(is: boolean) {
    for (const element of this.root.querySelectorAll<HTMLButtonElement | HTMLSelectElement>(
      'button, select',
    )) {
      element.disabled = is;
    }
  }

  /** Call when there may be other avatars to choose from, or another one is worn. */
  show({ name }: Look): void {
    const { list } = this;
    // A new list would close the one that is open.
    if (looks.some((look, i) => look.name !== list.options[i]?.value)) {
      list.replaceChildren(...looks.map((look) => new Option(look.name, look.name)));
    }
    if (list.value !== name) list.value = name;
  }
}
