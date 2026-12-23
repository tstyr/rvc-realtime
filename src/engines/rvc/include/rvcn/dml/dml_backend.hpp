// rvc-native: DirectML backend for dml::Graph (ir.hpp).  Windows only.
// DirectML is used as a library of tensor operators only: every node of the graph becomes one
// IDMLOperator (IDMLDevice::CreateOperator), the whole graph is compiled once
// (IDMLDevice1::CompileGraph) and then run as
//   upload inputs -> one RecordDispatch -> read the output back.
// No ONNX, no ONNX Runtime.  Clean-room; written against DirectML.h (microsoft/DirectX-Headers, MIT).
#pragma once
#include <immintrin.h>
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>
#include "dml_api.hpp"
#include "ir.hpp"

namespace rvcn::dml {

// The GPU, its driver or DirectML failed, as opposed to a problem with the files or the settings (which the CPU backend
// would have as well).  The C API reports it as RVCN_ERR_GPU.
struct GpuError : std::runtime_error {
  using std::runtime_error::runtime_error;
};
// The GPU stopped accepting work from this device.  The device object is useless afterwards; a new one has to be made.
struct DeviceRemoved : GpuError {
  using GpuError::GpuError;
};
// What a lost device means, or nullptr for any other code.
inline const char* loss_reason(HRESULT hr) {
  return hr == DXGI_ERROR_DEVICE_HUNG ? "the GPU stopped responding" :
         hr == DXGI_ERROR_DEVICE_RESET ? "the GPU was reset" :
         hr == DXGI_ERROR_DRIVER_INTERNAL_ERROR ? "the graphics driver failed" :
         hr == DXGI_ERROR_DEVICE_REMOVED ? "the GPU was removed or its driver was updated" : nullptr;
}
inline void chk(HRESULT hr, const char* what) {
  if (FAILED(hr)) {
    const char* lost = loss_reason(hr);
    char b[256];
    std::snprintf(b, sizeof b, "%s failed%s%s (HRESULT 0x%08lx)", what,
                  lost ? ": GPU device lost: " : hr == E_OUTOFMEMORY ? ": out of memory" : "", lost ? lost : "",
                  static_cast<unsigned long>(hr));
    throw GpuError(b);
  }
}
template <class T>
void release(T*& p) {
  if (p) p->Release();
  p = nullptr;
}
struct ReleaseCom {
  template <class T>
  void operator()(T* ptr) const { ptr->Release(); }
};
template <class T>
using ComOwner = std::unique_ptr<T, ReleaseCom>;
inline double qpc_ms() {
  static LARGE_INTEGER f = [] { LARGE_INTEGER x; QueryPerformanceFrequency(&x); return x; }();
  LARGE_INTEGER c;
  QueryPerformanceCounter(&c);
  return double(c.QuadPart) * 1000.0 / double(f.QuadPart);
}

// IDMLDispatchable::GetBindingProperties returns a struct by value.  With the MSVC ABI the hidden
// return pointer follows `this`; GCC-style member calls order it differently, so call the vtable
// slot through an explicit C signature (same remedy as mingw's WIDL_EXPLICIT_AGGREGATE_RETURNS).
// Slot: IUnknown 3 + IDMLObject 4 + IDMLDeviceChild 1 = index 8.
inline DML_BINDING_PROPERTIES binding_properties(IDMLDispatchable* d) {
  using Fn = DML_BINDING_PROPERTIES* (STDMETHODCALLTYPE*)(IDMLDispatchable*, DML_BINDING_PROPERTIES*);
  void** vtbl = *reinterpret_cast<void***>(d);
  DML_BINDING_PROPERTIES r{};
  reinterpret_cast<Fn>(vtbl[8])(d, &r);
  return r;
}

// ------------------------------------------------------------------------------------------------
// Adapters and DirectML.dll: shared by Device and by the probe of the C API, so that both mean the same GPU
// ------------------------------------------------------------------------------------------------
struct Adapter {
  ComOwner<IDXGIAdapter1> dxgi;
  DXGI_ADAPTER_DESC1 desc{};
  std::string name;
  bool d3d12() const {  // asks the driver only; no device is left behind
    return SUCCEEDED(D3D12CreateDevice(dxgi.get(), D3D_FEATURE_LEVEL_11_0, __uuidof(ID3D12Device), nullptr));
  }
  ComOwner<ID3D12Device> create_device() const {
    ID3D12Device* raw = nullptr;
    const HRESULT hr = D3D12CreateDevice(dxgi.get(), D3D_FEATURE_LEVEL_11_0, IID_PPV_ARGS(&raw));
    if (SUCCEEDED(hr)) return ComOwner<ID3D12Device>(raw);
    const char* lost = loss_reason(hr);
    char b[400];
    std::snprintf(b, sizeof b, "%s: %s%s (HRESULT 0x%08lx)", name.c_str(), lost ? "GPU device lost: " : "",
                  lost ? lost : hr == E_OUTOFMEMORY ? "out of memory" : "the graphics driver does not provide Direct3D 12",
                  static_cast<unsigned long>(hr));
    throw GpuError(b);
  }
  bool same_card(const Adapter& o) const {
    return !std::wcscmp(desc.Description, o.desc.Description) && desc.VendorId == o.desc.VendorId && desc.DeviceId == o.desc.DeviceId &&
           desc.SubSysId == o.desc.SubSysId && desc.Revision == o.desc.Revision;
  }
  // A display that is not driven by the GPU itself (Remote Desktop, virtual displays) appears in DXGI as one more adapter
  // with the name of the GPU that renders for it.  Only the kernel's adapter type tells the two apart.
  bool indirect_display() const {
    struct { LUID luid; UINT handle; } open{desc.AdapterLuid, 0};
    struct { UINT handle; int type; void* data; UINT size; } query{};
    UINT type = 0;  // D3DKMT_ADAPTERTYPE: bit 0 = can render, bit 6 = indirect display
    const HMODULE gdi = LoadLibraryA("gdi32.dll");  // part of every Windows process; not declared in the SDK headers
    const auto call = [gdi](const char* fn, void* arg) {
      auto* p = gdi ? reinterpret_cast<LONG(WINAPI*)(void*)>(reinterpret_cast<void*>(GetProcAddress(gdi, fn))) : nullptr;
      return p && p(arg) >= 0;
    };
    if (!call("D3DKMTOpenAdapterFromLuid", &open)) return false;
    query = {open.handle, 15 /* KMTQAITYPE_ADAPTERTYPE */, &type, UINT(sizeof type)};
    const bool known = call("D3DKMTQueryAdapterInfo", &query);
    call("D3DKMTCloseAdapter", &open.handle);
    return known && (type & 0x41) == 0x40;
  }
};
// Hardware adapters.  Without `ranked`: the regular DXGI order, which is what a device index counts.
// With it: ordered by Windows' high-performance preference.
inline std::vector<Adapter> hardware_adapters(IDXGIFactory1* factory, IDXGIFactory6* ranked = nullptr) {
  std::vector<Adapter> found;
  for (UINT i = 0;; ++i) {
    IDXGIAdapter1* raw = nullptr;
    const HRESULT hr = ranked ? ranked->EnumAdapterByGpuPreference(i, DXGI_GPU_PREFERENCE_HIGH_PERFORMANCE, IID_PPV_ARGS(&raw))
                              : factory->EnumAdapters1(i, &raw);
    if (FAILED(hr)) return found;
    Adapter a;
    a.dxgi.reset(raw);
    if (FAILED(raw->GetDesc1(&a.desc)) || (a.desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE)) continue;
    char name[256] = {};
    WideCharToMultiByte(CP_UTF8, 0, a.desc.Description, -1, name, sizeof name, nullptr, nullptr);
    a.name = name;
    found.push_back(std::move(a));
  }
}
// Order in which the automatic choice tries the adapters; it takes the first one with Direct3D 12.
inline std::vector<Adapter> automatic_order(IDXGIFactory1* factory) {
  IDXGIFactory6* raw = nullptr;
  factory->QueryInterface(IID_PPV_ARGS(&raw));
  ComOwner<IDXGIFactory6> ranked(raw);
  std::vector<Adapter> order;
  if (ranked) order = hardware_adapters(factory, ranked.get());
  for (auto& a : hardware_adapters(factory)) order.push_back(std::move(a));
  return order;
}
// name : substring of the DXGI adapter description (e.g. "Radeon")
// index: >= 0: position in hardware_adapters().  With neither selector: the automatic choice.
inline Adapter pick_adapter(IDXGIFactory1* factory, const std::string& name, int index) {
  if (index >= 0) {
    auto all = hardware_adapters(factory);
    if (size_t(index) < all.size()) return std::move(all[size_t(index)]);
    throw GpuError("no GPU with number " + std::to_string(index) + " (GPUs found: " + std::to_string(all.size()) + ")");
  }
  if (!name.empty()) {
    for (auto& a : hardware_adapters(factory))
      if (a.name.find(name) != std::string::npos) return std::move(a);
    throw GpuError("no DXGI adapter matches '" + name + "'");
  }
  for (auto& a : automatic_order(factory))
    if (a.d3d12()) return std::move(a);
  throw GpuError("no GPU that supports Direct3D 12 was found");
}
inline ComOwner<IDXGIFactory1> dxgi_factory() {
  IDXGIFactory1* raw = nullptr;
  chk(CreateDXGIFactory1(IID_PPV_ARGS(&raw)), "CreateDXGIFactory1");
  return ComOwner<IDXGIFactory1>(raw);
}

// HuBERT needs DML_OPERATOR_ACTIVATION_GELU, which came with feature level 5.1 (DirectML 1.9); everything else is older.
// The level is mostly a matter of the DLL: Windows 11 22H2 came with 5.0.
[[noreturn]] inline void directml_too_old(const std::string& found) {
  throw GpuError("the installed DirectML.dll is too old: " + found + ", but feature level 5.1 is needed (Windows build 26100 has it)");
}
inline void require_feature_level(unsigned level) {
  if (level == 0 || level >= DML_FEATURE_LEVEL_5_1) return;
  directml_too_old("feature level " + std::to_string(level >> 12) + "." + std::to_string((level >> 8) & 15));
}

struct DirectMl {
  HMODULE module = nullptr;
  HRESULT(WINAPI* create)(ID3D12Device*, DML_CREATE_DEVICE_FLAGS, DML_FEATURE_LEVEL, REFIID, void**) = nullptr;
  DirectMl() {
    char file[MAX_PATH] = "DirectML.dll";
#ifdef RVCN_TEST_HOOKS
    GetEnvironmentVariableA("RVCN_TEST_DIRECTML_DLL", file, sizeof file);
#endif
    module = LoadLibraryA(file);
    if (!module) throw GpuError("DirectML.dll was not found; it is part of Windows 10 (version 1903) and later");
    create = reinterpret_cast<decltype(create)>(reinterpret_cast<void*>(GetProcAddress(module, "DMLCreateDevice1")));
    if (!create) directml_too_old("DMLCreateDevice1 is missing");
  }
  ComOwner<IDMLDevice1> device(ID3D12Device* d3d) const {
    IDMLDevice1* raw = nullptr;
    const HRESULT hr = create(d3d, DML_CREATE_DEVICE_FLAG_NONE, DML_FEATURE_LEVEL_2_1, IID_PPV_ARGS(&raw));
    if (hr == DXGI_ERROR_UNSUPPORTED || hr == E_NOINTERFACE) directml_too_old("below feature level 2.1");
    chk(hr, "DMLCreateDevice1");
    return ComOwner<IDMLDevice1>(raw);
  }
};
// The highest feature level of this DirectML on this GPU (0: it could not be asked).
inline unsigned max_feature_level(IDMLDevice* dml) {
#ifdef RVCN_TEST_HOOKS
  char forced[16] = {};
  if (GetEnvironmentVariableA("RVCN_TEST_FEATURE_LEVEL", forced, sizeof forced)) return unsigned(std::strtoul(forced, nullptr, 16));
#endif
  DML_FEATURE_LEVEL req[] = {DML_FEATURE_LEVEL_2_1, DML_FEATURE_LEVEL_3_0, DML_FEATURE_LEVEL_3_1, DML_FEATURE_LEVEL_4_0,
                             DML_FEATURE_LEVEL_4_1, DML_FEATURE_LEVEL_5_0, DML_FEATURE_LEVEL_5_1, DML_FEATURE_LEVEL_5_2,
                             DML_FEATURE_LEVEL_6_0, DML_FEATURE_LEVEL_6_1, DML_FEATURE_LEVEL_6_2, DML_FEATURE_LEVEL_6_3,
                             DML_FEATURE_LEVEL_6_4};
  DML_FEATURE_QUERY_FEATURE_LEVELS q{UINT(sizeof(req) / sizeof(req[0])), req};
  DML_FEATURE_DATA_FEATURE_LEVELS fl{};
  return SUCCEEDED(dml->CheckFeatureSupport(DML_FEATURE_FEATURE_LEVELS, sizeof(q), &q, sizeof(fl), &fl))
             ? unsigned(fl.MaxSupportedFeatureLevel) : 0;
}

// ------------------------------------------------------------------------------------------------
// D3D12 + DirectML device on one adapter
// ------------------------------------------------------------------------------------------------
struct Device {
  ID3D12Device* d3d = nullptr;
  ID3D12CommandQueue* queue = nullptr;
  ID3D12CommandAllocator* alloc = nullptr;
  ID3D12GraphicsCommandList* list = nullptr;
  ID3D12Fence* fence = nullptr;
  HANDLE event = nullptr;
  UINT64 fence_value = 0;
  IDMLDevice1* dml = nullptr;
  IDMLCommandRecorder* recorder = nullptr;
  std::string adapter_name, dll_path;
  unsigned max_feature_level = 0, vendor_id = 0;
  // How the weights reach DirectML's persistent resource (docs/adr/directml-initialization-memory.md):
  //   true : the initializer reads them from an UPLOAD heap (no second copy in video memory)
  //   false: they are copied to a DEFAULT heap first, through a small staging buffer
  bool weights_from_upload = false;
  static constexpr unsigned kVendorAmd = 0x1002;
  double dedicated_mib = 0;
  IDXGIAdapter3* adapter3 = nullptr;

