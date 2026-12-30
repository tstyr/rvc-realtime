# Conversion speed (compared with v1)

[日本語](speed.md) | [Back to the README](../README_en.md)

Measured by the upstream project ([w-okada/voice-changer](https://github.com/w-okada/voice-changer)). The measurements of this fork are for the [Radeon RX 7600](../benchmarks/rx7600-smoke.md) and the [GeForce GTX 1070](../benchmarks/gtx1070-smoke.md) (Japanese).

Time for one conversion (80 ms chunks, RMVPE for F0, no index). Figures are medians, with the 99th percentile in parentheses.
Both versions ran on the same machine with the same model (v2, 40 kHz, with F0). v1 is the last 1.5.3 release.

![Conversion time of v1 and v3](../src/docs/speed-v1-v3.en.svg)

| Machine | Configuration | v1 | v3 | Speed-up |
|---|---|---:|---:|---:|
| Linux: Core i9-14900KF (pinned to 4 cores) + RTX 4090 | GPU | 35.1 ms (39.8) — CUDA, fp16 | 8.2 ms (9.6) — TensorRT, fp16 | 4.3x |
| | CPU | 152.9 ms (206.8) | 43.4 ms (51.6) | 3.5x |
| Windows: Ryzen 9 7900X + Radeon RX 7900 XTX | GPU | 54.6 ms (73.8) — ONNX, DirectML | 11.2 ms (12.4) — DirectML | 4.9x |
| | CPU | 110.0 ms (159.9) — ONNX | 30.1 ms (32.1) | 3.7x |
| Mac: MacBook Air (M1) | GPU | 291.9 ms (305.6) | 42.5 ms (46.6) — Metal | 6.9x |

When the conversion time exceeds the chunk length (80 ms here), conversion cannot keep up with real time. v1 on the CPU and on the Mac
exceeds 80 ms.

- v1 ran from the distributed executables on Windows and Mac, and from source on Linux. On Windows, the v1 model was exported to ONNX
  with v1's own export function (the .pth as is runs on the CPU in 161.9 ms).
- The v1 time is the round trip of its HTTP conversion endpoint minus the round trip without conversion. The v3 time is measured by the
  server itself.
- Each condition was measured once for 30 seconds. On Linux, v3 with TensorRT fp32 takes 21.1 ms (21.8).
- Times depend on the machine, the model and the settings.

## Download size

Size of the file you download. For v1, these are the packages used in the measurement above.

| OS | v1 | v3 |
|---|---:|---:|
| Windows | 3,193 MB | 10.9 MB |
| Mac | 808 MB | 6.8 MB |
| Linux | (no package; runs from source) | 8.4 MB |

Both versions also download the shared models needed for conversion on the first start (about 360 MB for v3).
