import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { DebugContext, DebugSample } from "../../../api/debug";
import { useStore } from "../../../store";
import { CaptureEvents, Measurements } from "../DebugStudio";
import { saveBlob } from "../export";
import { IndexPlot, type Point } from "../index/IndexPlot";
import { Timeline } from "../Timeline";
import { moduleBus, type Reply, type Request } from "./bridge";
import { moduleName, translate } from "./labels";
import { Options } from "./Options";
import { OccupancyPlot, PitchTimeline, SpectrogramPlot, WavePlot } from "./plots";
import {
  appendBounded,
  noteFor,
  pitchValue,
  type IndexReading,
  type Item,
  type LogLine,
  type ModuleId,
  type Snapshot,
  type SpectrumPair,
  type WavePair,
} from "./protocol";
import { readSettings, type Preferences } from "./settings";
import "./workspace.css";

type View = Reply & { receivedAt: number };
function initial(id: ModuleId): View {
  return {
    generation: -1,
    state: "off",
    context: null,
    options: readSettings().options[id],
    indexStatus: "",
    view: -1,
    items: [],
    receivedAt: 0,
    indexView: null,
  };
}

function useModule(id: ModuleId) {
  const [data, setData] = useState(() => initial(id));
  const bus = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    const channel = moduleBus(id);
    bus.current = channel;
    let previous = initial(id);
    let timeout = 0;
    let stopped = false;
    let lastReply = Date.now();
    let after = 0;
    const pull = () => {
      if (stopped) return;
      if (Date.now() - lastReply > 3500 && previous.state !== "waiting") {
        previous = { ...initial(id), state: "waiting" };
        after = 0;
        setData(previous);
      }
      const request: Request = {
        type: "read",
        after,
        generation: previous.generation,
        view: previous.view,
        visible: document.visibilityState === "visible",
      };
      channel.postMessage(request);
      timeout = window.setTimeout(pull, document.hidden ? 750 : 1000 / previous.options.hz);
    };
    channel.onmessage = (event: MessageEvent<Reply>) => {
      const reply = event.data;
      if (!reply || typeof reply.generation !== "number") return;
      lastReply = Date.now();
      const changed = previous.generation !== reply.generation;
      const limit = id === "logs" ? 500 : id === "index" || id === "pitch" ? 1 : 180;
      if (changed) after = 0;
      if (reply.items.length) after = reply.items.at(-1)?.seq ?? after;
      const stateChanged =
        changed ||
        previous.state !== reply.state ||
        previous.view !== reply.view ||
        previous.indexStatus !== reply.indexStatus ||
        JSON.stringify(previous.options) !== JSON.stringify(reply.options);
      if (stateChanged || reply.items.length) {
        previous = {
          ...previous,
          ...reply,
          items: appendBounded(changed ? [] : previous.items, reply.items, limit),
          receivedAt: reply.items.length ? Date.now() : changed ? 0 : previous.receivedAt,
        };
        setData(previous);
      }
    };
    pull();
    return () => {
      stopped = true;
      clearTimeout(timeout);
      bus.current = null;
      channel.close();
    };
  }, [id]);
  return { data, send: (request: Request) => bus.current?.postMessage(request) };
}

function Pitch({ data, lang }: { data: View; lang: string }) {
  const t = (ja: string, en: string) => translate(lang, ja, en);
  const { a4, source } = data.options;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  const latest = (data.items.at(-1) as Item<Snapshot<"pitch">> | undefined)?.value.pitch;
  const stale = now - data.receivedAt > Math.max(1200, (data.context?.engine.chunk_sec ?? 0) * 2500);
  const frame = stale ? null : latest?.frames.at(-1);
  const hz = pitchValue(frame?.[source === "raw" ? 0 : 1]);
  const note = noteFor(hz, a4);
  return (
    <div className="live-tuner">
      <span className="live-note" data-testid="live-note">
        {note?.name ?? "—"}
      </span>
      <span>
        {note && hz
          ? `${hz.toFixed(1)} Hz · ${note.cents >= 0 ? "+" : ""}${note.cents.toFixed(1)} ¢`
          : hz === 0
            ? t("無声", "Unvoiced")
            : t("欠測", "Missing")}
      </span>
      <meter
        min={-50}
        max={50}
        low={-12}
        high={12}
        optimum={0}
        value={note?.cents ?? 0}
        className={note ? "" : "live-no-meter"}
        aria-label={t("音程差 (cents)", "Tuning difference (cents)")}
      />
      {!data.options.compact && (
        <small>
          {hz ? t("有声", "Voiced") + " · " : ""}
          {source === "raw" ? "RMVPE" : t("合成条件 F0", "Synthesis conditioning F0")} · A4 {a4} Hz
        </small>
      )}
    </div>
  );
}

