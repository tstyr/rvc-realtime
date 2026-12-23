# DirectML の初期化で保持する重みの寿命

グラフを DirectML の記述へ変換すると、重みを含む元のグラフのコピーを解放できます。初期化時だけ使う重みは DirectML の仕様で許されている upload ヒープから直接バインドします。初期化のフェンスが完了すると upload ヒープを解放します。推論中にも参照する固定定数は既定ヒープにコピーします。精度、グラフ構成、INDEX の条件は同じです。[IDMLBindingTable::BindInputs](https://learn.microsoft.com/en-us/windows/win32/api/directml/nf-directml-idmlbindingtable-bindinputs)、[D3D12 フェンスによるリソース管理](https://learn.microsoft.com/en-us/windows/win32/direct3d12/fence-based-resource-management)

起動中にリソースの確保が失敗した場合は、作成済みのランナー資源を解放し、バッファの用途、ヒープ、必要量、HRESULT をエラーに含めます。DXGI が返せる場合にはプロセスのローカル GPU メモリ使用量と予算を併記します。[DXGI メモリ予算](https://learn.microsoft.com/en-us/windows/desktop/api/dxgi1_4/nf-dxgi1_4-idxgiadapter3-queryvideomemoryinfo)

## GPU ベンダーによる切り替え (2026-12-24)

GeForce GTX 1070 (ドライバ 581.57、DirectML 1.15.5) では、upload ヒープを直接バインドした初期化を送信した時点で D3D12 デバイスが失われました。`GetDeviceRemovedReason` は `0x887a0001` (`DXGI_ERROR_INVALID_CALL`) です。キューを direct に変えても同じで、重みを既定ヒープへコピーしてからバインドすると成功します。仕様上は upload ヒープを使えるため、ドライバ側の制約として扱います。

一方、Radeon RX 7600 では既定ヒープへのコピーを使っていた版が `0x8007000e` で失敗し、上の変更で解消しています。そのため、経路を GPU ベンダーで分けます。

| GPU | 重みの渡し方 | 追加で必要なメモリ |
| --- | --- | --- |
| AMD | upload ヒープを直接バインド | メインメモリに重み 1 組 |
| その他 | 64 MiB の作業バッファで既定ヒープへ分割コピー | 初期化中だけ GPU メモリに重み 1 組と、メインメモリに作業バッファ |

upload ヒープを使ってデバイスを失った場合は、資源を解放して新しいデバイスを作り、既定ヒープの経路で 1 回だけやり直します。やり直しも失敗したときは、両方の原因をエラーに含めます。診断用に環境変数 `RVCN_DML_WEIGHTS` へ `upload` または `copy` を指定すると経路を固定できます。`upload` を指定したときも、失敗後のやり直しは行います。どちらの経路でも、変換に使う重みと計算は同じです。
