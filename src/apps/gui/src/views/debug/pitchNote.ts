export function pitchNote(hz: number): string {
  const midi = Math.round(69 + 12 * Math.log2(hz / 440));
  const name = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"][((midi % 12) + 12) % 12];
  return `${name}${Math.floor(midi / 12) - 1}`;
}
