import { client } from "../../../store";
import { invoke, moduleBus, type Reply, type Request } from "./bridge";
import { moduleName } from "./labels";
import {
  appendBounded,
  feedsFor,
  modules,
  version,
  type Datum,
  type IndexView,
  type Item,
  type LinkState,
  type ModuleId,
  type ServerMessage,
  type SpectrumPair,
  type Stream,
} from "./protocol";
import {
  KEY,
  readSettings,
  settingsFor,
  type Layout,
  type Placement,
  type Preferences,
  type WorkspaceSettings,
} from "./settings";
import type { DebugContext } from "../../../api/debug";

type Roster = { module: ModuleId; placement: Placement | null }[];
export type WorkspaceState = {
  layout: WorkspaceSettings;
  opened: ModuleId[];
  state: LinkState;
  enabled: boolean;
  error: string;
};

class Workspace {
  private state: WorkspaceState = {
    layout: readSettings(),
    opened: [],
    state: "off",
    enabled: false,
    error: "",
  };
  private listeners = new Set<() => void>();
  private buses = new Map<ModuleId, BroadcastChannel>();
  private socket: WebSocket | null = null;
  private worker: Worker | null = null;
  private workerBusy = false;
  private context: DebugContext | null = null;
  private generation = 0;
  private serverEpoch = 0;
  private serial = 0;
  private view = 0;
  private indexView: IndexView | null = null;
  private indexStatus = "";
  private feedKey = "";
  private receivedHello = false;
  private retryAt = 0;
  private histories = new Map<ModuleId, Item[]>();
  private watching = false;
  private queue = Promise.resolve();
  private activeSpectrum = true;

