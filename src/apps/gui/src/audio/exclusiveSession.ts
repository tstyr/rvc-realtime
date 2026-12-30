/** 止められるもの (このブラウザの音声など)。 */
export interface Stoppable {
  stop: () => void;
}

/**
 * 同時に 1 つだけ動かすもの。開くのに時間がかかる (マイクの許可待ちなど) 間の操作も、取りこぼさない:
 * - 開いている途中に `stop` されたら、開き終えた時点で止める (マイクが開いたまま残らない)。
 * - 開いている途中か動作中の `start` は何もしない (2 つ目を開いて、先のものを見失わない)。
 * - 途中で止めてから `start` し直したら、先のものを片付け終えてから開く。
 */
export class ExclusiveSession<T extends Stoppable> {
  private active: T | null = null;
  /** 開いている途中の回の番号 (0: 途中のものは無い)。 */
  private opening = 0;
  private serial = 0;
  private settled: Promise<unknown> = Promise.resolve();

  get current(): T | null {
    return this.active;
  }
  /** 動作中か、開いている途中か。 */
  get busy(): boolean {
    return this.active !== null || this.opening !== 0;
  }

  /** `open` で開く。開けたら true。すでに動いている / 途中で止められたら false。開けなければ `open` の例外を投げる。 */
  async start(open: () => Promise<T>): Promise<boolean> {
    if (this.busy) return false;
    const mine = ++this.serial;
    this.opening = mine;
    const before = this.settled;
    let finish = () => {};
    this.settled = new Promise<void>((resolve) => (finish = resolve));
    try {
      await before;
      if (this.opening !== mine) return false;
      const session = await open();
      if (this.opening !== mine) {
        session.stop();
        return false;
      }
      this.active = session;
      return true;
    } catch (error) {
      // 止められたあとの失敗は、利用者に見せる必要が無い
      if (this.opening !== mine) return false;
      throw error;
    } finally {
      if (this.opening === mine) this.opening = 0;
      finish();
    }
  }

  stop(): void {
    this.opening = 0;
    this.active?.stop();
    this.active = null;
  }

  /** 相手の側から終わった (接続が切れたなど)。 */
  ended(): void {
    this.active = null;
  }
}
