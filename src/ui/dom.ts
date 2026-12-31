/** An element of the page that must exist. */
export function byId<T extends Element = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`The page has no #${id}.`);
  return element as Element as T;
}

/** The first match inside an element that must exist. */
export function find<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`There is no ${selector}.`);
  return element;
}

/** A fresh copy of what is inside a <template>. */
export function fromTemplate(id: string): HTMLElement {
  const { firstElementChild: root } = byId<HTMLTemplateElement>(id).content;
  if (!root) throw new Error(`The template #${id} is empty.`);
  return root.cloneNode(true) as HTMLElement;
}

/** Write a text only when it is new, because every write costs a layout. */
export function setText(element: Element, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

/** Let the box around an input grow with its text. */
export function fitInput(input: HTMLInputElement): void {
  if (input.parentElement) input.parentElement.dataset.value = input.value || input.placeholder;
}

/** 2D canvas in device pixels. `width` and `height` are CSS pixels. */
export function sizeCanvas(canvas: HTMLCanvasElement, width: number, height: number): number {
  const ratio = window.devicePixelRatio || 1;
  // Setting a size empties the canvas, so only when it is new.
  const [w, h] = [Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio))];
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  return ratio;
}

export function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not create a 2D canvas.');
  return context;
}