  // video memory currently used by this process on the adapter (local segment group), MiB; < 0 if unavailable
  double video_mem_mib() const {
    DXGI_QUERY_VIDEO_MEMORY_INFO mi{};
    if (!adapter3 || FAILED(adapter3->QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &mi))) return -1.0;
    return double(mi.CurrentUsage) / 1048576.0;
  }

  // adapter / index: see pick_adapter
  explicit Device(const std::string& adapter, int index = -1) : Device() {
    const DirectMl directml;
    char path[MAX_PATH] = {};
    GetModuleFileNameA(directml.module, path, MAX_PATH);
    dll_path = path;
    const auto factory = dxgi_factory();
    const Adapter pick = pick_adapter(factory.get(), adapter, index);
    adapter_name = pick.name;
    dedicated_mib = double(pick.desc.DedicatedVideoMemory) / 1048576.0;
    vendor_id = pick.desc.VendorId;
    weights_from_upload = vendor_id == kVendorAmd;
    if (const char* mode = std::getenv("RVCN_DML_WEIGHTS")) {  // diagnosis: "upload" or "copy"
      if (!std::strcmp(mode, "upload")) weights_from_upload = true;
      else if (!std::strcmp(mode, "copy")) weights_from_upload = false;
      else if (*mode) std::fprintf(stderr, "[rvcn] RVCN_DML_WEIGHTS=%s ignored (use upload or copy)\n", mode);
    }
    d3d = pick.create_device().release();
    pick.dxgi->QueryInterface(IID_PPV_ARGS(&adapter3));
    D3D12_COMMAND_QUEUE_DESC qd{};
    // DirectML dispatches can use a compute queue, letting drivers schedule them apart from rendering.
    qd.Type = queue_type_;
    if (FAILED(d3d->CreateCommandQueue(&qd, IID_PPV_ARGS(&queue)))) {
      queue_type_ = qd.Type = D3D12_COMMAND_LIST_TYPE_DIRECT;
      chk(d3d->CreateCommandQueue(&qd, IID_PPV_ARGS(&queue)), "CreateCommandQueue");
    }
    chk(d3d->CreateCommandAllocator(queue_type_, IID_PPV_ARGS(&alloc)), "CreateCommandAllocator");
    slot_alloc_[0] = alloc;
    chk(d3d->CreateCommandList(0, queue_type_, alloc, nullptr, IID_PPV_ARGS(&list)),
        "CreateCommandList");
    slot_list_[0] = list;
    chk(d3d->CreateFence(0, D3D12_FENCE_FLAG_NONE, IID_PPV_ARGS(&fence)), "CreateFence");
    event = CreateEventA(nullptr, FALSE, FALSE, nullptr);
    dml = directml.device(d3d).release();
    chk(dml->CreateCommandRecorder(IID_PPV_ARGS(&recorder)), "CreateCommandRecorder");
    max_feature_level = dml::max_feature_level(dml);
    require_feature_level(max_feature_level);
  }
  Device(const Device&) = delete;
  Device& operator=(const Device&) = delete;
  ~Device() {
    release(adapter3);
    release(recorder);
    release(dml);
    if (event) CloseHandle(event);
    release(fence);
    for (int i = 0; i < kSlots; ++i) {
      release(slot_list_[i]);
      release(slot_alloc_[i]);
    }
    release(queue);
    release(d3d);
  }

