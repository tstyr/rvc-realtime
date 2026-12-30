// Opening the browser's microphone takes as long as the permission prompt stays open. Nothing done meanwhile may
// leave a microphone running that the page no longer knows about.
import assert from "node:assert/strict";
import test from "node:test";
import { ExclusiveSession } from "../src/audio/exclusiveSession.ts";

const later = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => ([resolve, reject] = [yes, no]));
  return { promise, resolve, reject };
};
const microphone = () => ({ open: true, stop: function () { this.open = false; } }); // prettier-ignore

test("stop while opening closes the session as soon as it is open", async () => {
  const session = new ExclusiveSession();
  const prompt = later();
  const started = session.start(() => prompt.promise);
  await Promise.resolve();
  assert.equal(session.busy, true);
  session.stop();
  const mic = microphone();
  prompt.resolve(mic);
  assert.equal(await started, false);
  assert.equal(mic.open, false);
  assert.equal(session.current, null);
  assert.equal(session.busy, false);
});

test("a second start does not open another one or lose the first", async () => {
  const session = new ExclusiveSession();
  const prompt = later();
  const mic = microphone();
  const first = session.start(() => prompt.promise);
  assert.equal(await session.start(() => assert.fail("opened twice")), false);
  prompt.resolve(mic);
  assert.equal(await first, true);
  assert.equal(await session.start(() => assert.fail("opened twice")), false);
  assert.equal(session.current, mic);
  session.stop();
  assert.equal(mic.open, false);
});

test("starting again after a stop waits until the first one is put away", async () => {
  const session = new ExclusiveSession();
  const prompt = later();
  const old = microphone();
  const next = microphone();
  const first = session.start(() => prompt.promise);
  await Promise.resolve();
  session.stop();
  const second = session.start(async () => {
    assert.equal(old.open, false, "the audio connection of the first one is still open");
    return next;
  });
  prompt.resolve(old);
  assert.equal(await first, false);
  assert.equal(await second, true);
  assert.equal(session.current, next);
});

test("a failure is reported only when nobody stopped it", async () => {
  const session = new ExclusiveSession();
  await assert.rejects(
    session.start(() => Promise.reject(new Error("denied"))),
    /denied/,
  );
  assert.equal(session.busy, false);
  const prompt = later();
  const stopped = session.start(() => prompt.promise);
  await Promise.resolve();
  session.stop();
  prompt.reject(new Error("denied"));
  assert.equal(await stopped, false);
  const mic = microphone();
  assert.equal(await session.start(async () => mic), true);
  session.ended();
  assert.equal(session.busy, false);
});
