import { useCallback, useEffect, useRef, useState } from "react";
import { client, useStore } from "../../../store";
import { saveBlob } from "../export";
import { debugText } from "../strings";
import { IndexPlot, type Point, type Vec3 } from "./IndexPlot";

interface View {
  type: "view";
  schema_version: number;
  revision: number;
  index_sha256: string;
  seed: number;
  vectors: number;
  lists: number;
  nprobe: number;
  memory_bytes: number;
  dimension: number;
  neighbors: number;
  max_list: number;
  populated_lists: number;
  load_ms: number;
  projection_ms: number;
  explained: Vec3;
  points: Point[];
}

interface Selection {
  type: "selection";
  row: number;
  centroid: boolean;
  query: Vec3;
  weighted: Vec3;
  search_ms: number;
  hits: [row: number, id: number, list: number, squaredL2: number, weight: number, position: Vec3][];
}

type Message = View | Selection | { type: "error" | "query_error"; code: string };

function interpolate(start: Vec3, end: Vec3, amount: number): Vec3 {
  const coordinate = (i: 0 | 1 | 2) => start[i] + amount * (end[i] - start[i]);
  return [coordinate(0), coordinate(1), coordinate(2)];
}

export default function IndexExplorer({ onBack }: { onBack: () => void }) {
  const t = debugText(useStore((s) => s.lang));
  const settings = useStore((s) => s.settings);
  const models = useStore((s) => s.models);
  const running = useStore((s) => s.status?.state === "running" || s.status?.state === "loading");
  const model = models.find((m) => m.id === settings?.model_id);
  const [view, setView] = useState<View | null>(null);
  const [result, setResult] = useState<Selection | null>(null);
  const [point, setPoint] = useState(0);
  const [yaw, setYaw] = useState(0);
  const [tilt, setTilt] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [centroid, setCentroid] = useState(true);
  const [ratio, setRatio] = useState(settings?.model?.index_ratio ?? 0.5);
  const [unvoiced, setUnvoiced] = useState(false);
  const [protect, setProtect] = useState(settings?.model?.protect ?? 0.5);
  const [phase, setPhase] = useState<"idle" | "loading" | "ready" | "searching">("idle");
  const [error, setError] = useState("");
  const socket = useRef<WebSocket | null>(null);
  const close = useCallback(() => {
    const current = socket.current;
    socket.current = null;
    current?.close();
  }, []);
  useEffect(() => close, [close]);
  useEffect(() => {
    close();
    setView(null);
    setResult(null);
    setPhase("idle");
  }, [close, model?.id, model?.index_rev]);

  const stop = () => {
    close();
    setPhase("idle");
  };
  const load = () => {
    if (running || !model?.has_index || socket.current) return;
    const ws = client.openIndexExplorer();
    socket.current = ws;
    setError("");
    setView(null);
    setResult(null);
    setPoint(0);
    setPhase("loading");
    const failed = (code: string) => {
      if (socket.current !== ws) return;
      setError(code);
      stop();
    };
    ws.onerror = () => failed("network");
    ws.onclose = () => failed("closed");
    ws.onmessage = ({ data }) => {
      if (socket.current !== ws) return;
      try {
        const message = JSON.parse(String(data)) as Message;
        if (message.type === "view" && message.schema_version === 1) {
          setView(message);
          setPhase("ready");
        } else if (message.type === "selection") {
          setResult(message);
          setPhase("ready");
        } else if (message.type === "query_error") {
          setError(message.code);
          setPhase("ready");
        } else if (message.type === "error") failed(message.code);
        else failed("network");
      } catch {
        failed("network");
      }
    };
  };
  const current = view?.points[point];
  const search = () => {
    if (!current || phase !== "ready" || socket.current?.readyState !== WebSocket.OPEN) return;
    setResult(null);
    setError("");
    socket.current.send(JSON.stringify({ row: current[0], centroid }));
    setPhase("searching");
  };
  const changePoint = (index: number) => {
    if (phase === "searching") return;
    setPoint(index);
    setResult(null);
  };
  const mixed = result ? interpolate(result.query, result.weighted, ratio) : null;
  const protectedPoint =
    result && mixed ? interpolate(result.query, mixed, unvoiced && protect < 0.5 ? protect : 1) : null;
  const overlay = result
    ? [
        ...result.hits.map((hit) => ({ position: hit[5], color: "--app-ok", shape: "circle" as const })),
        { position: result.weighted, color: "--app-foreground", shape: "cross" as const },
        ...(mixed ? [{ position: mixed, color: "--app-danger", shape: "square" as const }] : []),
        ...(unvoiced && protectedPoint
          ? [{ position: protectedPoint, color: "--app-warn", shape: "circle" as const }]
          : []),
      ]
    : [];
  return (
    <section className="stack">
      <div className="row">
        <button onClick={onBack}>{t.back}</button>
        <button
          disabled={running || !model?.has_index || phase !== "idle"}
          onClick={load}
          data-testid="index-load"
        >
          {t.indexLoad}
        </button>
        {phase !== "idle" ? <button onClick={stop}>{t.stop}</button> : null}
        {view ? (
          <button
            onClick={() =>
              saveBlob(
                new Blob([JSON.stringify({ view, result }, null, 2)], { type: "application/json" }),
                "rvc-index-explorer.json",
              )
            }
          >
            {t.saveJson}
          </button>
        ) : null}
      </div>
      {running ? (
        <p className="notice">{t.stopForAnalysis}</p>
      ) : !model?.has_index ? (
        <p>{t.indexMissing}</p>
      ) : null}
      {phase === "loading" ? <p role="status">{t.indexBuilding}</p> : null}
      {error ? (
        <p role="alert" className="notice error">
          {error === "too_large" ? t.indexLimit : t.indexError}
        </p>
      ) : null}
      {view && current ? (
        <>
          <p>
            {view.vectors.toLocaleString()} × {view.dimension} · IVF {view.populated_lists}/{view.lists} ·
            nprobe {view.nprobe} · K {view.neighbors}
          </p>
          <p className="muted">
            {t.indexPca} {view.points.length.toLocaleString()} ·{" "}
            {view.explained.map((v) => `${(100 * v).toFixed(1)}%`).join(" / ")}
            {" · "}
            {t.indexMaxList} {view.max_list.toLocaleString()} · {(view.memory_bytes / 2 ** 20).toFixed(1)} MiB
            {" · "}
            {t.indexLoadTime} {view.load_ms.toFixed(1)} ms · PCA {view.projection_ms.toFixed(1)} ms · seed{" "}
            {view.seed}
          </p>
          <div className="row">
            <label>
              {t.indexRotation}{" "}
              <input
                type="range"
                min={-3.14}
                max={3.14}
                step={0.05}
                value={yaw}
                onChange={(e) => setYaw(Number(e.target.value))}
              />
            </label>
            <label>
              {t.indexTilt}{" "}
              <input
                type="range"
                min={-1.57}
                max={1.57}
                step={0.05}
                value={tilt}
                onChange={(e) => setTilt(Number(e.target.value))}
              />
            </label>
            <label>
              {t.indexZoom}{" "}
              <input
                type="range"
                min={0.4}
                max={4}
                step={0.1}
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
              />
            </label>
          </div>
          <IndexPlot
            label={t.indexPca}
            points={view.points}
            selected={point}
            overlay={overlay}
            yaw={yaw}
            tilt={tilt}
            zoom={zoom}
            select={changePoint}
          />
          <div className="row">
            <label>
              {t.indexPoint}{" "}
              <input
                type="range"
                min={0}
                max={view.points.length - 1}
                value={point}
                onChange={(e) => changePoint(Number(e.target.value))}
              />
            </label>
            <span>
              ID {current[1]} · IVF {current[2]} · {t.indexListSize} {current[3]}
            </span>
            <label>
              <input
                type="checkbox"
                checked={centroid}
                disabled={phase === "searching"}
                onChange={(e) => {
                  setCentroid(e.target.checked);
                  setResult(null);
                }}
              />{" "}
              {t.indexUseCentroid}
            </label>
            <button disabled={phase !== "ready"} onClick={search} data-testid="index-search">
              {t.indexSearch}
            </button>
          </div>
          {result ? (
            <>
              <p className="muted">
                {t.indexDistances} · {result.search_ms.toFixed(2)} ms
              </p>
              <table data-testid="index-hits">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>IVF</th>
                    <th>L2²</th>
                    <th>{t.indexWeight}</th>
                  </tr>
                </thead>
                <tbody>
                  {result.hits.map(([row, id, list, distance, weight]) => (
                    <tr key={row}>
                      <td>{id}</td>
                      <td>{list}</td>
                      <td>{distance.toPrecision(6)}</td>
                      <td>{weight.toFixed(4)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="row">
                <label>
                  {t.replayIndexRatio} {ratio.toFixed(2)}{" "}
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={ratio}
                    onChange={(e) => setRatio(Number(e.target.value))}
                  />
                </label>
                <label>
                  <input type="checkbox" checked={unvoiced} onChange={(e) => setUnvoiced(e.target.checked)} />{" "}
                  {t.unvoiced}
                </label>
                {unvoiced ? (
                  <label>
                    {t.replayProtect} {protect.toFixed(2)}{" "}
                    <input
                      type="range"
                      min={0}
                      max={0.5}
                      step={0.01}
                      value={protect}
                      onChange={(e) => setProtect(Number(e.target.value))}
                    />
                  </label>
                ) : null}
              </div>
              <p className="muted">{t.indexSimulation}</p>
            </>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