  // Throws DeviceRemoved, naming the reason, if the GPU dropped this device.  D3D12 reports the loss through whatever
  // call comes next (often an unrelated one), so this is asked after a submission and whenever such a call fails.
  void check_alive(const char* during) const {
    const HRESULT hr = d3d->GetDeviceRemovedReason();
    if (SUCCEEDED(hr)) return;
    const char* known = loss_reason(hr);
    const char* why = known ? known : hr == DXGI_ERROR_INVALID_CALL ? "a command was rejected as invalid" : "unknown reason";
    char b[400];
    std::snprintf(b, sizeof b, "DirectML (%s): GPU device lost during %s: %s (HRESULT 0x%08lx)", adapter_name.c_str(),
                  during, why, static_cast<unsigned long>(hr));
    throw DeviceRemoved(b);
  }
  // chk() for calls on a live device: a lost device is reported as such and not as the failure of this call
  void chk_alive(HRESULT hr, const char* what) const {
    if (FAILED(hr)) check_alive(what);
    chk(hr, what);
  }

  ID3D12Resource* buffer(UINT64 size, D3D12_HEAP_TYPE heap, D3D12_RESOURCE_FLAGS flags,
                         D3D12_RESOURCE_STATES state, const char* purpose) {
    D3D12_HEAP_PROPERTIES hp{};
    hp.Type = heap;
    D3D12_RESOURCE_DESC rd{};
    rd.Dimension = D3D12_RESOURCE_DIMENSION_BUFFER;
    rd.Width = size < 256 ? 256 : size;
    rd.Height = 1;
    rd.DepthOrArraySize = 1;
    rd.MipLevels = 1;
    rd.SampleDesc.Count = 1;
    rd.Layout = D3D12_TEXTURE_LAYOUT_ROW_MAJOR;
    rd.Flags = flags;
    ID3D12Resource* r = nullptr;
    const HRESULT hr = d3d->CreateCommittedResource(&hp, D3D12_HEAP_FLAG_NONE, &rd, state, nullptr, IID_PPV_ARGS(&r));
    if (FAILED(hr)) {
      check_alive(purpose);
      const char* heap_name = heap == D3D12_HEAP_TYPE_DEFAULT ? "default" :
                              heap == D3D12_HEAP_TYPE_UPLOAD ? "upload" : "readback";
      DXGI_QUERY_VIDEO_MEMORY_INFO local{};
      const bool local_known = adapter3 &&
          SUCCEEDED(adapter3->QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &local));
      char budget[72] = "local usage and budget unavailable";
      if (local_known)
        std::snprintf(budget, sizeof budget, "local usage %.1f / budget %.1f MiB",
                      double(local.CurrentUsage) / 1048576.0, double(local.Budget) / 1048576.0);
      char operation[300];
      std::snprintf(operation, sizeof operation, "DirectML (%s) allocating %s, %.1f MiB on the %s heap, %s",
                    adapter_name.c_str(), purpose, double(rd.Width) / 1048576.0, heap_name, budget);
      char message[375];
      std::snprintf(message, sizeof message, "%s failed (HRESULT 0x%08lx)", operation,
                    static_cast<unsigned long>(hr));
      throw GpuError(message);
    }
    return r;
  }
  void transition(ID3D12Resource* r, D3D12_RESOURCE_STATES from, D3D12_RESOURCE_STATES to) {
    D3D12_RESOURCE_BARRIER b{};
    b.Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
    b.Transition.pResource = r;
    b.Transition.Subresource = D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES;
    b.Transition.StateBefore = from;
    b.Transition.StateAfter = to;
    list->ResourceBarrier(1, &b);
  }
  // closes and submits the command list, waits for the GPU, and reopens the list
  void submit_wait(bool spin = false) { wait(submit(), spin); }
  // closes and submits the open command list without waiting; returns the fence value that marks its completion.
  // Recording continues on another list (kSlots allocator/list pairs are rotated; a slot is reused only after
  // its previous submission has completed).
  UINT64 submit() {
    chk_alive(list->Close(), "CommandList::Close");
    ID3D12CommandList* l[] = {list};
    queue->ExecuteCommandLists(1, l);
    ++fence_value;
    chk_alive(queue->Signal(fence, fence_value), "Signal");
    slot_fence_[cur_] = fence_value;
    check_alive("command submission");
    rotate();
    return fence_value;
  }
  void rotate() {
    cur_ = (cur_ + 1) % kSlots;
    for (int i = 0; i < n_pending_; ++i)
      if (pending_slot_[i] == cur_) throw std::runtime_error("command list slots exhausted");
    if (!slot_alloc_[cur_]) {
      chk_alive(d3d->CreateCommandAllocator(queue_type_, IID_PPV_ARGS(&slot_alloc_[cur_])), "CreateCommandAllocator");
      chk_alive(d3d->CreateCommandList(0, queue_type_, slot_alloc_[cur_], nullptr, IID_PPV_ARGS(&slot_list_[cur_])),
                "CreateCommandList");
    } else {
      wait(slot_fence_[cur_], false);
      chk_alive(slot_alloc_[cur_]->Reset(), "CommandAllocator::Reset");
      chk_alive(slot_list_[cur_]->Reset(slot_alloc_[cur_], nullptr), "CommandList::Reset");
    }
    alloc = slot_alloc_[cur_];
    list = slot_list_[cur_];
  }
  // Pre-recording: finish() closes the open list and keeps it pending (recording continues on another list);
  // execute_pending() submits all pending lists in order and returns the fence value of their completion.
  // Command lists do not depend on the contents of the upload buffers, so they can be recorded ahead of time
  // (e.g. right after the previous call) and executed as soon as the next input has been written.
  void finish() {
    if (n_pending_ >= kSlots - 1) throw std::runtime_error("finish: too many pending command lists");
    chk_alive(list->Close(), "CommandList::Close");
    pending_[n_pending_] = list;
    pending_slot_[n_pending_++] = cur_;
    rotate();
  }
  // keep = true leaves the lists pending, so the same closed lists can be executed again by the next call
  // (record once, replay every call); their slots stay reserved until drop_pending().
  UINT64 execute_pending(bool keep = false) {
    if (n_pending_ == 0) return fence_value;
    queue->ExecuteCommandLists(UINT(n_pending_), pending_);
    ++fence_value;
    chk_alive(queue->Signal(fence, fence_value), "Signal");
    for (int i = 0; i < n_pending_; ++i) slot_fence_[pending_slot_[i]] = fence_value;
    if (!keep) n_pending_ = 0;
    return fence_value;
  }
  void drop_pending() { n_pending_ = 0; }
  int pending() const { return n_pending_; }
  void wait(UINT64 value, bool spin = false) {
    if (spin) {
      while (fence->GetCompletedValue() < value) _mm_pause();
    } else if (fence->GetCompletedValue() < value) {
      chk_alive(fence->SetEventOnCompletion(value, event), "SetEventOnCompletion");
      WaitForSingleObject(event, INFINITE);
    }
    if (fence->GetCompletedValue() == UINT64_MAX) check_alive("GPU execution");
    chk_alive(dml->GetDeviceRemovedReason(), "DirectML device removed");
  }

  static constexpr int kSlots = 8;
  D3D12_COMMAND_LIST_TYPE queue_type_ = D3D12_COMMAND_LIST_TYPE_COMPUTE;
  ID3D12CommandAllocator* slot_alloc_[kSlots] = {};
  ID3D12GraphicsCommandList* slot_list_[kSlots] = {};
  UINT64 slot_fence_[kSlots] = {};
  int cur_ = 0;
  ID3D12CommandList* pending_[kSlots] = {};
  int pending_slot_[kSlots] = {};
  int n_pending_ = 0;

 private:
  Device() = default;  // delegation: the destructor releases what was made if the public constructor throws
};

