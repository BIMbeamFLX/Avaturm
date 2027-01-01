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

export function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not create a 2D canvas.');
  return context;
}

/** An empty canvas as sharp as the screen. Draw on it in CSS pixels. */
export function clearCanvas(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
): CanvasRenderingContext2D {
  const ratio = window.devicePixelRatio || 1;
  const [w, h] = [Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio))];
  // A new size costs memory, also when it is the old one.
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const c = context2d(canvas);
  c.setTransform(ratio, 0, 0, ratio, 0, 0);
  c.clearRect(0, 0, width, height);
  return c;
}

/**
 * One entry of a list per speaker. Whoever stays keeps theirs, and with it the keyboard focus.
 * `build` puts a new one on the page.
 */
export function entriesFor<S, E extends { speaker: S; root: Element }>(
  speakers: readonly S[],
  entries: readonly E[],
  build: (speaker: S) => E,
): E[] {
  for (const { speaker, root } of entries) if (!speakers.includes(speaker)) root.remove();
  return speakers.map((speaker) => entries.find((e) => e.speaker === speaker) ?? build(speaker));
}
