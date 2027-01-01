/** An avatar that can be chosen: what it is called, and its GLB file or the address of it. */
export interface Look {
  name: string;
  source: string | Blob;
}

/** Wears the colour of the speaker. */
export const TEST_LOOK: Look = { name: 'Test avatar', source: 'models/test-avatar.glb' };

/** A file, or an address that works from any folder the app is served from, also in a worker. */
export const sourceOf = (source: Look['source']): Look['source'] =>
  typeof source === 'string' ? new URL(source, document.baseURI).href : source;

/** The name of an avatar: that of its file, without folder and ending. */
export const lookName = (path: string): string =>
  path.slice(path.lastIndexOf('/') + 1).replace(/\.glb$/i, '');

/** The avatars in a folder, from the path and the address of every file. */
export const looksIn = (files: Record<string, string>): Look[] =>
  Object.entries(files).map(([path, source]) => ({ name: lookName(path), source }));

/** Everything to choose from. Your own avatars come first. */
export const looks: Look[] = [
  ...looksIn(
    import.meta.glob<string>('/avatars/*.glb', { eager: true, query: '?url', import: 'default' }),
  ),
  TEST_LOOK,
];

/** Offer an avatar until the page is closed. It takes the place of an older one with its name. */
export function keep(look: Look): void {
  const place = looks.findIndex(({ name }) => name === look.name);
  if (place < 0) looks.push(look);
  else looks[place] = look;
}