// ------------------------------------------------------------------------------------------------
// Graph -> DirectML operators and edges
// ------------------------------------------------------------------------------------------------
struct Emitted {
  struct In {
    bool owned;     // DML_TENSOR_FLAG_OWNED_BY_DML: bound at initialisation only
    bool fixed;     // constant bound as an ordinary input (uploaded once into its own buffer)
    UINT64 bytes;   // tensor size in bytes (multiple of 4)
    UINT64 offset;  // offset in the constant blob (owned), the fixed blob, or the input buffer (runtime)
    UINT elems;
  };
  DML_TENSOR_DATA_TYPE dt;
  std::vector<In> inputs;
  std::vector<uint8_t> blob;  // owned constants, already in `dt`
  std::vector<uint8_t> fblob; // fixed constants, already in `dt`
  UINT64 in_bytes = 0;        // runtime input buffer size
  std::vector<IDMLOperator*> ops;
  std::vector<DML_INPUT_GRAPH_EDGE_DESC> e_in;
  std::vector<DML_INTERMEDIATE_GRAPH_EDGE_DESC> e_mid;
  std::vector<DML_OUTPUT_GRAPH_EDGE_DESC> e_out;
  UINT out_elems = 0;

  Emitted(IDMLDevice* dev, const Graph& g, bool fp16)
      : dt(fp16 ? DML_TENSOR_DATA_TYPE_FLOAT16 : DML_TENSOR_DATA_TYPE_FLOAT32), dev_(dev) {
    if (g.outs.size() != 1) throw std::runtime_error("exactly one graph output is supported");
    const double t_start = qpc_ms();
    {  // the two constant blobs are sized once (growing them tensor by tensor would copy the weights several times)
      UINT64 nb = 0, nf = 0;
      for (const auto& gi : g.inputs)
        if (gi.owned || gi.fixed) {
          UINT64& n = gi.owned ? nb : nf;
          n = align(n, 256) + align(UINT64(gi.n()) * elem(), 4);
        }
      blob.reserve(size_t(nb));
      fblob.reserve(size_t(nf));
    }
    for (const auto& gi : g.inputs) {
      In in{};
      in.owned = gi.owned;
      in.fixed = gi.fixed;
      in.elems = gi.n();
      in.bytes = align(UINT64(in.elems) * elem(), 4);
      if (gi.owned || gi.fixed) {
        std::vector<uint8_t>& bl = gi.owned ? blob : fblob;
        in.offset = align(bl.size(), 256);
        const float* data = g.cdata.data() + gi.offset;
        if (!fp16) {  // appended directly (not zero-filled first): in.bytes == elems * 4
          bl.resize(size_t(in.offset), 0);
          const uint8_t* d = reinterpret_cast<const uint8_t*>(data);
          bl.insert(bl.end(), d, d + size_t(in.elems) * 4);
        } else {
          bl.resize(size_t(in.offset + in.bytes), 0);
          uint16_t* h = reinterpret_cast<uint16_t*>(bl.data() + in.offset);
          for (UINT i = 0; i < in.elems; ++i) h[i] = uint16_t(_cvtss_sh(data[i], _MM_FROUND_TO_NEAREST_INT | _MM_FROUND_NO_EXC));
        }
      } else {
        in.offset = align(in_bytes, 256);
        in_bytes = in.offset + in.bytes;
      }
      inputs.push_back(in);
    }
    ms_consts = qpc_ms() - t_start;
    for (const Node& n : g.nodes) emit(n);
    e_out.push_back({UINT(g.outs[0].node), 0, 0, nullptr});
    out_elems = g.outs[0].n();
    ms_ops = qpc_ms() - t_start - ms_consts;
  }
  double ms_consts = 0, ms_ops = 0;  // copying the constants into the blobs; creating the operators
  Emitted(const Emitted&) = delete;
  Emitted& operator=(const Emitted&) = delete;
  ~Emitted() {
    for (auto*& o : ops) release(o);
  }
  UINT elem() const { return dt == DML_TENSOR_DATA_TYPE_FLOAT16 ? 2 : 4; }
  static UINT64 align(UINT64 v, UINT64 a) { return (v + a - 1) / a * a; }

