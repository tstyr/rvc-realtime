# DirectML の初期化で保持する重みの寿命

グラフを DirectML の記述へ変換すると、重みを含む元のグラフのコピーを解放できます。初期化時だけ使う重みは DirectML の仕様で許されている upload ヒープから直接バインドします。初期化のフェンスが完了すると upload ヒープを解放します。推論中にも参照する固定定数は既定ヒープにコピーします。精度、グラフ構成、INDEX の条件は同じです。[IDMLBindingTable::BindInputs](https://learn.microsoft.com/en-us/windows/win32/api/directml/nf-directml-idmlbindingtable-bindinputs)、[D3D12 フェンスによるリソース管理](https://learn.microsoft.com/en-us/windows/win32/direct3d12/fence-based-resource-management)

起動中にリソースの確保が失敗した場合は、作成済みのランナー資源を解放し、バッファの用途、ヒープ、必要量、HRESULT をエラーに含めます。DXGI が返せる場合にはプロセスのローカル GPU メモリ使用量と予算を併記します。[DXGI メモリ予算](https://learn.microsoft.com/en-us/windows/desktop/api/dxgi1_4/nf-dxgi1_4-idxgiadapter3-queryvideomemoryinfo)
