import type { DebugContext } from "../../../api/debug";
import type { IndexView, Item, LinkState, ModuleId } from "./protocol";
import type { Preferences } from "./settings";

interface Native {
  __TAURI_INTERNALS__?: { invoke: <T>(command: string, args?: object) => Promise<T> };
  __RVC_LIVE_MODULE__?: string;
}
const native = window as unknown as Native;
export const nativeAvailable = Boolean(native.__TAURI_INTERNALS__);
export const windowModule = native.__RVC_LIVE_MODULE__;
export const invoke = <T>(command: string, args?: object) =>
  native.__TAURI_INTERNALS__?.invoke<T>(command, args) ?? Promise.reject(Error("Native window required"));

export function moduleBus(module: ModuleId) {
  return new BroadcastChannel(`vcclient.live.v1.${module}`);
}
export type Request =
  | { type: "read"; after: number; generation: number; view: number; visible: boolean }
  | { type: "prepare" }
  | { type: "options"; patch: Partial<Preferences> };
export interface Reply {
  generation: number;
  state: LinkState;
  context: DebugContext | null;
  options: Preferences;
  indexStatus: string;
  view: number;
  indexView?: IndexView | null;
  items: Item[];
}