  get = () => this.state;
  subscribe = (handler: () => void) => {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  };
  private update(partial: Partial<WorkspaceState>) {
    this.state = { ...this.state, ...partial };
    for (const listener of this.listeners) listener();
  }
  private save(layout: WorkspaceSettings) {
    this.update({ layout });
    try {
      localStorage.setItem(KEY, JSON.stringify(layout));
    } catch {
      this.update({ error: "settings" });
    }
  }
  private run(task: () => Promise<void>) {
    this.queue = this.queue.then(task).catch(() => this.update({ error: "window" }));
    return this.queue;
  }
  private watch() {
    if (this.watching) return;
    this.watching = true;
    const timer = window.setInterval(() => {
      if (this.state.opened.length && !this.syncing) {
        this.syncing = true;
        void this.run(() => this.sync()).finally(() => {
          this.syncing = false;
        });
      }
    }, 600);
    window.addEventListener(
      "pagehide",
      () => {
        clearInterval(timer);
        this.disconnect();
        for (const bus of this.buses.values()) bus.close();
      },
      { once: true },
    );
  }
  private syncing = false;
  private async sync(saveEnabled = true) {
    const windows = await invoke<Roster>("module_windows");
    const opened = windows.map((entry) => entry.module);
    const { layout } = this.state;
    const placements = { ...layout.placements };
    for (const { module, placement } of windows) if (placement) placements[module] = placement;
    const changed = opened.join() !== this.state.opened.join();
    for (const id of modules) {
      if (opened.includes(id) && !this.buses.has(id)) {
        const bus = moduleBus(id);
        bus.onmessage = (event: MessageEvent<Request>) => this.reply(id, bus, event.data);
        this.buses.set(id, bus);
      } else if (!opened.includes(id)) {
        this.buses.get(id)?.close();
        this.buses.delete(id);
        this.histories.delete(id);
      }
    }
    if (!opened.includes("index") && this.indexView) {
      this.indexView = null;
      this.view++;
    }
    if (!opened.includes("spectrogram") && this.worker) {
      this.worker.terminate();
      this.worker = null;
      this.workerBusy = false;
      this.activeSpectrum = true;
    }
    if (changed) this.update({ opened });
    const enabled = saveEnabled ? opened : layout.enabled;
    if (
      enabled.join() !== layout.enabled.join() ||
      JSON.stringify(placements) !== JSON.stringify(layout.placements)
    )
      this.save({ ...layout, enabled, placements });
    this.refresh();
  }
  private async open(id: ModuleId, lang: string) {
    const { placements, options } = this.state.layout;
    await invoke("open_module", {
      module: id,
      title: moduleName(lang, id),
      placement: placements[id] ?? null,
      pinned: options[id].pinned,
    });
  }
  toggle = (id: ModuleId, lang: string) =>
    this.run(async () => {
      this.watch();
      if (this.state.opened.includes(id)) await invoke("close_module", { module: id });
      else await this.open(id, lang);
      await this.sync();
    });
  focus = (id: ModuleId, lang: string) =>
    this.run(async () => {
      this.watch();
      await this.open(id, lang);
      await this.sync();
    });
  show = (ids: ModuleId[], lang: string) =>
    this.run(async () => {
      this.watch();
      for (const id of ids) if (!this.state.opened.includes(id)) await this.open(id, lang);
      await this.sync();
    });
  closeAll = () =>
    this.run(async () => {
      for (const id of this.state.opened) await invoke("close_module", { module: id });
      await this.sync();
    });
  options = (id: ModuleId, patch: Partial<Preferences>) =>
    this.run(async () => {
      const { layout } = this.state;
      const value = settingsFor(id, { ...layout.options[id], ...patch });
      if (value.pinned !== layout.options[id].pinned)
        await invoke("configure_module", { module: id, pinned: value.pinned, reset: false });
      this.save({ ...layout, options: { ...layout.options, [id]: value } });
    });
  place = (reset: boolean, pinned?: boolean) =>
    this.run(async () => {
      const { layout } = this.state;
      const options = { ...layout.options };
      for (const id of modules) {
        options[id] = { ...options[id], pinned: pinned ?? options[id].pinned };
        if (this.state.opened.includes(id))
          await invoke("configure_module", { module: id, pinned: options[id].pinned, reset });
      }
      this.save({ ...layout, options, placements: reset ? {} : layout.placements });
      if (reset) await this.sync(false);
    });
  savePreset = (input: string) => {
    const name = input.trim().slice(0, 48);
    if (!name) return;
    const { layout } = this.state;
    const snapshot: Layout = {
      enabled: layout.enabled,
      options: layout.options,
      placements: layout.placements,
    };
    this.save({
      ...layout,
      presets: [...layout.presets.filter((p) => p.name !== name).slice(-31), { name, layout: snapshot }],
    });
  };
  deletePreset = (name: string) =>
    this.save({ ...this.state.layout, presets: this.state.layout.presets.filter((p) => p.name !== name) });
  loadPreset = (name: string, lang: string) =>
    this.run(async () => {
      const preset = this.state.layout.presets.find((p) => p.name === name);
      if (!preset) return;
      this.watch();
      const previous = this.state.opened;
      for (const id of previous)
        if (!preset.layout.enabled.includes(id)) await invoke("close_module", { module: id });
      this.save({ ...this.state.layout, ...preset.layout });
      for (const id of preset.layout.enabled) {
        if (previous.includes(id))
          await invoke("configure_module", {
            module: id,
            pinned: preset.layout.options[id].pinned,
            reset: true,
            placement: preset.layout.placements[id] ?? null,
          });
        else await this.open(id, lang);
      }
      await this.sync();
    });
  enable = (enabled: boolean) => {
    this.update({ enabled, error: "" });
    this.retryAt = 0;
    this.refresh();
  };
  private reply(id: ModuleId, bus: BroadcastChannel, req: Request) {
    if (!req || !this.buses.has(id)) return;
    if (req.type === "options" && req.patch && typeof req.patch === "object") {
      void this.options(id, req.patch);
      return;
    }
    if (
      req.type === "prepare" &&
      id === "index" &&
      this.socket?.readyState === WebSocket.OPEN &&
      this.receivedHello
    ) {
      if (this.indexStatus !== "preparing") {
        this.indexStatus = "preparing";
        this.socket.send(JSON.stringify({ type: "prepare_index", version }));
      }
      return;
    }
    if (req.type !== "read") return;
    if (id === "spectrogram") this.activeSpectrum = req.visible;
    const changed = req.generation !== this.generation;
    const value: Reply = {
      generation: this.generation,
      context: this.context,
      state: this.state.state,
      options: this.state.layout.options[id],
      indexStatus: id === "index" ? this.indexStatus : "",
      view: this.view,
      items: req.visible
        ? (this.histories.get(id) ?? []).filter((item) => changed || item.seq > req.after).slice(-40)
        : [],
    };
    if (id === "index" && req.view !== this.view) value.indexView = this.indexView;
    bus.postMessage(value);
  }
  private reset() {
    this.generation++;
    this.view++;
    this.context = null;
    this.indexView = null;
    this.histories.clear();
  }
  private disconnect() {
    const ws = this.socket;
    this.socket = null;
    ws?.close();
    this.worker?.terminate();
    this.worker = null;
    this.workerBusy = false;
    this.activeSpectrum = true;
    this.receivedHello = false;
    this.serverEpoch = 0;
    this.indexStatus = "";
    this.feedKey = "";
    this.reset();
  }
  private push(id: ModuleId, at: Stream, values: Datum[]) {
    if (this.buses.has(id)) {
      const next = values.map((value) => ({ seq: ++this.serial, block: at.block, ms: at.elapsed_ms, value }));
      const limit = id === "logs" ? 500 : id === "pitch" || id === "index" ? 1 : 180;
      this.histories.set(id, appendBounded(this.histories.get(id) ?? [], next, limit));
    }
  }
  private receive(ws: WebSocket, data: string | ArrayBuffer) {
    if (data instanceof ArrayBuffer) {
      if (this.workerBusy || !this.buses.has("spectrogram") || !this.activeSpectrum) return;
      if (!this.worker) {
        const worker = new Worker(new URL("./spectrum.worker.ts", import.meta.url), { type: "module" });
        this.worker = worker;
        worker.onmessage = (event: MessageEvent<(Stream & { pair: SpectrumPair }) | null>) => {
          if (this.worker !== worker) return;
          this.workerBusy = false;
          if (event.data?.epoch === this.serverEpoch) this.push("spectrogram", event.data, [event.data.pair]);
        };
        worker.onerror = () => {
          worker.terminate();
          if (this.worker === worker) {
            this.worker = null;
            this.workerBusy = false;
          }
        };
      }
      this.workerBusy = true;
      this.worker.postMessage(data, [data]);
      return;
    }
    let message: ServerMessage;
    try {
      message = JSON.parse(data) as ServerMessage;
    } catch {
      ws.close();
      return;
    }
    if (message?.version !== version) {
      ws.close();
      return;
    }
    if (message.type === "hello") {
      this.receivedHello = true;
      this.update({ state: "active" });
      this.refresh();
    } else if (message.type === "index_preparing") this.indexStatus = "preparing";
    else if (message.type === "index_error") this.indexStatus = message.code;
    else if (message.type === "context") {
      const logs = this.histories.get("logs");
      this.reset();
      if (logs && this.buses.has("logs")) this.histories.set("logs", logs);
      this.serverEpoch = message.epoch;
      this.context = message.context;
    } else if ("epoch" in message && message.epoch === this.serverEpoch) {
      if (message.type === "index_view") {
        this.indexView = message.index;
        this.indexStatus = "";
        if (!message.index) this.histories.delete("index");
        this.view++;
      } else if (message.type === "logs") this.push("logs", message, message.logs);
      else {
        if (message.pitch) {
          this.push("pitch", message, [message.pitch]);
          this.push("f0", message, [message.pitch]);
        }
        if (message.performance) this.push("performance", message, [message.performance]);
        if (message.buffers) this.push("buffers", message, [message.buffers]);
        if (message.wave) this.push("waveform", message, [message.wave]);
        if (message.index) this.push("index", message, [message.index]);
      }
    }
  }
  private refresh() {
    const { opened, enabled, state } = this.state;
    if (!enabled || !opened.length) {
      if (this.socket || state !== "off") {
        this.disconnect();
        this.update({ state: "off" });
      }
      return;
    }
    if (!this.socket && Date.now() >= this.retryAt) {
      const ws = client.openLiveWorkspace();
      ws.binaryType = "arraybuffer";
      this.socket = ws;
      this.update({ state: "connecting" });
      ws.onmessage = (event: MessageEvent<string | ArrayBuffer>) => {
        if (ws === this.socket) this.receive(ws, event.data);
      };
      ws.onclose = () => {
        if (ws !== this.socket) return;
        this.disconnect();
        this.retryAt = Date.now() + 2500;
        this.update({ state: "waiting" });
      };
    }
    const socket = this.socket;
    const channels = feedsFor(opened);
    const key = channels.join();
    if (this.receivedHello && socket?.readyState === WebSocket.OPEN && this.feedKey !== key) {
      if (!channels.includes("index")) this.indexStatus = "";
      socket.send(JSON.stringify({ type: "subscribe", version, channels }));
      this.feedKey = key;
    }
  }
}
export const workspace = new Workspace();
