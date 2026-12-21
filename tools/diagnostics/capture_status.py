"""Capture numeric VCClient v3 measurements from the local status API."""

import argparse
import http.client
import json
import math
import pathlib
import time


PERF_FIELDS = (
    "blocks",
    "proc_window_blocks",
    "proc_ms_p50",
    "proc_ms_p95",
    "proc_ms_p99",
    "proc_ms_max",
    "proc_ms_last",
    "index_ms_last",
    "resample_ms_last",
    "deadline_misses",
    "input_dropped_ms",
    "device_in_overruns",
    "device_out_underruns",
    "input_queue_ms",
    "output_queue_ms",
)


def read_status(connection):
    connection.request("GET", "/api/v1/status")
    with connection.getresponse() as response:
        if response.status != 200:
            raise ValueError(f"HTTP {response.status}")
        status = json.load(response)
    engine = status.get("engine") or {}
    perf = status.get("perf") or {}
    sample = {field: perf.get(field) for field in PERF_FIELDS}
    if not perf.get("blocks"):
        for field in PERF_FIELDS:
            if field.startswith("proc_ms_") or field.endswith("_ms_last"):
                sample[field] = None
    return {
        "state": status["state"],
        "revision": status.get("revision"),
        "backend": engine.get("backend"),
        "directml_description": (
            engine.get("description") if engine.get("backend") == "directml" else None
        ),
        "chunk_sec": engine.get("chunk_sec"),
        "engine_latency_sec": engine.get("latency_sec"),
        "index_loaded": engine.get("index") is not None if engine else None,
        "ws_queue_ms": (status.get("ws") or {}).get("queued_ms"),
        "perf": sample,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=28781)
    parser.add_argument("--interval", type=float, default=1.0, help="seconds between requests")
    parser.add_argument("--samples", type=int, default=120)
    parser.add_argument("--out", type=pathlib.Path, required=True)
    args = parser.parse_args()
    if not 1 <= args.port <= 65535 or args.samples < 1:
        parser.error("port must be 1–65535 and samples must be positive")
    if not math.isfinite(args.interval) or args.interval < 0.2:
        parser.error("interval must be at least 0.2 seconds")

    connection = http.client.HTTPConnection("127.0.0.1", args.port, timeout=3)
    start = time.monotonic()
    failures = 0
    try:
        with args.out.open("x", encoding="utf-8") as output:
            for index in range(args.samples):
                read_at = time.monotonic()
                try:
                    sample = read_status(connection)
                except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError) as error:
                    connection.close()
                    sample = {"error": type(error).__name__}
                    failures += 1
                sample["elapsed_sec"] = round(read_at - start, 6)
                output.write(json.dumps(sample, ensure_ascii=False, allow_nan=False) + "\n")
                output.flush()
                if index + 1 < args.samples:
                    time.sleep(max(0.0, read_at + args.interval - time.monotonic()))
    finally:
        connection.close()
    print(f"{args.samples - failures}/{args.samples} status samples captured")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
