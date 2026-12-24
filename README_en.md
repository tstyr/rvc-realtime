# Realtime Voice Changer Client (VCClient) v3

[日本語](README.md) | [English](README_en.md) | [한국어](README_ko.md) | [中文](README_zh.md) | [Deutsch](README_de.md) | [Español](README_es.md) | [Français](README_fr.md) | [Italiano](README_it.md) | [Русский](README_ru.md) | [Ελληνικά](README_el.md) | [العربية](README_ar.md) | [Bahasa Melayu](README_ms.md) | [Latina](README_la.md)

A real-time voice changer that uses AI. It runs on its own inference engine without Python or PyTorch, and
each download is about 10 MB. It works on a CPU alone, and a GPU gives lower latency.

v3 is a rewrite. It is not compatible with the settings, data or API of v2 and earlier.

## Features

- Convert your microphone in real time and send the result to speakers or a virtual audio device
- Register several voice models and switch between them (pitch and other settings are saved per model)
- Index search (moves the timbre toward the training data) and protection of unvoiced sounds
- Use it from a browser on another PC or a phone (converts with that browser's microphone and speakers)
- Control it from other applications through a REST and WebSocket API
- Download sample voice models from the screen
- 13 languages, light and dark themes

### Supported models

| Item | Support |
|---|---|
| RVC version | v2 (v1 is not supported) |
| F0 (pitch) | with / without |
| Sample rate | 32 kHz / 40 kHz / 48 kHz |
| Feature extractor | the official RVC `hubert_base` (ContentVec) |
| Pitch estimator | RMVPE |
| Index | faiss IVF Flat (the `.index` file RVC writes) |

Models trained with another feature extractor, such as a Japanese HuBERT, cannot be used.

### Platforms and backends

| OS | Backends | Requirements |
|---|---|---|
| Windows 10 / 11 (x64) | CPU, DirectML | AVX2. DirectML needs a Direct3D 12 GPU (any vendor). It also needs DirectML feature level 5.1, confirmed on Windows build 26100 and later; with an older DirectML the app runs on the CPU |
| macOS 14 or later | Metal | Apple silicon |
| Linux (x86-64) | CPU, TensorRT | AVX2, glibc 2.39 or later, ALSA. TensorRT needs an NVIDIA GPU and driver |

The window needs the WebView2 runtime on Windows (included in Windows 11) and WebKitGTK 4.1 on Linux.
Neither is needed when you start only the server and use a browser.

## Conversion speed (compared with v1)

Time for one conversion (80 ms chunks, RMVPE for F0, no index). Figures are medians, with the 99th percentile in parentheses.
Both versions ran on the same machine with the same model (v2, 40 kHz, with F0). v1 is the last 1.5.3 release.

![Conversion time of v1 and v3](src/docs/speed-v1-v3.en.svg)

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

### Download size

Size of the file you download. For v1, these are the packages used in the measurement above.

| OS | v1 | v3 |
|---|---:|---:|
| Windows | 3,193 MB | 10.9 MB |
| Mac | 808 MB | 6.8 MB |
| Linux | (no package; runs from source) | 8.4 MB |

Both versions also download the shared models needed for conversion on the first start (about 360 MB for v3).

## Usage

### 1. Download and start

This is how to get the Windows build of this fork (tstyr/rvc-realtime). Download the ZIP from the
[latest release](https://github.com/tstyr/rvc-realtime/releases/latest).

You need 64-bit Windows 10 / 11, a CPU with AVX2, FMA and F16C, and the WebView2 runtime (part of Windows 11). No administrator
rights are needed.

#### Get the ZIP

Download `vcclient-<version>-windows-x86_64.zip` under **Assets** of the [latest release](https://github.com/tstyr/rvc-realtime/releases/latest). You do not need to sign in.

To try changes that are not released yet, sign in to GitHub, open a successful run of the `main` branch under
["Windows build"](https://github.com/tstyr/rvc-realtime/actions/workflows/build.yml) and download `vcclient-windows-x86_64` under
**Artifacts**. It is kept for 7 days.

#### Way A: extract and run

1. Use "Extract All" on the downloaded ZIP. A ZIP from **Artifacts** contains `vcclient-<version>-windows-x86_64.zip`; extract that one too.
2. Double-click `vcclient-app.exe` in the extracted folder.

#### Way B: use the installer

[tools/setup/install.ps1](tools/setup/install.ps1) installs into `%LOCALAPPDATA%\Programs\rvc-realtime` and adds a Start menu
entry. Its messages are in Japanese. Get this repository (`git clone`, or "Code" → "Download ZIP") and run it from PowerShell in
that folder.

```powershell
.\tools\setup\install.ps1
```

- Without arguments it downloads the latest release, checks its SHA-256 and installs it.
  The SHA-256 comes from the same release, so it catches a damaged download, not a compromised release.
- To use a ZIP you already have, add `-ZipPath <path to the ZIP>`. The SHA-256 is then printed, not checked against anything.
- Update the same way. If an update fails, the old version stays. Quit VCClient first.
- `-InstallDir <folder>` changes the location and `-NoShortcut` skips the shortcut.
- `-Uninstall` removes the program and the shortcut. Models and settings (`%APPDATA%\vcclient`) are kept.

Windows does not run PowerShell scripts by default. If it says that running scripts is disabled or that the script is not
digitally signed, use way A.

#### Start

| Use | What to start |
|---|---|
| With a window | `vcclient-app.exe` (after the installer: "rvc-realtime" in the Start menu) |
| Server only | start `vcclient-server.exe` and open `http://127.0.0.1:18888/` in a browser |

If port 18888 is in use, the server takes the next free port; the address is printed when it starts.

The application is not code-signed. If SmartScreen shows a warning, check where the file came from, then choose "More info" →
"Run anyway".

#### If it does not start

On Windows a message box names the cause, the log folder and the next step (Ctrl+C copies its text).

| Message or symptom | What to do |
|---|---|
| The WebView2 runtime is missing | Install the "Evergreen" runtime from [Microsoft](https://developer.microsoft.com/microsoft-edge/webview2/) |
| The CPU lacks AVX2, FMA or F16C | Use a PC with such a CPU. In a virtual machine, check the CPU feature settings |
| The server stopped while starting | Read the message and `%APPDATA%\vcclient\logs` |
| The server did not answer | Start again. If it repeats, check the log and the GPU driver |
| `vcclient-server.exe` was not found | Extract the whole ZIP. Check whether security software removed the file |

See also [troubleshooting](docs/troubleshooting.md) (in Japanese).

#### Upstream version and other systems

This fork builds Windows x64 only. The downloads of the upstream project,
[w-okada/voice-changer](https://github.com/w-okada/voice-changer), are under
[Releases (upstream version)](https://github.com/w-okada/voice-changer/releases). They do not contain this fork's changes. To start
the upstream version: on macOS, open `VCClient.app` (the first time, right-click → "Open"; if it still does not open, run
`xattr -dr com.apple.quarantine VCClient.app`); on Linux, run `./vcclient-app` (server only: `./vcclient-server`).

### 2. First start

The shared models needed for conversion (HuBERT and RMVPE, about 360 MB in total) are downloaded from Hugging Face
on the first start. The progress is shown on the screen.

No voice model is included. Prepare one in either way:

- **Upload model**: register an RVC v2 `.pth` file. You can add an `.index` file and an icon image with it.
- **Get samples**: choose sample voice models to download. Each one has terms of use; read them before you use the voice.

### 3. Convert

1. Select a voice model by pressing its tile.
2. Choose the microphone and speakers in "Audio settings" of the "Input / output" card.
3. Press "Start".

| Setting | Meaning |
|---|---|
| Pitch shift | Raises or lowers the voice in semitones |
| Index ratio | How strongly the timbre moves toward the training data. 0 turns the search off |
| Protect | How strongly unvoiced sounds (consonants, breath) are kept from the search. 0.5 turns it off |
| Chunk length | The length converted at a time. Shorter means less delay and more load |
| Context length | How much preceding audio the conversion looks at. Longer is more stable and costs more |
| Follow input loudness | How closely the loudness of the converted voice follows the input (0 to 1). 0 (the default) leaves it alone. Raise it when quiet speech or fading word endings sound flat. The higher it is, the more the level of breaths and room noise also shows |
| Voice quality preset | Sets the chunk length, the context length and the natural voice processing together. Original adds nothing. Natural gives consonants and breaths no pitch and lowers the index ratio for sounds that are far from the index. Natural High Quality has more delay, Low Latency less. The values are provisional: they come from measurements and from one person listening to one recording. Compare with Original on your own voice |
| Natural voice processing | Switches each kind of processing on its own. The two marked as experimental (the joins between chunks) made the level steadier in measurements but were not preferred by ear |

Per-model settings are saved to the selected model when you change them. Conversion keeps up without dropouts
when the processing time in "Performance" stays below the chunk length.

### Using a GPU

Choose the backend in "More options" → "Advanced settings". Only the backends that the download supports are listed.

- **Windows (DirectML)** is chosen automatically on the first start. NVIDIA and AMD GPUs are supported, and Windows build
  26100 (the generation of Windows 11 24H2) or later needs no extra setup. On older Windows versions the DirectML that comes
  with the system can be too old for the GPU to be used. The CPU is chosen when no GPU can be used or the GPU has less than
  about 2 GB of dedicated memory. With several GPUs, choose one under "GPU" in the advanced settings. If you used an earlier
  version, your settings stay as they are; if the backend is still CPU, choose `directml`.
- **macOS (Metal)** needs no extra setup.
- **Linux (TensorRT)** needs the NVIDIA driver and the NVIDIA TensorRT-RTX and CUDA runtime libraries, which are
  not included in the download. Press the download button in the backend section of "Advanced settings" to get them
  from NVIDIA's distribution and store them in the data folder (about 90 MB to download, about 210 MB on disk).
  Downloading them means that you accept NVIDIA's licenses; links to the licenses are next to the button.
  Also, the Linux download does not include the TensorRT plugin (`librvcn_trt.so`). Without it, TensorRT is not listed as a
  backend. To use TensorRT, build the plugin as described in [TensorRT plugin for Linux](#tensorrt-plugin-for-linux) and put it
  in the folder of the download.

Changing a setting rebuilds the engine for the GPU, which can take a few seconds.

If the GPU stops working during a conversion, the conversion continues on the CPU and the screen shows the reason. Your
settings stay as they are; the GPU is tried again when you press "Try the GPU again" or start the next conversion. If it
keeps happening, see [Troubleshooting](docs/troubleshooting.md#gpu-の初期化または起動に失敗する) (Japanese).

### Using it from a browser on another device

Set the mode of the "Input / output" card to "Network" to convert with the microphone and speakers of the browser
that shows the screen. To open it from another device, start the server as follows and open
`https://<IP address of this PC>:18888/`.

```
vcclient-server --listen 0.0.0.0 --allow-lan --https
```

A browser needs HTTPS to use the microphone. The certificate is self-signed, so the browser shows a warning.
On a network you do not trust, add a passphrase with `--token`.

## Where data is stored

| OS | Location |
|---|---|
| Windows | `%APPDATA%\vcclient` |
| macOS | `~/Library/Application Support/vcclient` |
| Linux | `~/.local/share/vcclient` |

It holds the models, settings, shared models, GPU caches and logs. Use `--data-dir` to change the location.
"More options" → "Data management" shows the usage and can reset the data.

## Debug Studio

Open **Debug Studio** under **More options** to sample inference time, audio queues, and F0. Stop live conversion to replay a local WAV, inspect acoustic and neural features, or evaluate and listen to formant shifts. [Capture guide](docs/debug-studio.md), [formant experiments](docs/experiments/formant-optimization.md)

## API

Everything the screen does is available through the REST API, and audio can be sent and received over WebSocket.

- REST / WebSocket reference: [apps/vcclient-server/docs/api.md](src/apps/vcclient-server/docs/api.md)
- C API of the conversion engine (core API): [engines/rvc/docs/core_api.md](src/engines/rvc/docs/core_api.md)
- Server options: `vcclient-server --help`, [apps/vcclient-server/README.md](src/apps/vcclient-server/README.md)

## Layout

| Folder | Contents |
|---|---|
| `src/engines/rvc` | Inference engine (C++): CPU (AVX2 / NEON), DirectML, TensorRT, Metal |
| `src/crates/rvcn` | Rust wrapper of the engine |
| `src/apps/server-core` | Model store, settings, audio routing, conversion thread |
| `src/apps/vcclient-server` | REST + WebSocket server |
| `src/apps/gui` | Screen (TypeScript + React) and window (Tauri) |

Build instructions are in the README of each folder.

## Building

The downloads are built with the scripts in `tools/package/`. The output goes to `dist-package/`.

| OS | Script | Where to build |
|---|---|---|
| Linux (x86-64) | `tools/package/package_linux.sh` | Linux |
| Windows (x64) | `tools/package/package_windows.sh` | Linux (cross-build with llvm-mingw) |
| Windows (x64) | `tools/package/build_windows.ps1` | Windows ([steps](docs/development.md), in Japanese) |
| macOS (Apple silicon) | `tools/package/package_macos.sh` | Mac |

The tools each script needs are listed at the top of the script.

GitHub Actions (`.github/workflows/build.yml`) builds the Windows x64 ZIP on pull requests and pushes to `main`, and it can be
started manually. Pushing a tag that starts with `v`, or entering a release tag in a manual run, attaches the ZIP and
`SHA256SUMS.txt` to a draft release.

### TensorRT plugin for Linux

To use TensorRT on Linux, the plugin `librvcn_trt.so` must be in the same folder as `vcclient-server`. Building it needs NVIDIA's
SDK, so GitHub Actions does not build it. Build it as follows.

1. Prepare the following.
   - clang++ 18
   - The TensorRT for RTX 1.7.1 SDK (for CUDA 12.9). Get it from NVIDIA's developer site after accepting the license.
   - The CUDA 12.9 runtime archive (`cuda_cudart-linux-x86_64-12.9.79-archive.tar.xz`), one of the redistributable archives
     that NVIDIA publishes.
2. Build.

   ```sh
   TENSORRT_RTX_ROOT=<where TensorRT-RTX-1.7.1.116 was extracted> \
   CUDA_PATH=<where the cuda_cudart archive was extracted> \
   RVCN_TRT_RPATH=origin RVCN_TRT_BUILD_DIR=<output folder> \
     src/engines/rvc/tools/build_trt.sh librvcn_trt
   ```

3. Put `<output folder>/librvcn_trt.so` in the folder where you extracted the download (next to `vcclient-server`).

Running `tools/package/package_linux.sh` with the same `TENSORRT_RTX_ROOT` and `CUDA_PATH` produces a download that includes the
plugin (`VCCLIENT_SKIP_TRT=1` leaves the plugin out).

After the plugin is in place, get the NVIDIA libraries needed at run time from the screen, as described in
[Using a GPU](#using-a-gpu).

## License

This software is released under the MIT License ([LICENSE](LICENSE)). The licenses of the bundled software are
shown in "More options" → "Licenses" on the screen and in `THIRD-PARTY-LICENSES.txt` of the download.

Each voice model has terms of use set by its author. Follow them when you use a model and when you publish
converted audio. Do not use another person's voice without their consent to impersonate them or to mislead people.

## Support

If you would like to support development: [Buy Me a Coffee](https://www.buymeacoffee.com/wokad).
