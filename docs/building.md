# 構成とビルド

[English](building_en.md) | [README に戻る](../README.md)

## 構成

| フォルダ | 内容 |
|---|---|
| `src/engines/rvc` | 推論エンジン (C++)。CPU (AVX2 / NEON)、DirectML、TensorRT、Metal |
| `src/crates/rvcn` | エンジンの Rust ラッパー |
| `src/apps/server-core` | モデル管理、設定、音声の経路、変換スレッド |
| `src/apps/vcclient-server` | REST + WebSocket のサーバ |
| `src/apps/gui` | 画面 (TypeScript + React) と、ウィンドウ (Tauri) |

ビルドの手順は、各フォルダの README にあります。

## ビルド

配布物は `tools/package/` のスクリプトで作ります。出力先は `dist-package/` です。

| OS | スクリプト | 作る場所 |
|---|---|---|
| Linux (x86-64) | `tools/package/package_linux.sh` | Linux |
| Windows (x64) | `tools/package/package_windows.sh` | Linux (llvm-mingw でクロスビルド) |
| Windows (x64) | `tools/package/build_windows.ps1` | Windows ([手順](development.md)) |
| macOS (Apple シリコン) | `tools/package/package_macos.sh` | Mac |

必要な道具は、各スクリプトの先頭に書いてあります。

GitHub Actions の **Windows build** は、PR と `main` への push で Windows x64 の ZIP を作ります。手動で起動した場合も、実行結果の **Artifacts** から ZIP を取得できます。`v` で始まるタグを push するか、手動起動時に `release_tag` を指定すると、ZIP を下書きのリリースに載せます。

### Linux の TensorRT 用プラグイン

Linux で TensorRT を使うには、プラグイン `librvcn_trt.so` が `vcclient-server` と同じフォルダに必要です。ビルドに NVIDIA の SDK が
要るので、GitHub Actions では作っていません。次の手順で作ります。

1. 次のものを用意します。
   - clang++ 18
   - TensorRT for RTX 1.7.1 の SDK (CUDA 12.9 用)。NVIDIA の開発者向けサイトから、ライセンスに同意して取得します。
   - CUDA 12.9 のランタイムのアーカイブ (`cuda_cudart-linux-x86_64-12.9.79-archive.tar.xz`)。NVIDIA が公開している
     再配布用のアーカイブです。
2. ビルドします。

   ```sh
   TENSORRT_RTX_ROOT=<TensorRT-RTX-1.7.1.116 を展開した場所> \
   CUDA_PATH=<cuda_cudart のアーカイブを展開した場所> \
   RVCN_TRT_RPATH=origin RVCN_TRT_BUILD_DIR=<出力先> \
     src/engines/rvc/tools/build_trt.sh librvcn_trt
   ```

3. `<出力先>/librvcn_trt.so` を、配布物を展開したフォルダ (`vcclient-server` の隣) に置きます。

`tools/package/package_linux.sh` に同じ `TENSORRT_RTX_ROOT` と `CUDA_PATH` を付けて動かすと、プラグインを含んだ配布物ができます
(`VCCLIENT_SKIP_TRT=1` を付けると、プラグインなしになります)。

プラグインを置いたあと、実行時に要る NVIDIA のライブラリは、[GPU を使う](usage.md#gpu-を使う) のとおりに画面から取得します。
