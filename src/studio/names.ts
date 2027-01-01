/**
 * Names for the people in some recordings, made from their file names. What all files have in
 * common, such as the name of the show, says nothing about a person and is left out.
 */
export function namesOf(files: readonly string[]): string[] {
  const words = files.map((name) =>
    name
      .replace(/\.[^.]+$/, '')
      .split(/[\s_.-]+/)
      .filter(Boolean),
  );
  const own = words.map((list) => list.filter((word) => !words.every((l) => l.includes(word))));
  const good = own.every((list) => /\p{L}{2}/u.test(list.join(' ')));
  return (good ? own : words).map((list, i) => {
    const name = list.join(' ') || files[i]!;
    return name.charAt(0).toUpperCase() + name.slice(1);
  });
}
