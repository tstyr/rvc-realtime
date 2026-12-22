function dot(a: Float64Array, b: Float64Array) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}

/** One centered basis for both runs, computed without forming a 768 by 768 matrix. */
export function projectShared(first: number[][], second: number[][]) {
  if (first.length !== second.length || first.length < 2) return null;
  const width = first[0]!.length;
  const source = [...first, ...second];
  if (!width || source.some((row) => row.length !== width || row.some((value) => !Number.isFinite(value))))
    return null;
  const mean = Float64Array.from(
    { length: width },
    (_, i) => source.reduce((sum, row) => sum + row[i]!, 0) / source.length,
  );
  const centered = source.map((row) => Float64Array.from(row, (value, i) => value - mean[i]!));
  const axes: Float64Array[] = [];
  for (let axis = 0; axis < 2; axis++) {
    let vector = Float64Array.from({ length: width }, (_, i) => Math.sin((i + 1) * (13.2 + axis)));
    for (let step = 0; step < 18; step++) {
      const next = new Float64Array(width);
      for (const row of centered) {
        const scale = dot(vector, row);
        for (let i = 0; i < width; i++) next[i] = next[i]! + row[i]! * scale;
      }
      for (const previous of axes) {
        const scale = dot(next, previous);
        for (let i = 0; i < width; i++) next[i] = next[i]! - previous[i]! * scale;
      }
      const norm = Math.sqrt(dot(next, next));
      if (norm < 1e-12) {
        vector.fill(0);
        break;
      }
      vector = next.map((value) => value / norm);
    }
    const anchor = vector.reduce((best, v) => (Math.abs(v) > Math.abs(best) ? v : best), 0);
    axes.push(anchor < 0 ? vector.map((value) => -value) : vector);
  }
  const points = centered.map((row) => [dot(row, axes[0]!), dot(row, axes[1]!)] as const);
  return { first: points.slice(0, first.length), second: points.slice(first.length) };
}

/** Balance the two recordings before fitting their common, descriptive PCA basis. */
export function projectDistributions(first: number[][], second: number[][]) {
  const count = Math.min(first.length, second.length);
  if (count < 2) return null;
  const sample = (rows: number[][]) =>
    Array.from({ length: count }, (_, i) => rows[Math.round((i * (rows.length - 1)) / (count - 1))]!);
  return projectShared(sample(first), sample(second));
}
