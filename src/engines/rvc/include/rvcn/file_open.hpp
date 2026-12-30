// rvc-native: opening a file whose path came through the C API.
//
// Paths are UTF-8 on every platform.  fopen() of the Windows C runtime reads a narrow path in the ANSI code page, so a
// path with a character outside ASCII (a Japanese user name, for example) would not be found.
#pragma once
#include <cstdio>
#include <string>
#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <wchar.h>
#endif

namespace rvcn {

// Binary reading; null on failure (also for a path that is not valid UTF-8).
inline std::FILE* open_read(const std::string& path) {
#if defined(_WIN32)
  const int size = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path.c_str(), -1, nullptr, 0);
  if (size <= 0) return nullptr;
  std::wstring wide(size_t(size), L'\0');
  if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path.c_str(), -1, wide.data(), size) != size) return nullptr;
  return _wfopen(wide.c_str(), L"rb");
#else
  return std::fopen(path.c_str(), "rb");
#endif
}

}  // namespace rvcn
