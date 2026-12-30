<div align="center">

# rvc-realtime

**A Windows app that changes your microphone voice in real time with your own RVC models**

[![Latest release](https://img.shields.io/github/v/release/tstyr/rvc-realtime?label=release)](https://github.com/tstyr/rvc-realtime/releases/latest)
[![Windows build](https://github.com/tstyr/rvc-realtime/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/tstyr/rvc-realtime/actions/workflows/build.yml)
[![MIT License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[**Download**](https://github.com/tstyr/rvc-realtime/releases/latest) · [User guide](docs/usage_en.md) · [Troubleshooting (Japanese)](docs/troubleshooting.md) · [Changelog (Japanese)](CHANGELOG.md)

[日本語](README.md) | [English](README_en.md) | [한국어](README_ko.md) | [中文](README_zh.md) | [Deutsch](README_de.md) | [Español](README_es.md) | [Français](README_fr.md) | [Italiano](README_it.md) | [Русский](README_ru.md) | [Ελληνικά](README_el.md) | [العربية](README_ar.md) | [Bahasa Melayu](README_ms.md) | [Latina](README_la.md)

</div>

A fork of [w-okada/voice-changer](https://github.com/w-okada/voice-changer) v3 (VCClient). It runs on its own engine, without Python or PyTorch,
and the download is about 12 MB. Your voice is converted on your PC and is not sent to the internet.

<p align="center">
  <img src="docs/images/app-en.png" width="760" alt="The main screen: voice models at the top, and start, stop, input, output and gain controls on the right">
</p>

## Features

- **Picks the GPU for you**: uses NVIDIA and AMD GPUs through DirectML. It also works without a GPU, and continues on the CPU if the GPU fails during a conversion.
- **Easy to tune**: five voice quality presets, a noise gate, and an option that follows the loudness of your voice. Pitch and other settings are saved per model.
- **Works from other devices**: open it in the browser of a phone or another PC and convert with that device's microphone and speakers.
- **Works with other applications**: everything the screen does is available through a REST API, and audio can be sent and received over WebSocket.
- **Helps you find audio problems**: Debug Studio shows processing time, pitch and the effect of the index, and lets you compare settings on the same recording.

## Getting started

1. Under **Assets** of the [latest release](https://github.com/tstyr/rvc-realtime/releases/latest), download `vcclient-<version>-windows-x86_64.zip` and choose "Extract All".
2. Double-click `vcclient-app.exe`. On the first start it downloads the shared models that every conversion needs (about 360 MB).
3. Press "Upload model" and add an RVC v2 `.pth` file, with its `.index` if you have one. Without a model of your own, try "Get samples".
4. Choose the microphone and speakers in "Audio settings", then press "Start".

The app is not code-signed, so SmartScreen may show a warning. Check where the file came from, then choose "More info" → "Run anyway".

To use the voice in Discord, OBS or a game you need a virtual audio device; see [Sending the voice to other applications](docs/usage_en.md#sending-the-voice-to-other-applications).
There is also an installer that adds a Start menu entry ([user guide](docs/usage_en.md#way-b-use-the-installer)).

## Requirements

| Item | What you need |
|---|---|
| OS | 64-bit Windows 10 / 11. The window needs the WebView2 runtime (included in Windows 11) |
| CPU | AVX2, FMA and F16C |
| GPU (optional) | Direct3D 12, ideally with 2 GB or more of dedicated memory. Windows build 26100 (the generation of Windows 11 24H2) or later is recommended |

Conversion has been confirmed on a Radeon RX 7600 and a GeForce GTX 1070. Automatic GPU selection and the switch to the CPU have been confirmed on the GTX 1070 only.
See [hardware support](docs/hardware-support.md) (Japanese) for details.

This fork releases Windows builds only. On macOS and Linux, use the [upstream downloads](https://github.com/w-okada/voice-changer/releases) or [build it yourself](docs/building_en.md).

### Supported models

| Item | Support |
|---|---|
| RVC version | v2 (v1 is not supported) |
| Pitch (F0) | with / without. Estimated with RMVPE |
| Sample rate | 32 kHz / 40 kHz / 48 kHz |
| Feature extractor | the official RVC `hubert_base` (ContentVec). Models trained with another one, such as a Japanese HuBERT, cannot be used |
| Index | the `.index` file RVC writes (faiss IVF Flat) |

## If something is wrong

| Symptom | Try this first |
|---|---|
| The sound breaks up | Make the chunk length longer. The processing time under "Performance" should stay below the chunk length |
| The delay is too long | Try the Low Latency preset, or make the chunk length shorter |
| An engine-like noise while you are silent | Turn on the noise gate |
| Quiet speech and word endings sound flat | Raise "Follow input loudness", starting at 0.5 |
| The GPU is not used | Set the backend to `directml` under "More options" → "Advanced settings". A GPU that cannot be used is listed with the reason |
| It does not start | Follow the steps in the message box. Logs are in `%APPDATA%\vcclient\logs` |

If that does not help, see [troubleshooting](docs/troubleshooting.md) (Japanese).

## Conversion speed

The upstream project compared v1 and v3 on the same machines and models. The chart shows the time for one conversion; shorter is faster.

![Conversion time of v1 and v3](src/docs/speed-v1-v3.en.svg)

The figures and conditions are in [conversion speed](docs/speed_en.md). This fork's own measurements cover the [RX 7600](benchmarks/rx7600-smoke.md) and the [GTX 1070](benchmarks/gtx1070-smoke.md) (Japanese).

## What this fork adds

- Automatic GPU selection, a fallback to the CPU, and a fix for DirectML failing to start on a GeForce GTX 1070
- Voice quality presets, a noise gate and loudness following
- Debug Studio
- An installer for Windows, and messages that explain why the app could not start

The [changelog](CHANGELOG.md) lists everything else, and [upstream](docs/upstream.md) names the upstream version this is based on (both in Japanese). Settings, data and the API of v2 and earlier are not compatible.

## Documentation

| For | Documents |
|---|---|
| Users | [User guide](docs/usage_en.md), [troubleshooting](docs/troubleshooting.md)\*, [model compatibility](docs/compatibility.md)\*, [Debug Studio](docs/debug-studio.md)\* |
| Integrators | [REST / WebSocket API](src/apps/vcclient-server/docs/api.md)\*, [server options](src/apps/vcclient-server/README.md)\*, [C API of the engine](src/engines/rvc/docs/core_api.md)\* |
| Developers | [Layout and building](docs/building_en.md), [development on Windows](docs/development.md)\*, [architecture](docs/architecture.md)\*, [measuring](docs/performance.md)\*, [contributing](CONTRIBUTING.md)\* |

\* In Japanese.

Please report bugs and requests under [Issues](https://github.com/tstyr/rvc-realtime/issues). For vulnerabilities, follow the [security policy](SECURITY.md).

## Before you use it

- Each voice model has terms of use set by its author. Follow them when you use the model and when you publish converted audio.
- Do not use another person's voice without their consent to impersonate them or to mislead people.

## License and credits

Released under the [MIT License](LICENSE). The licenses of the bundled software are shown under "More options" → "Licenses" and in `THIRD-PARTY-LICENSES.txt` of the download.

The engine and the application are built on [voice-changer](https://github.com/w-okada/voice-changer) by w-okada. You can support the upstream project through [Buy Me a Coffee](https://www.buymeacoffee.com/wokad).