function Metrics({ data, lang, id }: { data: View; lang: string; id: "performance" | "buffers" }) {
  const t = (ja: string, en: string) => translate(lang, ja, en);
  const engine = data.context?.engine;
  const settings = data.context?.settings.model;
  const items = data.items as Item<Snapshot<"performance" | "buffers">>[];
  const samples: DebugSample[] = items.map((point) => ({
    type: "sample",
    session_id: data.generation,
    elapsed_ms: point.ms,
    unsampled_blocks: 0,
    snapshot: point.value,
  }));
  const latest = samples.at(-1);
  const buffers = latest?.snapshot.channel === "buffers" ? latest.snapshot.queues : null;
  const occupancyWarning = [buffers?.device_input, buffers?.device_output].some(
    (ring) => ring?.capacity_frames && (100 * ring.frames) / ring.capacity_frames >= data.options.threshold,
  );
  if (!latest) return <p>{t("計測データを待っています", "Waiting for measurements")}</p>;
  return (
    <>
      {engine && id === "performance" && (
        <dl className="debug-values">
          <div>
            <dt>{t("モデル / バックエンド", "Model / backend")}</dt>
            <dd>
              {engine.model} · {engine.description}
            </dd>
          </div>
          <div>
            <dt>{t("チャンク / コンテキスト", "Chunk / context")}</dt>
            <dd>
              {Math.round(engine.chunk_sec * 1000)} /{" "}
              {settings ? Math.round(settings.context_sec * 1000) : "—"} ms
            </dd>
          </div>
          <div>
            <dt>{t("エンジン遅延", "Engine delay")}</dt>
            <dd>{(engine.latency_sec * 1000).toFixed(1)} ms</dd>
          </div>
          <div>
            <dt>{t("物理 E2E 遅延", "Physical E2E latency")}</dt>
            <dd>{t("未計測", "Unmeasured")}</dd>
          </div>
          <div>
            <dt>{t("入力破棄・デバイス / WS", "Input drops · device / WS")}</dt>
            <dd>
              {(latest.snapshot.channel === "performance" &&
                latest.snapshot.timings?.input_dropped_ms?.toFixed(1)) ||
                "—"}{" "}
              /
              {(latest.snapshot.channel === "performance" &&
                latest.snapshot.timings?.stream_dropped_ms?.toFixed(1)) ||
                "—"}{" "}
              ms
            </dd>
          </div>
        </dl>
      )}
      {id === "buffers" && occupancyWarning && (
        <p className="notice" role="status">
          {t(
            "デバイスキューが警告しきい値に達しました。",
            "Device queue occupancy reached the warning threshold.",
          )}
        </p>
      )}
      {id === "buffers" && (
        <OccupancyPlot items={items as Item<Snapshot<"buffers">>[]} options={data.options} lang={lang} />
      )}
      {id === "performance" || !data.options.compact ? <Timeline samples={samples} /> : null}
      <Measurements sample={latest} chunkMs={(engine?.chunk_sec ?? 0) * 1000} />
      {!data.options.compact && <CaptureEvents samples={samples} />}
    </>
  );
}