 private:
  IDMLDevice* dev_;
  struct TD {
    DML_BUFFER_TENSOR_DESC b{};
    DML_TENSOR_DESC t{};
    UINT sz[4], st[4];
    TD() = default;
    TD(const TD&) = delete;
    TD& operator=(const TD&) = delete;
  };
  void fill(TD& d, const u32* sz, const u32* st = nullptr, bool owned = false) {
    for (int i = 0; i < 4; ++i) {
      d.sz[i] = sz[i];
      d.st[i] = st ? st[i] : 0;
    }
    // minimum implied size, rounded up to 4 bytes (the rule of DMLCalcBufferTensorSize in the DirectML docs)
    UINT64 n;
    if (!st) {
      n = UINT64(sz[0]) * sz[1] * sz[2] * sz[3];
    } else {
      n = 1;
      for (int i = 0; i < 4; ++i) n += UINT64(sz[i] - 1) * st[i];
    }
    d.b.DataType = dt;
    d.b.Flags = owned ? DML_TENSOR_FLAG_OWNED_BY_DML : DML_TENSOR_FLAG_NONE;
    d.b.DimensionCount = 4;
    d.b.Sizes = d.sz;
    d.b.Strides = st ? d.st : nullptr;
    d.b.TotalTensorSizeInBytes = align(n * elem(), 4);
    d.b.GuaranteedBaseOffsetAlignment = 0;
    d.t.Type = DML_TENSOR_TYPE_BUFFER;
    d.t.Desc = &d.b;
  }
  void fill(TD& d, const X& x) { fill(d, x.sz, x.has_st ? x.st : nullptr, x.owned); }
  struct Fused {
    DML_OPERATOR_DESC od{};
    DML_ACTIVATION_LEAKY_RELU_OPERATOR_DESC l{};
    DML_ACTIVATION_TANH_OPERATOR_DESC t{};
    DML_ACTIVATION_SIGMOID_OPERATOR_DESC s{};
    DML_ACTIVATION_RELU_OPERATOR_DESC r{};
    bool on = true;
    Fused(Act a, float alpha) {
      l.Alpha = alpha;
      switch (a) {
        case Act::LRelu: od = {DML_OPERATOR_ACTIVATION_LEAKY_RELU, &l}; break;
        case Act::Tanh: od = {DML_OPERATOR_ACTIVATION_TANH, &t}; break;
        case Act::Sigmoid: od = {DML_OPERATOR_ACTIVATION_SIGMOID, &s}; break;
        case Act::Relu: od = {DML_OPERATOR_ACTIVATION_RELU, &r}; break;
        default: on = false;
      }
    }
    Fused(const Fused&) = delete;
    const DML_OPERATOR_DESC* ptr() const { return on ? &od : nullptr; }
  };
  void create(DML_OPERATOR_TYPE type, const void* desc, const Node& n) {
    const DML_OPERATOR_DESC od{type, desc};
    IDMLOperator* op = nullptr;
    HRESULT hr = dev_->CreateOperator(&od, IID_PPV_ARGS(&op));
    if (FAILED(hr)) {
      char b[160];
      std::snprintf(b, sizeof b, "CreateOperator(DML type %d, ir op %d, node %d) failed (HRESULT 0x%08lx)", int(type), int(n.op),
                    int(ops.size()), static_cast<unsigned long>(hr));
      throw GpuError(b);
    }
    const UINT me = UINT(ops.size());
    ops.push_back(op);
    // operator input slot i is n.in[i] (slots of optional inputs that are not given stay unconnected)
    for (int i = 0; i < n.nin; ++i) {
      const X& x = n.in[i];
      if (!x.valid) continue;
      if (x.node < 0) e_in.push_back({x.index, me, UINT(i), nullptr});
      else e_mid.push_back({UINT(x.node), 0, me, UINT(i), nullptr});
    }
  }
  void emit(const Node& n) {
    TD t0, t1, t2, t3, to;
    fill(t0, n.in[0]);
    if (n.nin > 1 && n.in[1].valid) fill(t1, n.in[1]);
    if (n.nin > 2 && n.in[2].valid) fill(t2, n.in[2]);
    if (n.nin > 3 && n.in[3].valid) fill(t3, n.in[3]);
    fill(to, n.osz);
    switch (n.op) {
      case Op::Conv: {
        const UINT strides[2] = {n.stride_h, n.stride}, dils[2] = {1, n.dil}, sp[2] = {n.pad_t, n.pad_l},
                   ep[2] = {n.pad_b, n.pad_r}, op[2] = {0, 0};
        Fused fa(n.act, n.alpha);
        DML_CONVOLUTION_OPERATOR_DESC d{};
        d.InputTensor = &t0.t;
        d.FilterTensor = &t1.t;
        d.BiasTensor = n.nin > 2 ? &t2.t : nullptr;
        d.OutputTensor = &to.t;
        d.Mode = DML_CONVOLUTION_MODE_CROSS_CORRELATION;
        d.Direction = n.transposed ? DML_CONVOLUTION_DIRECTION_BACKWARD : DML_CONVOLUTION_DIRECTION_FORWARD;
        d.DimensionCount = 2;
        d.Strides = strides;
        d.Dilations = dils;
        d.StartPadding = sp;
        d.EndPadding = ep;
        d.OutputPadding = op;
        d.GroupCount = n.groups;
        d.FusedActivation = fa.ptr();
        create(DML_OPERATOR_CONVOLUTION, &d, n);
        break;
      }
      case Op::Add: {
        DML_ELEMENT_WISE_ADD_OPERATOR_DESC d{&t0.t, &t1.t, &to.t};
        create(DML_OPERATOR_ELEMENT_WISE_ADD, &d, n);
        break;
      }
      case Op::Sub: {
        DML_ELEMENT_WISE_SUBTRACT_OPERATOR_DESC d{&t0.t, &t1.t, &to.t};
        create(DML_OPERATOR_ELEMENT_WISE_SUBTRACT, &d, n);
        break;
      }
      case Op::Mul: {
        DML_ELEMENT_WISE_MULTIPLY_OPERATOR_DESC d{&t0.t, &t1.t, &to.t};
        create(DML_OPERATOR_ELEMENT_WISE_MULTIPLY, &d, n);
        break;
      }
      case Op::Div: {
        DML_ELEMENT_WISE_DIVIDE_OPERATOR_DESC d{&t0.t, &t1.t, &to.t};
        create(DML_OPERATOR_ELEMENT_WISE_DIVIDE, &d, n);
        break;
      }
      case Op::Scale: {
        const DML_SCALE_BIAS sb{n.s, n.bias};
        DML_ELEMENT_WISE_IDENTITY_OPERATOR_DESC d{&t0.t, &to.t, &sb};
        create(DML_OPERATOR_ELEMENT_WISE_IDENTITY, &d, n);
        break;
      }
      case Op::Exp: {
        DML_ELEMENT_WISE_EXP_OPERATOR_DESC d{&t0.t, &to.t, nullptr};
        create(DML_OPERATOR_ELEMENT_WISE_EXP, &d, n);
        break;
      }
      case Op::Abs: {
        DML_ELEMENT_WISE_ABS_OPERATOR_DESC d{&t0.t, &to.t, nullptr};
        create(DML_OPERATOR_ELEMENT_WISE_ABS, &d, n);
        break;
      }
      case Op::Sign: {
        DML_ELEMENT_WISE_SIGN_OPERATOR_DESC d{&t0.t, &to.t};
        create(DML_OPERATOR_ELEMENT_WISE_SIGN, &d, n);
        break;
      }
      case Op::Log: {
        DML_ELEMENT_WISE_LOG_OPERATOR_DESC d{&t0.t, &to.t, nullptr};
        create(DML_OPERATOR_ELEMENT_WISE_LOG, &d, n);
        break;
      }
      case Op::Floor: {
        DML_ELEMENT_WISE_FLOOR_OPERATOR_DESC d{&t0.t, &to.t, nullptr};
        create(DML_OPERATOR_ELEMENT_WISE_FLOOR, &d, n);
        break;
      }
      case Op::Sin: {
        DML_ELEMENT_WISE_SIN_OPERATOR_DESC d{&t0.t, &to.t, nullptr};
        create(DML_OPERATOR_ELEMENT_WISE_SIN, &d, n);
        break;
      }
      case Op::Round: {
        DML_ELEMENT_WISE_ROUND_OPERATOR_DESC d{&t0.t, &to.t, DML_ROUNDING_MODE_HALVES_TO_NEAREST_EVEN};
        create(DML_OPERATOR_ELEMENT_WISE_ROUND, &d, n);
        break;
      }
      case Op::Clip: {
        DML_ELEMENT_WISE_CLIP_OPERATOR_DESC d{&t0.t, &to.t, nullptr, n.s, n.bias};
        create(DML_OPERATOR_ELEMENT_WISE_CLIP, &d, n);
        break;
      }
      case Op::LRelu: {
        DML_ACTIVATION_LEAKY_RELU_OPERATOR_DESC d{&t0.t, &to.t, n.alpha};
        create(DML_OPERATOR_ACTIVATION_LEAKY_RELU, &d, n);
        break;
      }
      case Op::Gemm: {
        DML_GEMM_OPERATOR_DESC d{};
        d.ATensor = &t0.t;
        d.BTensor = &t1.t;
        d.CTensor = n.nin > 2 ? &t2.t : nullptr;
        d.OutputTensor = &to.t;
        d.TransA = n.ta ? DML_MATRIX_TRANSFORM_TRANSPOSE : DML_MATRIX_TRANSFORM_NONE;
        d.TransB = n.tb ? DML_MATRIX_TRANSFORM_TRANSPOSE : DML_MATRIX_TRANSFORM_NONE;
        d.Alpha = n.alpha;
        d.Beta = 1.f;
        Fused fa(n.act, 0.f);
        d.FusedActivation = fa.ptr();
        create(DML_OPERATOR_GEMM, &d, n);
        break;
      }
      case Op::ReduceMax:
      case Op::ReduceSum: {
        const UINT axes[1] = {3};
        DML_REDUCE_OPERATOR_DESC d{n.op == Op::ReduceMax ? DML_REDUCE_FUNCTION_MAX : DML_REDUCE_FUNCTION_SUM, &t0.t, &to.t, 1,
                                   axes};
        create(DML_OPERATOR_REDUCE, &d, n);
        break;
      }
      case Op::Slice: {
        UINT off[4] = {0, 0, 0, 0};
        const UINT str[4] = {1, 1, 1, 1};
        off[n.axis] = n.offset;
        DML_SLICE_OPERATOR_DESC d{&t0.t, &to.t, 4, off, n.osz, str};
        create(DML_OPERATOR_SLICE, &d, n);
        break;
      }
      case Op::Join: {
        const DML_TENSOR_DESC in[2] = {t0.t, t1.t};
        DML_JOIN_OPERATOR_DESC d{2, in, &to.t, n.axis};
        create(DML_OPERATOR_JOIN, &d, n);
        break;
      }
      case Op::Pad: {
        const UINT sp[4] = {0, 0, 0, n.before}, ep[4] = {0, 0, 0, n.after};
        DML_PADDING_OPERATOR_DESC d{&t0.t, &to.t, DML_PADDING_MODE_CONSTANT, 0.f, 4, sp, ep};
        create(DML_OPERATOR_PADDING, &d, n);
        break;
      }
      case Op::Norm: {
        const UINT axes[1] = {n.axis};
        DML_MEAN_VARIANCE_NORMALIZATION1_OPERATOR_DESC d{};
        d.InputTensor = &t0.t;
        d.ScaleTensor = &t1.t;
        d.BiasTensor = &t2.t;
        d.OutputTensor = &to.t;
        d.AxisCount = 1;
        d.Axes = axes;
        d.NormalizeVariance = TRUE;
        d.Epsilon = n.eps;
        d.FusedActivation = nullptr;
        create(DML_OPERATOR_MEAN_VARIANCE_NORMALIZATION1, &d, n);
        break;
      }
      case Op::Gelu: {
        DML_ACTIVATION_GELU_OPERATOR_DESC d{&t0.t, &to.t};
        create(DML_OPERATOR_ACTIVATION_GELU, &d, n);
        break;
      }
      case Op::Gru: {
        // f = sigmoid, g = tanh, for the forward and then the backward direction
        DML_ACTIVATION_SIGMOID_OPERATOR_DESC sg{};
        DML_ACTIVATION_TANH_OPERATOR_DESC th{};
        const DML_OPERATOR_DESC acts[4] = {{DML_OPERATOR_ACTIVATION_SIGMOID, &sg}, {DML_OPERATOR_ACTIVATION_TANH, &th},
                                           {DML_OPERATOR_ACTIVATION_SIGMOID, &sg}, {DML_OPERATOR_ACTIVATION_TANH, &th}};
        DML_GRU_OPERATOR_DESC d{};
        d.InputTensor = &t0.t;
        d.WeightTensor = &t1.t;
        d.RecurrenceTensor = &t2.t;
        d.BiasTensor = &t3.t;
        d.HiddenInitTensor = nullptr;
        d.SequenceLengthsTensor = nullptr;
        d.OutputSequenceTensor = &to.t;
        d.OutputSingleTensor = nullptr;
        d.ActivationDescCount = 4;
        d.ActivationDescs = acts;
        d.Direction = DML_RECURRENT_NETWORK_DIRECTION_BIDIRECTIONAL;
        d.LinearBeforeReset = TRUE;
        create(DML_OPERATOR_GRU, &d, n);
        break;
      }
    }
  }
};

