# Layout and building

[日本語](building.md) | [Back to the README](../README_en.md)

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
| Windows (x64) | `tools/package/build_windows.ps1` | Windows ([steps](development.md), in Japanese) |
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
[Using a GPU](usage_en.md#using-a-gpu).