function Logs({ data, lang }: { data: View; lang: string }) {
  const t = (ja: string, en: string) => translate(lang, ja, en);
  const [filter, setFilter] = useState("");
  const list = useRef<HTMLOListElement>(null);
  const items = data.items as Item<LogLine>[];
  const lines = items.filter(
    ({ value }) =>
      (!data.options.level || value.level === data.options.level) &&
      value.text.toLocaleLowerCase().includes(filter.toLocaleLowerCase()),
  );
  useEffect(() => {
    if (data.options.autoScroll && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [data.options.autoScroll, data.items, filter]);
  return (
    <>
      <div className="row">
        <input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          aria-label={t("ログを検索", "Search logs")}
          placeholder={t("ログを検索", "Search logs")}
        />
        <button
          disabled={!lines.length}
          onClick={() =>
            saveBlob(
              new Blob([lines.map((line) => line.value.text).join("\n")], { type: "text/plain" }),
              "rvc-live-logs.txt",
            )
          }
        >
          {t("表示ログを保存", "Save filtered logs")}
        </button>
      </div>
      <ol ref={list} className="live-logs">
        {lines.map(({ value }) => (
          <li key={value.seq} data-level={value.level}>
            {value.text}
          </li>
        ))}
      </ol>
    </>
  );
}

function LiveIndex({ data, lang, prepare }: { data: View; lang: string; prepare: () => void }) {
  const t = (ja: string, en: string) => translate(lang, ja, en);
  const [selected, select] = useState(-1);
  const view = data.indexView;
  const points = useMemo<Point[]>(
    () =>
      view?.points.map(([row, , list, size, position, centroid]) => [
        row,
        row,
        list,
        size,
        position,
        centroid,
      ]) ?? [],
    [view],
  );
  const last = (data.items.at(-1) as Item<IndexReading> | undefined)?.value;
  const ctx = data.context;
  const ratio = ctx?.settings.model?.index_ratio;
  const preparing = data.indexStatus === "preparing";
  const active = Boolean(
    ctx?.engine.index &&
    ratio &&
    !ctx.settings.global.passthrough &&
    ["cpu", "directml"].includes(ctx.engine.backend),
  );
  const reading = active && view ? last : null;
  const overlay = reading
    ? [
        { position: reading.input, color: "--live-input", shape: "cross" as const },
        { position: reading.mixed, color: "--live-output", shape: "square" as const },
        { position: reading.protected, color: "--app-warn", shape: "cross" as const },
        ...reading.hits.flatMap(([, , , position]) =>
          position ? [{ position, color: "--app-foreground", shape: "circle" as const }] : [],
        ),
      ]
    : [];
  return (
    <>
      {!data.options.compact && (
        <div className="row">
          <button disabled={Boolean(ctx) || preparing || data.state !== "active"} onClick={prepare}>
            {preparing ? t("準備中…", "Preparing…") : t("INDEX の PCA を準備", "Prepare INDEX PCA")}
          </button>
          {view && (
            <small>
              {points.length.toLocaleString()} / {view.vectors.toLocaleString()} · PCA{" "}
              {(view.explained.reduce((a, b) => a + b, 0) * 100).toFixed(1)}%
            </small>
          )}
        </div>
      )}
      {ctx && !active ? (
        <p role="status">
          {t(
            "ライブ INDEX は取得できません。バックエンドと INDEX 混合設定を確認してください。",
            "Live INDEX data is unavailable for the current backend or INDEX mix settings.",
          )}
        </p>
      ) : (
        !view && (
          <p role="status">
            {preparing
              ? t("対応 INDEX を解析中です。", "Analyzing the selected INDEX.")
              : data.indexStatus
                ? `${t("準備できませんでした", "Preparation failed")} (${data.indexStatus})`
                : t(
                    "変換を停止して、選択中の INDEX の PCA を準備してください。",
                    "Stop conversion and prepare PCA for the selected INDEX.",
                  )}
          </p>
        )
      )}
      {view && (
        <IndexPlot
          points={points}
          selected={selected}
          overlay={overlay}
          label={t("ライブ INDEX の PCA 3D 投影", "Live INDEX PCA 3D projection")}
          yaw={data.options.yaw}
          tilt={data.options.tilt}
          zoom={data.options.indexZoom}
          select={select}
        />
      )}
      {reading && (
        <>
          <p className="live-legend">
            <span className="live-in">{t("入力", "Input")}</span>
            <span className="live-out">{t("混合後", "Mixed")}</span>
            <span className="live-warn">Protect</span>
            <span>
              {t("検索", "Search")} {reading.search_ms.toFixed(2)} ms · {t("混合率", "Mix")}{" "}
              {((ratio ?? 0) * 100).toFixed(0)}%
            </span>
          </p>
          {!data.options.compact && (
            <table className="live-hits">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>{t("二乗 L2・実空間", "Squared L2 · original space")}</th>
                  <th>{t("重み", "Weight")}</th>
                </tr>
              </thead>
              <tbody>
                {reading.hits.map(([id, distance, weight, position], i) => (
                  <tr key={i}>
                    <td>
                      {id}
                      {position ? "" : " *"}
                    </td>
                    <td>{distance.toPrecision(5)}</td>
                    <td>{(100 * weight).toFixed(2)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {!data.options.compact && reading.hits.some((hit) => hit[3] === null) && (
            <small>
              {t(
                "* 投影するベクトルを ID から一意に決定できません。",
                "* A unique vector could not be resolved for this ID.",
              )}
            </small>
          )}
        </>
      )}
      {active && view && !reading && (
        <p>{t("実検索ヒットを待っています", "Waiting for actual INDEX hits")}</p>
      )}
    </>
  );
}

export function pitchAvailable(ctx: DebugContext | null) {
  return (
    !ctx ||
    (ctx.engine.has_f0 &&
      !ctx.settings.global.passthrough &&
      ["cpu", "directml"].includes(ctx.engine.backend))
  );
}

export default function Module({ id }: { id: ModuleId }) {
  const lang = useStore((state) => state.lang);
  const { data, send } = useModule(id);
  const [paused, setPaused] = useState<View | null>(null);
  const view = paused?.generation === data.generation ? paused : data;
  const t = (ja: string, en: string) => translate(lang, ja, en);
  const controls = id === "logs" || id === "waveform" || id === "spectrogram";
  const audio = {
    chunk: view.context?.engine.chunk_sec ?? 0,
    options: data.options,
    lang,
    firstBlock: (view.context?.first_block ?? 0) + 1,
  };
  const state = {
    off: t("採取停止", "Capture off"),
    connecting: t("接続中", "Connecting"),
    waiting: t(
      "再接続待ち・ほかの診断を使用中なら停止してください",
      "Reconnecting. Close other diagnostic sessions if active.",
    ),
    active: data.context ? t("採取中", "Capturing") : t("変換待ち", "Waiting for conversion"),
  }[data.state];
  const style = {
    "--live-opacity": data.options.opacity * 100 + "%",
    "--live-zoom": data.options.zoom,
  } as CSSProperties;
  useEffect(() => {
    document.documentElement.classList.add("live-window");
    return () => document.documentElement.classList.remove("live-window");
  }, []);
  return (
    <main
      className={`live-module${data.options.compact ? " live-compact" : ""}`}
      style={style}
      data-testid={`live-module-${id}`}
    >
      <header>
        <h1>{moduleName(lang, id)}</h1>
        <small role="status">{state}</small>
      </header>
      <Options
        id={id}
        lang={lang}
        value={data.options}
        change={(patch: Partial<Preferences>) => send({ type: "options", patch })}
      />
      {controls && (
        <button
          className="live-pause"
          onClick={() => setPaused(paused?.generation === data.generation ? null : data)}
        >
          {paused?.generation === data.generation
            ? t("表示を再開", "Resume display")
            : t("表示を一時停止", "Pause display")}
        </button>
      )}
      {(id === "pitch" || id === "f0") && !pitchAvailable(data.context) ? (
        <p>
          {t(
            "現在のモデルまたはバックエンドでは F0 を取得できません。",
            "F0 is unavailable for this model or backend.",
          )}
        </p>
      ) : id === "pitch" ? (
        <Pitch data={data} lang={lang} />
      ) : id === "f0" ? (
        <PitchTimeline items={data.items as Item<Snapshot<"pitch">>[]} options={data.options} lang={lang} />
      ) : null}
      {(id === "performance" || id === "buffers") && <Metrics id={id} data={data} lang={lang} />}
      {id === "index" && <LiveIndex data={data} lang={lang} prepare={() => send({ type: "prepare" })} />}
      {id === "logs" && <Logs data={{ ...view, options: data.options }} lang={lang} />}
      {id === "waveform" && (
        <WavePlot
          items={view.items as Item<WavePair>[]}
          {...audio}
          latency={view.context?.engine.latency_sec ?? 0}
        />
      )}
      {id === "spectrogram" && <SpectrogramPlot items={view.items as Item<SpectrumPair>[]} {...audio} />}
    </main>
  );
}
