import { useEffect, useRef, useState } from "react";
import { useStore } from "../../../store";
import { saveBlob } from "../export";
import { debugText } from "../strings";
import { blindResult, drawOrder, type BlindAnswer } from "./blindTrial";
import { alignedReplayWave, matchedVolumes, type ReplayWave } from "./replayWave";

interface Prepared {
  urls: [string, string];
  volumes: [number, number];
}

/** 2 つの試行を X と Y に無作為に割り当て、音量をそろえて聴き比べる。割り当ては結果を開くまで表示しない。 */
export default function BlindTest({
  baseline,
  comparison,
}: {
  baseline: ReplayWave & { id: number };
  comparison: ReplayWave & { id: number };
}) {
  const t = debugText(useStore((s) => s.lang));
  const players = useRef<[HTMLAudioElement | null, HTMLAudioElement | null]>([null, null]);
  const [prepared, setPrepared] = useState<Prepared | null | undefined>(undefined);
  const [first, setFirst] = useState(drawOrder);
  const [heard, setHeard] = useState({ x: false, y: false });
  const [playing, setPlaying] = useState<"x" | "y" | null>(null);
  const [answers, setAnswers] = useState<BlindAnswer[]>([]);
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    let current = true;
    let urls: string[] = [];
    void Promise.all([
      matchedVolumes(baseline, comparison),
      alignedReplayWave(baseline),
      alignedReplayWave(comparison),
    ]).then(
      ([volumes, a, b]) => {
        if (!current) return;
        if (!volumes) {
          setPrepared(null);
          return;
        }
        const pair: [string, string] = [URL.createObjectURL(a), URL.createObjectURL(b)];
        urls = pair;
        setPrepared({ urls: pair, volumes });
      },
      () => {
        if (current) setPrepared(null);
      },
    );
    return () => {
      current = false;
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [baseline, comparison]);

  const stop = () => {
    for (const player of players.current) player?.pause();
    setPlaying(null);
  };
  const play = (side: "x" | "y") => {
    if (!prepared) return;
    if (playing === side) {
      stop();
      return;
    }
    const index = side === "x" ? first : 1 - first;
    const next = players.current[index as 0 | 1];
    const other = players.current[(1 - index) as 0 | 1];
    if (!next || !other) return;
    other.pause();
    // 聴き比べやすいように、切り替えても同じ位置から続ける
    next.currentTime = playing && !other.ended ? other.currentTime : 0;
    next.volume = prepared.volumes[index as 0 | 1];
    setHeard((current) => ({ ...current, [side]: true }));
    void next.play().then(
      () => setPlaying(side),
      () => setPlaying(null),
    );
  };
  const answer = (choice: BlindAnswer["choice"]) => {
    stop();
    setAnswers((current) => [...current, { first, choice }]);
    setFirst(drawOrder());
    setHeard({ x: false, y: false });
  };
  const result = blindResult(answers);
  const save = () =>
    saveBlob(
      new Blob(
        [
          JSON.stringify(
            {
              schema_version: 1,
              kind: "replay_blind_test",
              level_matched: true,
              baseline: baseline.manifest,
              comparison: comparison.manifest,
              answers: answers.map(({ first, choice }) => ({
                x: first === 0 ? "baseline" : "comparison",
                choice,
              })),
              result,
            },
            null,
            2,
          ),
        ],
        { type: "application/json" },
      ),
      "rvc-blind-test.json",
    );

  if (prepared === undefined) return <p role="status">{t.analyzing}</p>;
  if (prepared === null) return <p role="status">{t.replayPairNoLevel}</p>;
  return (
    <section className="stack" data-testid="blind-test">
      <p className="muted">{t.blindGuide}</p>
      {prepared.urls.map((url, i) => (
        <audio
          key={url}
          src={url}
          preload="auto"
          ref={(element) => {
            players.current[i as 0 | 1] = element;
          }}
          onEnded={() => setPlaying(null)}
        />
      ))}
      {revealed ? (
        <>
          <div className="debug-table-scroll">
            <table data-testid="blind-result">
              <tbody>
                <tr>
                  <th scope="row">{t.blindTrials}</th>
                  <td>{result.trials}</td>
                </tr>
                <tr>
                  <th scope="row">{`${t.blindBaseline} (${t.replayTake} ${baseline.id})`}</th>
                  <td>{result.baseline}</td>
                </tr>
                <tr>
                  <th scope="row">{`${t.blindComparison} (${t.replayTake} ${comparison.id})`}</th>
                  <td>{result.comparison}</td>
                </tr>
                <tr>
                  <th scope="row">{t.blindSame}</th>
                  <td>{result.same}</td>
                </tr>
                <tr>
                  <th scope="row">{t.blindChance}</th>
                  <td>{result.chance === null ? t.none : `${(100 * result.chance).toFixed(1)}%`}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="muted">{t.blindLimits}</p>
          <div className="row">
            <button onClick={save}>{t.saveJson}</button>
            <button
              onClick={() => {
                setAnswers([]);
                setRevealed(false);
              }}
            >
              {t.blindRestart}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="row">
            {(["x", "y"] as const).map((side) => (
              <button
                key={side}
                data-active={playing === side}
                aria-pressed={playing === side}
                data-testid={`blind-play-${side}`}
                onClick={() => play(side)}
              >
                {playing === side ? t.pauseAudio : t.playAudio} {side.toUpperCase()}
              </button>
            ))}
            <span className="muted" role="status" data-testid="blind-count">
              {t.blindTrials} {answers.length}
            </span>
          </div>
          <div className="row">
            <button data-testid="blind-choose-x" disabled={!heard.x || !heard.y} onClick={() => answer("x")}>
              {t.blindChooseX}
            </button>
            <button data-testid="blind-choose-y" disabled={!heard.x || !heard.y} onClick={() => answer("y")}>
              {t.blindChooseY}
            </button>
            <button
              data-testid="blind-choose-same"
              disabled={!heard.x || !heard.y}
              onClick={() => answer("same")}
            >
              {t.blindChooseSame}
            </button>
            <button
              data-testid="blind-reveal"
              disabled={!answers.length}
              onClick={() => {
                stop();
                setRevealed(true);
              }}
            >
              {t.blindReveal}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