// ------------------------------------------------------------------------------------------------
// Compiled graph: resources, bindings, execution
// ------------------------------------------------------------------------------------------------
class Runner {
 public:
  double ms_compile = 0, ms_init = 0;           // CompileGraph / upload constants + initialise
  double gpu_ms[3] = {0, 0, 0};                 // last run: copy-in, dispatch, copy-out (GPU timestamps)
  UINT64 persistent_bytes = 0, temporary_bytes = 0, const_bytes = 0, fixed_bytes = 0;
  UINT n_nodes = 0;

  Runner(Device& dv, Emitted& g) : Runner(dv, g.elem()) {
    n_nodes = UINT(g.ops.size());
    const_bytes = g.blob.size();
    // ---- compile ----
    double t0 = qpc_ms();
    {
      std::vector<DML_OPERATOR_GRAPH_NODE_DESC> nd(g.ops.size());
      std::vector<DML_GRAPH_NODE_DESC> nodes(g.ops.size());
      for (size_t i = 0; i < g.ops.size(); ++i) {
        nd[i] = {g.ops[i], nullptr};
        nodes[i] = {DML_GRAPH_NODE_TYPE_OPERATOR, &nd[i]};
      }
      std::vector<DML_GRAPH_EDGE_DESC> ein(g.e_in.size()), emid(g.e_mid.size()), eout(g.e_out.size());
      for (size_t i = 0; i < ein.size(); ++i) ein[i] = {DML_GRAPH_EDGE_TYPE_INPUT, &g.e_in[i]};
      for (size_t i = 0; i < emid.size(); ++i) emid[i] = {DML_GRAPH_EDGE_TYPE_INTERMEDIATE, &g.e_mid[i]};
      for (size_t i = 0; i < eout.size(); ++i) eout[i] = {DML_GRAPH_EDGE_TYPE_OUTPUT, &g.e_out[i]};
      DML_GRAPH_DESC gd{};
      gd.InputCount = UINT(g.inputs.size());
      gd.OutputCount = 1;
      gd.NodeCount = UINT(nodes.size());
      gd.Nodes = nodes.data();
      gd.InputEdgeCount = UINT(ein.size());
      gd.InputEdges = ein.data();
      gd.OutputEdgeCount = UINT(eout.size());
      gd.OutputEdges = eout.data();
      gd.IntermediateEdgeCount = UINT(emid.size());
      gd.IntermediateEdges = emid.data();
      chk(dv.dml->CompileGraph(&gd, DML_EXECUTION_FLAG_NONE, IID_PPV_ARGS(&op_)), "IDMLDevice1::CompileGraph");
    }
    ms_compile = qpc_ms() - t0;
    t0 = qpc_ms();
    // ---- initialise (constants move into DirectML's persistent resource) ----
    IDMLCompiledOperator* ops[1] = {op_};
    IDMLOperatorInitializer* raw_init = nullptr;
    chk(dv.dml->CreateOperatorInitializer(1, ops, IID_PPV_ARGS(&raw_init)), "CreateOperatorInitializer");
    ComOwner<IDMLOperatorInitializer> init(raw_init);
    const DML_BINDING_PROPERTIES pi = binding_properties(init.get()), pe = binding_properties(op_);
    persistent_bytes = pe.PersistentResourceSize;
    temporary_bytes = pe.TemporaryResourceSize;
    D3D12_DESCRIPTOR_HEAP_DESC hd{};
    hd.Type = D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV;
    hd.NumDescriptors = pi.RequiredDescriptorCount + pe.RequiredDescriptorCount + 1;
    hd.Flags = D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE;
    chk(dv.d3d->CreateDescriptorHeap(&hd, IID_PPV_ARGS(&heap_)), "CreateDescriptorHeap");
    const UINT inc = dv.d3d->GetDescriptorHandleIncrementSize(D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV);
    const D3D12_CPU_DESCRIPTOR_HANDLE cpu0 = heap_->GetCPUDescriptorHandleForHeapStart();
    const D3D12_GPU_DESCRIPTOR_HANDLE gpu0 = heap_->GetGPUDescriptorHandleForHeapStart();
    const D3D12_RESOURCE_FLAGS UA = D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS;
    const D3D12_RESOURCE_STATES S_UA = D3D12_RESOURCE_STATE_UNORDERED_ACCESS;

    fixed_bytes = g.fblob.size();
    if (!g.fblob.empty()) {
      ComOwner<ID3D12Resource> upload(
          dv.buffer(fixed_bytes, D3D12_HEAP_TYPE_UPLOAD, D3D12_RESOURCE_FLAG_NONE,
                    D3D12_RESOURCE_STATE_GENERIC_READ, "fixed constants staging"));
      void* p = nullptr;
      chk(upload->Map(0, nullptr, &p), "Map(fixed)");
      std::memcpy(p, g.fblob.data(), size_t(fixed_bytes));
      upload->Unmap(0, nullptr);
      std::vector<uint8_t>().swap(g.fblob);
      fixed_ = dv.buffer(fixed_bytes, D3D12_HEAP_TYPE_DEFAULT, UA, D3D12_RESOURCE_STATE_COPY_DEST, "fixed constants");
      dv.list->CopyBufferRegion(fixed_, 0, upload.get(), 0, fixed_bytes);
      dv.transition(fixed_, D3D12_RESOURCE_STATE_COPY_DEST, S_UA);
      dv.submit_wait();
    }
    ComOwner<ID3D12Resource> owned;
    if (!g.blob.empty() && !dv.weights_from_upload) {
      // A staging buffer of a fixed size keeps the extra main memory small; the DEFAULT copy lives until the
      // initializer has finished.
      const UINT64 piece = std::min(UINT64(64) << 20, const_bytes);
      owned.reset(dv.buffer(const_bytes, D3D12_HEAP_TYPE_DEFAULT, UA, D3D12_RESOURCE_STATE_COPY_DEST, "owned weights"));
      ComOwner<ID3D12Resource> staging(dv.buffer(piece, D3D12_HEAP_TYPE_UPLOAD, D3D12_RESOURCE_FLAG_NONE,
                                                 D3D12_RESOURCE_STATE_GENERIC_READ, "owned weights staging"));
      void* p = nullptr;
      chk(staging->Map(0, nullptr, &p), "Map(constants)");
      for (UINT64 at = 0; at < const_bytes; at += piece) {
        const UINT64 n = std::min(piece, const_bytes - at);
        std::memcpy(p, g.blob.data() + at, size_t(n));
        dv.list->CopyBufferRegion(owned.get(), at, staging.get(), 0, n);
        if (at + n == const_bytes) dv.transition(owned.get(), D3D12_RESOURCE_STATE_COPY_DEST, S_UA);
        dv.submit_wait();
      }
      staging->Unmap(0, nullptr);
      std::vector<uint8_t>().swap(g.blob);
    } else if (!g.blob.empty()) {
      // DML permits UPLOAD resources for owned tensors during initialization.
      // The initializer copies them into its persistent resource before the fence.
      owned.reset(dv.buffer(const_bytes, D3D12_HEAP_TYPE_UPLOAD, D3D12_RESOURCE_FLAG_NONE,
                            D3D12_RESOURCE_STATE_GENERIC_READ, "owned weights"));
      void* p = nullptr;
      chk(owned->Map(0, nullptr, &p), "Map(constants)");
      std::memcpy(p, g.blob.data(), size_t(const_bytes));
      owned->Unmap(0, nullptr);
      std::vector<uint8_t>().swap(g.blob);
    }
    if (pe.PersistentResourceSize)
      persistent_ = dv.buffer(pe.PersistentResourceSize, D3D12_HEAP_TYPE_DEFAULT, UA, S_UA, "persistent weights");
    {
      ComOwner<ID3D12Resource> init_tmp;
      if (pi.TemporaryResourceSize)
        init_tmp.reset(dv.buffer(pi.TemporaryResourceSize, D3D12_HEAP_TYPE_DEFAULT, UA, S_UA, "initialization scratch"));
      DML_BINDING_TABLE_DESC bt{init.get(), cpu0, gpu0, pi.RequiredDescriptorCount};
      IDMLBindingTable* raw_table = nullptr;
      chk(dv.dml->CreateBindingTable(&bt, IID_PPV_ARGS(&raw_table)), "CreateBindingTable(init)");
      ComOwner<IDMLBindingTable> tab(raw_table);
      std::vector<DML_BUFFER_BINDING> bb(g.inputs.size());
      for (size_t i = 0; i < bb.size(); ++i)
        bb[i] = g.inputs[i].owned ? DML_BUFFER_BINDING{owned.get(), g.inputs[i].offset, g.inputs[i].bytes}
                                  : DML_BUFFER_BINDING{nullptr, 0, 0};
      const DML_BUFFER_ARRAY_BINDING arr{UINT(bb.size()), bb.data()};
      const DML_BINDING_DESC in{DML_BINDING_TYPE_BUFFER_ARRAY, &arr};
      tab->BindInputs(1, &in);
      if (init_tmp) {
        const DML_BUFFER_BINDING b{init_tmp.get(), 0, pi.TemporaryResourceSize};
        const DML_BINDING_DESC d{DML_BINDING_TYPE_BUFFER, &b};
        tab->BindTemporaryResource(&d);
      }
      if (persistent_) {
        const DML_BUFFER_BINDING b{persistent_, 0, pe.PersistentResourceSize};
        const DML_BINDING_DESC d{DML_BINDING_TYPE_BUFFER, &b};
        tab->BindOutputs(1, &d);
      }
      ID3D12DescriptorHeap* hs[] = {heap_};
      dv.list->SetDescriptorHeaps(1, hs);
      dv.recorder->RecordDispatch(dv.list, init.get(), tab.get());
      dv.submit_wait();
    }
    owned.reset();
    init.reset();

    // ---- execution resources and bindings ----
    for (const auto& in : g.inputs)
      if (!in.owned && !in.fixed) rin_.push_back(in);
    in_bytes_ = g.in_bytes ? g.in_bytes : 256;
    out_elems_ = g.out_elems;
    out_bytes_ = Emitted::align(UINT64(out_elems_) * elem_, 4);
    up_ = dv.buffer(in_bytes_, D3D12_HEAP_TYPE_UPLOAD, D3D12_RESOURCE_FLAG_NONE, D3D12_RESOURCE_STATE_GENERIC_READ, "input staging");
    in_ = dv.buffer(in_bytes_, D3D12_HEAP_TYPE_DEFAULT, UA, S_UA, "input");
    out_ = dv.buffer(out_bytes_, D3D12_HEAP_TYPE_DEFAULT, UA, S_UA, "output");
    rb_ = dv.buffer(out_bytes_, D3D12_HEAP_TYPE_READBACK, D3D12_RESOURCE_FLAG_NONE, D3D12_RESOURCE_STATE_COPY_DEST, "output readback");
    ts_ = dv.buffer(256, D3D12_HEAP_TYPE_READBACK, D3D12_RESOURCE_FLAG_NONE, D3D12_RESOURCE_STATE_COPY_DEST, "timestamps");
    if (pe.TemporaryResourceSize)
      temp_ = dv.buffer(pe.TemporaryResourceSize, D3D12_HEAP_TYPE_DEFAULT, UA, S_UA, "inference scratch");
    chk(up_->Map(0, nullptr, reinterpret_cast<void**>(&up_map_)), "Map(upload)");
    chk(rb_->Map(0, nullptr, reinterpret_cast<void**>(&rb_map_)), "Map(readback)");
    chk(ts_->Map(0, nullptr, reinterpret_cast<void**>(&ts_map_)), "Map(timestamps)");
    D3D12_QUERY_HEAP_DESC qd{};
    qd.Type = D3D12_QUERY_HEAP_TYPE_TIMESTAMP;
    qd.Count = 4;
    if (SUCCEEDED(dv.d3d->CreateQueryHeap(&qd, IID_PPV_ARGS(&qheap_))) &&
        SUCCEEDED(dv.queue->GetTimestampFrequency(&ts_freq_)) && ts_freq_ > 0) {
      have_ts_ = true;
    }
    {
      DML_BINDING_TABLE_DESC bt{};
      bt.Dispatchable = op_;
      bt.CPUDescriptorHandle.ptr = cpu0.ptr + SIZE_T(pi.RequiredDescriptorCount) * inc;
      bt.GPUDescriptorHandle.ptr = gpu0.ptr + UINT64(pi.RequiredDescriptorCount) * inc;
      bt.SizeInDescriptors = pe.RequiredDescriptorCount;
      chk(dv.dml->CreateBindingTable(&bt, IID_PPV_ARGS(&table_)), "CreateBindingTable(exec)");
      std::vector<DML_BUFFER_BINDING> bb(g.inputs.size());
      std::vector<DML_BINDING_DESC> bd(g.inputs.size());
      for (size_t i = 0; i < bb.size(); ++i) {
        if (g.inputs[i].owned) {
          bd[i] = {DML_BINDING_TYPE_NONE, nullptr};
        } else if (g.inputs[i].fixed) {
          bb[i] = {fixed_, g.inputs[i].offset, g.inputs[i].bytes};
          bd[i] = {DML_BINDING_TYPE_BUFFER, &bb[i]};
        } else {
          bb[i] = {in_, g.inputs[i].offset, g.inputs[i].bytes};
          bd[i] = {DML_BINDING_TYPE_BUFFER, &bb[i]};
        }
      }
      table_->BindInputs(UINT(bd.size()), bd.data());
      if (temp_) {
        const DML_BUFFER_BINDING b{temp_, 0, pe.TemporaryResourceSize};
        const DML_BINDING_DESC d{DML_BINDING_TYPE_BUFFER, &b};
        table_->BindTemporaryResource(&d);
      }
      if (persistent_) {
        const DML_BUFFER_BINDING b{persistent_, 0, pe.PersistentResourceSize};
        const DML_BINDING_DESC d{DML_BINDING_TYPE_BUFFER, &b};
        table_->BindPersistentResource(&d);
      }
      const DML_BUFFER_BINDING ob{out_, 0, out_bytes_};
      const DML_BINDING_DESC od{DML_BINDING_TYPE_BUFFER, &ob};
      table_->BindOutputs(1, &od);
    }
    ms_init = qpc_ms() - t0;
  }
  Runner(const Runner&) = delete;
  Runner& operator=(const Runner&) = delete;
  ~Runner() {
    release(table_);
    release(qheap_);
    release(temp_);
    release(ts_);
    release(rb_);
    release(out_);
    release(in_);
    release(up_);
    release(persistent_);
    release(fixed_);
    release(heap_);
    release(op_);
  }

