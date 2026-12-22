import type { DebugSample } from "../../api/debug";

/** 120 seconds at the server's 5 Hz capture rate. Old samples are overwritten. */
export class DebugHistory {
  private readonly entries: DebugSample[] = [];
  private next = 0;

  constructor(readonly capacity = 600) {}

  push(sample: DebugSample): void {
    this.entries[this.next] = sample;
    this.next = (this.next + 1) % this.capacity;
  }

  clear(): void {
    this.entries.length = 0;
    this.next = 0;
  }

  get length(): number {
    return this.entries.length;
  }

  values(): DebugSample[] {
    if (this.length < this.capacity) return this.entries.slice();
    return this.entries.slice(this.next).concat(this.entries.slice(0, this.next));
  }
}
