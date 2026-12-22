import { isModule, modules, type ModuleId } from "./protocol.ts";

export const KEY = "vcclient.liveWorkspace.v1";
export type Placement = { x: number; y: number; width: number; height: number };
export interface Preferences {
  pinned: boolean;
  opacity: number;
  zoom: number;
  hz: number;
  compact: boolean;
  a4: number;
  source: "raw" | "conditioning";
  range: number;
  units: "hz" | "note" | "cents";
  lanes: "both" | "input" | "output" | "overlay";
  normalize: boolean;
  amplitude: number;
  logarithmic: boolean;
  maxHz: number;
  floor: number;
  threshold: number;
  yaw: number;
  tilt: number;
  indexZoom: number;
  autoScroll: boolean;
  level: "" | "info" | "warn" | "error";
}
export type Layout = {
  enabled: ModuleId[];
  options: Record<ModuleId, Preferences>;
  placements: Partial<Record<ModuleId, Placement>>;
};
export type WorkspaceSettings = Layout & { version: 1; presets: { name: string; layout: Layout }[] };

const refresh = {
  pitch: 5,
  f0: 5,
  index: 3,
  performance: 5,
  logs: 1,
  spectrogram: 10,
  buffers: 5,
  waveform: 15,
};
export function defaults(id: ModuleId): Preferences {
  return {
    pinned: false,
    opacity: 1,
    zoom: 1,
    hz: refresh[id],
    compact: false,
    a4: 440,
    source: "raw",
    range: 10,
    units: "hz",
    lanes: "both",
    normalize: false,
    amplitude: 1,
    logarithmic: false,
    maxHz: 12000,
    floor: -80,
    threshold: 80,
    yaw: 0.6,
    tilt: 0.28,
    indexZoom: 1,
    autoScroll: true,
    level: "",
  };
}
function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function number(value: unknown, initial: number, min: number, max: number) {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : initial;
}
function choice<T extends string>(value: unknown, fallback: T, choices: T[]): T {
  return choices.includes(value as T) ? (value as T) : fallback;
}
export function settingsFor(id: ModuleId, input: unknown): Preferences {
  const value = object(input);
  const initial = defaults(id);
  return {
    pinned: value.pinned === true,
    compact: value.compact === true,
    normalize: value.normalize === true,
    logarithmic: value.logarithmic === true,
    autoScroll: value.autoScroll !== false,
    hz: number(value.hz, initial.hz, 1, 15),
    zoom: number(value.zoom, 1, 0.75, 2),
    opacity: number(value.opacity, 1, 0.35, 1),
    a4: number(value.a4, 440, 400, 480),
    source: choice(value.source, "raw", ["raw", "conditioning"]),
    range: number(value.range, 10, 1, 30),
    units: choice(value.units, "hz", ["hz", "note", "cents"]),
    lanes: choice(value.lanes, "both", ["both", "input", "output", "overlay"]),
    amplitude: number(value.amplitude, 1, 0.25, 4),
    maxHz: number(value.maxHz, 12000, 1000, 48000),
    floor: number(value.floor, -80, -120, -20),
    threshold: number(value.threshold, 80, 5, 100),
    yaw: number(value.yaw, 0.6, -3.15, 3.15),
    tilt: number(value.tilt, 0.28, -1.5, 1.5),
    indexZoom: number(value.indexZoom, 1, 0.5, 4),
    level: choice(value.level, "", ["", "info", "warn", "error"]),
  };
}
function layout(input: unknown): Layout {
  const value = object(input);
  const positions = object(value.placements);
  const options = object(value.options);
  const placements: Layout["placements"] = {};
  for (const id of modules) {
    const p = object(positions[id]);
    if ([p.x, p.y, p.width, p.height].every((x) => typeof x === "number" && Number.isFinite(x))) {
      placements[id] = {
        x: Math.round(number(p.x, 0, -200000, 200000)),
        y: Math.round(number(p.y, 0, -200000, 200000)),
        width: number(p.width, 480, 310, 1800),
        height: number(p.height, 320, 230, 1300),
      };
    }
  }
  return {
    enabled: Array.isArray(value.enabled) ? [...new Set(value.enabled.filter(isModule))] : [],
    options: Object.fromEntries(modules.map((id) => [id, settingsFor(id, options[id])])) as Layout["options"],
    placements,
  };
}
const presets: [string, ModuleId[]][] = [
  ["Gaming", ["pitch", "index", "performance"]],
  ["Singing", ["pitch", "f0", "spectrogram", "waveform"]],
  ["Performance", ["performance", "buffers", "logs"]],
  ["Full Debug", [...modules]],
];
export function decodeSettings(raw: string | null): WorkspaceSettings {
  let input: Record<string, unknown> = {};
  try {
    const saved = object(JSON.parse(raw ?? "null"));
    if (saved.version === 1) input = saved;
  } catch {
    /* Restore defaults after unreadable data. */
  }
  const named = Array.isArray(input.presets)
    ? input.presets.slice(0, 32).flatMap((item: unknown) => {
        const saved = object(item);
        const name = typeof saved.name === "string" ? saved.name.trim().slice(0, 48) : "";
        return name ? [{ name, layout: layout(saved.layout) }] : [];
      })
    : presets.map(([name, enabled]) => ({ name, layout: layout({ enabled }) }));
  return { version: 1, ...layout(input), presets: [...new Map(named.map((p) => [p.name, p])).values()] };
}
export function readSettings() {
  try {
    return decodeSettings(localStorage.getItem(KEY));
  } catch {
    return decodeSettings(null);
  }
}