  size_t n_inputs() const { return rin_.size(); }
  UINT in_elems(size_t i) const { return rin_[i].elems; }
  UINT out_elems() const { return out_elems_; }
  bool fp16() const { return elem_ == 2; }
  bool have_timestamps() const { return have_ts_; }

  // copies runtime input i (fp32, NCHW order) into the mapped upload buffer, converting if the graph is fp16
  void set_input(size_t i, const float* src) {
    const size_t n = in_elems(i);
    uint8_t* dst = up_map_ + rin_[i].offset;
    if (elem_ == 4) {
      std::memcpy(dst, src, n * 4);
    } else {
      uint16_t* h = reinterpret_cast<uint16_t*>(dst);
      size_t k = 0;
      for (; k + 8 <= n; k += 8)
        _mm_storeu_si128(reinterpret_cast<__m128i*>(h + k), _mm256_cvtps_ph(_mm256_loadu_ps(src + k), _MM_FROUND_TO_NEAREST_INT | _MM_FROUND_NO_EXC));
      for (; k < n; ++k) h[k] = uint16_t(_cvtss_sh(src[k], _MM_FROUND_TO_NEAREST_INT | _MM_FROUND_NO_EXC));
    }
  }
  float* input_map_f32(size_t i) { return elem_ == 4 ? reinterpret_cast<float*>(up_map_ + rin_[i].offset) : nullptr; }

