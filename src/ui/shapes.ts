import { BLENDSHAPE_NAMES } from '../track/blendshapes';

interface Row {
  label: string;
  /** Weight index, or -1 when this side does not exist. */
  right: number;
  left: number;
  single: number;
}

/** Left and right variants share a row, so asymmetry is visible at a glance. */
export function pairRows(names: readonly string[]): Row[] {
  const rows = new Map<string, Row>();
  names.forEach((name, i) => {
    const side = /^(.+)(Left|Right)$/.exec(name);
    const base = side?.[1];
    const twin = side?.[2] === 'Left' ? `${base}Right` : `${base}Left`;
    if (!base || !names.includes(twin)) {
      rows.set(name, { label: name, left: -1, right: -1, single: i });
      return;
    }
    const row = rows.get(base) ?? { label: base, left: -1, right: -1, single: -1 };
    if (side[2] === 'Left') row.left = i;
    else row.right = i;
    rows.set(base, row);
  });
  return [...rows.values()];
}

/** Build the meters once and return a function that shows a new set of weights. */
export function createShapeMeters(root: HTMLElement): (weights: number[] | null) => void {
  const cells: { value: HTMLElement; fill: HTMLElement; index: number }[] = [];
  const meter = (index: number, side: string) => {
    const el = document.createElement('div');
    el.className = `meter ${side}`;
    el.dataset.shape = BLENDSHAPE_NAMES[index];
    const fill = document.createElement('i');
    const value = document.createElement('output');
    value.textContent = '–';
    el.append(fill, value);
    cells.push({ value, fill, index });
    return el;
  };

  const head = document.createElement('div');
  head.className = 'row head';
  head.innerHTML = '<span>Right</span><span></span><span>Left</span>';
  root.append(head);
  for (const { label, left, right, single } of pairRows(BLENDSHAPE_NAMES)) {
    const row = document.createElement('div');
    const name = document.createElement('span');
    name.textContent = label;
    row.className = single >= 0 ? 'row single' : 'row';
    if (single >= 0) row.append(name, meter(single, 'left'));
    else row.append(meter(right, 'right'), name, meter(left, 'left'));
    root.append(row);
  }

  return (weights) => {
    for (const { value, fill, index } of cells) {
      const w = weights?.[index];
      value.textContent = w === undefined ? '–' : w.toFixed(2);
      fill.style.transform = `scaleX(${w ?? 0})`;
    }
  };
}
