// Paths of the C API are UTF-8: a folder with characters outside ASCII has to work, also on Windows.
#include <cstdio>
#include <filesystem>
#include <string>
#include "rvcn/file_open.hpp"
#include "rvcn/rvcn.h"

namespace fs = std::filesystem;

static int failures = 0;
static void check(bool ok, const char* what) {
  if (!ok) std::fprintf(stderr, "FAILED: %s\n", what), ++failures;
}
static std::string utf8(const fs::path& path) {
  const std::u8string text = path.u8string();
  return {reinterpret_cast<const char*>(text.data()), text.size()};
}

int main() {
  const fs::path dir = fs::temp_directory_path() / fs::path(u8"rvcn-太郎-é-음성-\U0001F3A4");
  fs::remove_all(dir);
  fs::create_directories(dir);
  const fs::path file = dir / fs::path(u8"声.pth");
  {
    std::FILE* out =
#if defined(_WIN32)
        _wfopen(file.c_str(), L"wb");
#else
        std::fopen(file.c_str(), "wb");
#endif
    check(out != nullptr, "the test file is created");
    if (!out) return 1;
    for (int i = 0; i < 64; ++i) std::fputc(i, out);
    std::fclose(out);
  }
  std::FILE* in = rvcn::open_read(utf8(file));
  check(in != nullptr, "a path outside ASCII is opened");
  if (in) {
    char data[80];
    check(std::fread(data, 1, sizeof data, in) == 64 && data[63] == 63, "the content is read in binary mode");
    std::fclose(in);
  }
  check(!rvcn::open_read(utf8(dir / "missing")), "a missing file gives null");

  // Through the C API: the file is opened and then refused because of its content.
  rvcn_model_info model;
  check(rvcn_probe_model(utf8(file).c_str(), &model) == RVCN_ERR_LOAD &&
            std::string(rvcn_last_error(nullptr)).find("cannot open") == std::string::npos,
        "rvcn_probe_model opens the file");
  rvcn_index_info index;
  check(rvcn_probe_index(utf8(file).c_str(), &index) == RVCN_ERR_LOAD &&
            std::string(rvcn_last_error(nullptr)).find("cannot open") == std::string::npos,
        "rvcn_probe_index opens the file");
  fs::remove_all(dir);
  std::puts(failures ? "file_open: failed" : "file_open: ok");
  return failures != 0;
}