  // upload -> dispatch -> read back, one command list, one wait
  void run(bool spin_wait) {
    record();
    dv_.submit_wait(spin_wait);
    collect();
  }
  // record() appends this graph's work to the open command list (several runners can share one submit);
  // collect() is called after Device::submit_wait.
  // src0: take runtime input 0 from that runner's output buffer on the GPU (same element type and size) instead
  // of the upload buffer; the source must be recorded earlier in the same list or already executed.
  // readback = false skips the copy of the output to the read-back buffer (get_output is then stale).
  // State feedback: after every dispatch, `elems` elements of the output starting at out_offset are copied on the
  // GPU into runtime input `input` (which is then no longer uploaded).  reset_state() makes the next record()
  // upload zeros into it instead.
  void set_feedback(size_t input, UINT out_offset, UINT elems) {
    if (elems != rin_[input].elems || out_offset + elems > out_elems_) throw std::runtime_error("set_feedback: size mismatch");
    fb_in_ = int(input);
    fb_off_ = out_offset;
    std::memset(up_map_ + rin_[input].offset, 0, size_t(elems) * elem_);
    fb_reset_ = true;
  }
  void reset_state() { fb_reset_ = true; }
  // Appends only the state clear to the open list (for callers that replay a pre-recorded list, which cannot change).
  void record_state_reset() {
    if (fb_in_ < 0) return;
    const Emitted::In& st = rin_[size_t(fb_in_)];
    dv_.transition(in_, D3D12_RESOURCE_STATE_UNORDERED_ACCESS, D3D12_RESOURCE_STATE_COPY_DEST);
    dv_.list->CopyBufferRegion(in_, st.offset, up_, st.offset, st.bytes);
    dv_.transition(in_, D3D12_RESOURCE_STATE_COPY_DEST, D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
    fb_reset_ = false;
  }
  // Link: before every dispatch, runtime input `input` is filled on the GPU from `src`'s output buffer starting at
  // element src_offset (same element type).  `src` must be recorded earlier (same or an earlier submitted list).
  void add_link(size_t input, Runner* src, UINT src_offset) {
    if (src->elem_ != elem_ || src_offset + rin_[input].elems > src->out_elems_) throw std::runtime_error("add_link: mismatch");
    links_.push_back({input, src, src_offset});
  }
  void record(Runner* src0 = nullptr, bool readback = true) {
    ID3D12GraphicsCommandList* l = dv_.list;
    ID3D12DescriptorHeap* hs[] = {heap_};
    l->SetDescriptorHeaps(1, hs);
    const D3D12_RESOURCE_STATES S_UA = D3D12_RESOURCE_STATE_UNORDERED_ACCESS;
    if (have_ts_) l->EndQuery(qheap_, D3D12_QUERY_TYPE_TIMESTAMP, 0);
    dv_.transition(in_, S_UA, D3D12_RESOURCE_STATE_COPY_DEST);
    if (fb_in_ < 0 || fb_reset_) {
      l->CopyBufferRegion(in_, 0, up_, 0, in_bytes_);
      fb_reset_ = false;
    } else {
      for (size_t i = 0; i < rin_.size(); ++i)
        if (int(i) != fb_in_) l->CopyBufferRegion(in_, rin_[i].offset, up_, rin_[i].offset, rin_[i].bytes);
    }
    if (src0) {
      if (src0->elem_ != elem_ || src0->out_elems_ != rin_[0].elems) throw std::runtime_error("record: GPU hand-off mismatch");
      dv_.transition(src0->out_, S_UA, D3D12_RESOURCE_STATE_COPY_SOURCE);
      l->CopyBufferRegion(in_, rin_[0].offset, src0->out_, 0, UINT64(rin_[0].elems) * elem_);
      dv_.transition(src0->out_, D3D12_RESOURCE_STATE_COPY_SOURCE, S_UA);
    }
    for (const Link& k : links_) {
      dv_.transition(k.src->out_, S_UA, D3D12_RESOURCE_STATE_COPY_SOURCE);
      l->CopyBufferRegion(in_, rin_[k.input].offset, k.src->out_, UINT64(k.src_offset) * elem_, UINT64(rin_[k.input].elems) * elem_);
      dv_.transition(k.src->out_, D3D12_RESOURCE_STATE_COPY_SOURCE, S_UA);
    }
    dv_.transition(in_, D3D12_RESOURCE_STATE_COPY_DEST, S_UA);
    if (have_ts_) l->EndQuery(qheap_, D3D12_QUERY_TYPE_TIMESTAMP, 1);
    dv_.recorder->RecordDispatch(l, op_, table_);
    if (have_ts_) l->EndQuery(qheap_, D3D12_QUERY_TYPE_TIMESTAMP, 2);
    if (readback || fb_in_ >= 0) {
      dv_.transition(out_, S_UA, D3D12_RESOURCE_STATE_COPY_SOURCE);
      if (readback) l->CopyBufferRegion(rb_, 0, out_, 0, out_bytes_);
      if (fb_in_ >= 0) {
        dv_.transition(in_, S_UA, D3D12_RESOURCE_STATE_COPY_DEST);
        l->CopyBufferRegion(in_, rin_[size_t(fb_in_)].offset, out_, UINT64(fb_off_) * elem_, UINT64(rin_[size_t(fb_in_)].elems) * elem_);
        dv_.transition(in_, D3D12_RESOURCE_STATE_COPY_DEST, S_UA);
      }
      dv_.transition(out_, D3D12_RESOURCE_STATE_COPY_SOURCE, S_UA);
    }
    if (have_ts_) {
      l->EndQuery(qheap_, D3D12_QUERY_TYPE_TIMESTAMP, 3);
      l->ResolveQueryData(qheap_, D3D12_QUERY_TYPE_TIMESTAMP, 0, 4, ts_, 0);
    }
  }
  void collect() {
    if (have_ts_) {
      const UINT64* t = reinterpret_cast<const UINT64*>(ts_map_);
      for (int i = 0; i < 3; ++i) gpu_ms[i] = double(t[i + 1] - t[i]) * 1000.0 / double(ts_freq_);
    }
  }
  // converts the read-back output to fp32
  void get_output(float* dst) const {
    if (elem_ == 4) {
      std::memcpy(dst, rb_map_, size_t(out_elems_) * 4);
    } else {
      const uint16_t* h = reinterpret_cast<const uint16_t*>(rb_map_);
      for (UINT i = 0; i < out_elems_; ++i) dst[i] = _cvtsh_ss(h[i]);
    }
  }

 private:
  // Delegation makes the destructor release initialized members if allocation throws in the public constructor.
  Runner(Device& dv, UINT elem) : dv_(dv), elem_(elem) {}
  Device& dv_;
  UINT elem_;
  IDMLCompiledOperator* op_ = nullptr;
  ID3D12DescriptorHeap* heap_ = nullptr;
  ID3D12Resource *persistent_ = nullptr, *fixed_ = nullptr, *temp_ = nullptr, *up_ = nullptr, *in_ = nullptr, *out_ = nullptr, *rb_ = nullptr,
                 *ts_ = nullptr;
  ID3D12QueryHeap* qheap_ = nullptr;
  IDMLBindingTable* table_ = nullptr;
  std::vector<Emitted::In> rin_;
  UINT64 in_bytes_ = 0, out_bytes_ = 0, ts_freq_ = 0;
  UINT out_elems_ = 0;
  uint8_t *up_map_ = nullptr, *rb_map_ = nullptr, *ts_map_ = nullptr;
  bool have_ts_ = false;
  struct Link {
    size_t input;
    Runner* src;
    UINT src_offset;
  };
  std::vector<Link> links_;
  int fb_in_ = -1;
  UINT fb_off_ = 0;
  bool fb_reset_ = false;
};

}  // namespace rvcn::dml
