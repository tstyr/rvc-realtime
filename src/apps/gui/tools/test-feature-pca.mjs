import assert from "node:assert/strict";
import { test } from "node:test";
import { projectDistributions, projectShared } from "../src/views/debug/replay/featurePca.ts";

test("paired feature vectors use the same basis and origin", () => {
  const a = [
    [1, 9, 3],
    [2, 9, 3],
    [3, 9, 3],
  ];
  const b = [
    [1, 9, 3],
    [2, 9, 3],
    [4, 9, 3],
  ];
  const projection = projectShared(a, b);
  assert(projection);
  assert.deepEqual(projection.first.slice(0, 2), projection.second.slice(0, 2));
  assert(Math.abs(projection.second[2][0] - projection.first[2][0]) > 0.99);
  assert(Math.abs([...projection.first, ...projection.second].reduce((sum, [x]) => sum + x, 0)) < 1e-9);
  assert.deepEqual(projectShared(a, b), projection);
});

test("incompatible and nonfinite vectors cannot be projected", () => {
  assert.equal(projectShared([[1]], [[1]]), null);
  assert.equal(projectShared([[1], [2]], [[1, 2], [3]]), null);
  assert.equal(projectShared([[1], [2]], [[1], [NaN]]), null);
});

test("independent sets use equal counts and keep the start and end of longer recordings", () => {
  const longer = [
    [1, 4],
    [2, 4],
    [3, 4],
    [4, 4],
    [5, 4],
  ];
  const shorter = [
    [1, 4],
    [3, 4],
    [5, 4],
  ];
  const projection = projectDistributions(longer, shorter);
  assert(projection);
  assert.deepEqual(projection.first, projection.second);
  assert.equal(projection.first.length, 3);
  assert.equal(projectDistributions([[1, 4]], shorter), null);
});
