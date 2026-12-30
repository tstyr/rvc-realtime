# Usage

[日本語](usage.md) | [Back to the README](../README_en.md)

[1. Download and start](#1-download-and-start) / [2. First start](#2-first-start) / [3. Convert](#3-convert) / [Tuning the voice](#tuning-the-voice) / [Sending the voice to other applications](#sending-the-voice-to-other-applications) / [Using a GPU](#using-a-gpu) / [Using it from a browser on another device](#using-it-from-a-browser-on-another-device) / [Where data is stored](#where-data-is-stored)

## 1. Download and start

This is how to get the Windows build of this fork (tstyr/rvc-realtime). Download the ZIP from the
[latest release](https://github.com/tstyr/rvc-realtime/releases/latest).

You need 64-bit Windows 10 / 11, a CPU with AVX2, FMA and F16C, and the WebView2 runtime (part of Windows 11). No administrator
rights are needed.

### Get the ZIP

Download `vcclient-<version>-windows-x86_64.zip` under **Assets** of the [latest release](https://github.com/tstyr/rvc-realtime/releases/latest). You do not need to sign in.

To try changes that are not released yet, sign in to GitHub, open a successful run of the `main` branch under
["Windows build"](https://github.com/tstyr/rvc-realtime/actions/workflows/build.yml) and download `vcclient-windows-x86_64` under
**Artifacts**. It is kept for 7 days.

### Way A: extract and run

1. Use "Extract All" on the downloaded ZIP. A ZIP from **Artifacts** contains `vcclient-<version>-windows-x86_64.zip`; extract that one too.
2. Double-click `vcclient-app.exe` in the extracted folder.

### Way B: use the installer

[tools/setup/install.ps1](../tools/setup/install.ps1) installs into `%LOCALAPPDATA%\Programs\rvc-realtime` and adds a Start menu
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

### Start

| Use | What to start |
|---|---|
| With a window | `vcclient-app.exe` (after the installer: "rvc-realtime" in the Start menu) |
| Server only | start `vcclient-server.exe` and open `http://127.0.0.1:18888/` in a browser |

If port 18888 is in use, the server takes the next free port; the address is printed when it starts.

The application is not code-signed. If SmartScreen shows a warning, check where the file came from, then choose "More info" →
"Run anyway".

### If it does not start

On Windows a message box names the cause, the log folder and the next step (Ctrl+C copies its text).

| Message or symptom | What to do |
|---|---|
| The WebView2 runtime is missing | Install the "Evergreen" runtime from [Microsoft](https://developer.microsoft.com/microsoft-edge/webview2/) |
| The CPU lacks AVX2, FMA or F16C | Use a PC with such a CPU. In a virtual machine, check the CPU feature settings |
| The server stopped while starting | Read the message and `%APPDATA%\vcclient\logs` |
| The server did not answer | Start again. If it repeats, check the log and the GPU driver |
| `vcclient-server.exe` was not found | Extract the whole ZIP. Check whether security software removed the file |

See also [troubleshooting](troubleshooting.md) (in Japanese).

### Upstream version and other systems

This fork builds Windows x64 only. The downloads of the upstream project,
[w-okada/voice-changer](https://github.com/w-okada/voice-changer), are under
[Releases (upstream version)](https://github.com/w-okada/voice-changer/releases). They do not contain this fork's changes. To start
the upstream version: on macOS, open `VCClient.app` (the first time, right-click → "Open"; if it still does not open, run
`xattr -dr com.apple.quarantine VCClient.app`); on Linux, run `./vcclient-app` (server only: `./vcclient-server`).

## 2. First start

The shared models needed for conversion (HuBERT and RMVPE, about 360 MB in total) are downloaded from Hugging Face
on the first start. The progress is shown on the screen.

No voice model is included. Prepare one in either way:

- **Upload model**: register an RVC v2 `.pth` file. You can add an `.index` file and an icon image with it.
- **Get samples**: choose sample voice models to download. Each one has terms of use; read them before you use the voice.

## 3. Convert

1. Select a voice model by pressing its tile.
2. Choose the microphone and speakers in "Audio settings" of the "Input / output" card.
3. Press "Start".

Conversion keeps up without dropouts when the processing time in "Performance" stays below the chunk length.

## Tuning the voice

Settings are saved to the selected model when you change them.

| Setting | Meaning |
|---|---|
| Pitch shift | Raises or lowers the voice in semitones |
| Index ratio | How strongly the timbre moves toward the training data. 0 turns the search off |
| Protect | How strongly unvoiced sounds (consonants, breath) are kept from the search. 0.5 turns it off |
| Chunk length | The length converted at a time. Shorter means less delay and more load |
| Context length | How much preceding audio the conversion looks at. Longer is more stable and costs more |
| Follow input loudness | How closely the loudness of the converted voice follows the input (0 to 1). 0 (the default) leaves it alone. Raise it when quiet speech or fading word endings sound flat. The higher it is, the more the level of breaths and room noise also shows |
| Voice quality preset | Sets the chunk length, the context length and the natural voice processing together (table below) |
| Natural voice processing | Switches each kind of processing on its own. The two marked as experimental (the joins between chunks) made the level steadier in measurements but were not preferred by ear |
| Noise gate | Keeps the noise between words from being converted into an engine-like sound. It is in the "Gains" card and applies to all models |

### Voice quality presets

| Preset | Chunk | Context | Natural voice processing | Good for |
|---|---:|---:|---|---|
| Original | 80 ms | 400 ms | off | The default, and the reference when you compare |
| Natural | 80 ms | 400 ms | on | Everyday speech |
| Natural High Quality | 160 ms | 1000 ms | on | Recording and streaming, where more delay is acceptable |
| Low Latency | 60 ms | 400 ms | on | Calls and games, where delay matters |
| Singing | 80 ms | 800 ms | on | Singing |

The natural voice processing gives consonants and breaths no pitch and lowers the index ratio for sounds that are far from the
index. The values are provisional: they come from measurements and from one person listening to one recording. Compare with
Original on your own voice.

## Sending the voice to other applications

To use the converted voice in Discord, OBS or a game, install a virtual audio device (on Windows, for example
[VB-CABLE](https://vb-audio.com/Cable/)).

1. In "Audio settings", choose the entrance of the virtual device as the output (`CABLE Input` for VB-CABLE).
2. In the other application, choose its exit (`CABLE Output`) as the microphone.
3. To hear yourself, choose your headphones as the monitor in "Audio settings".

## Using a GPU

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
  backend. To use TensorRT, build the plugin as described in [TensorRT plugin for Linux](building_en.md#tensorrt-plugin-for-linux) and put it
  in the folder of the download.

Changing a setting rebuilds the engine for the GPU, which can take a few seconds.

If the GPU stops working during a conversion, the conversion continues on the CPU and the screen shows the reason. Your
settings stay as they are; the GPU is tried again when you press "Try the GPU again" or start the next conversion. If it
keeps happening, see [Troubleshooting](troubleshooting.md#gpu-の初期化または起動に失敗する) (Japanese).

## Using it from a browser on another device

Set the mode of the "Input / output" card to "Network" to convert with the microphone and speakers of the browser
that shows the screen. To open it from another device, start the server as follows and open
`https://<IP address of this PC>:18888/`.

```
vcclient-server --listen 0.0.0.0 --allow-lan --https
```

A browser needs HTTPS to use the microphone. The certificate is self-signed, so the browser shows a warning.
On a network you do not trust, add a passphrase with `--token` and open `https://<IP address>:18888/?token=<passphrase>`.
Without a passphrase, the server answers only when it is opened by IP address or by the name of this PC.

## Where data is stored

| OS | Location |
|---|---|
| Windows | `%APPDATA%\vcclient` |
| macOS | `~/Library/Application Support/vcclient` |
| Linux | `~/.local/share/vcclient` |

It holds the models, settings, shared models, GPU caches and logs. Use `--data-dir` to change the location.
"More options" → "Data management" shows the usage and can reset the data.
