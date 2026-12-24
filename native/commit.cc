// GPL-3.0-or-later. Synchronous primitives used only on the I/O worker.
#include <napi.h>
#include <cerrno>
#include <string>
#ifdef __APPLE__
#include <stdio.h>
#include <sys/attr.h>
#include <unistd.h>
#include <sys/mount.h>
#elif defined(__linux__)
#include <fcntl.h>
#include <linux/fs.h>
#include <sys/syscall.h>
#include <sys/vfs.h>
#include <unistd.h>
#elif defined(_WIN32)
#include <windows.h>
#endif

namespace {
Napi::Value describe(const Napi::CallbackInfo& info) {
  auto result = Napi::Object::New(info.Env());
  bool exclusive = false, fat = false, exfat = false;
#ifdef __APPLE__
  const auto root = info[0].As<Napi::String>().Utf8Value();
  struct statfs fs = {};
  if (statfs(root.c_str(), &fs) == 0 && (fs.f_flags & MNT_LOCAL)) {
    const std::string type(fs.f_fstypename);
    fat = type == "msdos";
    exfat = type == "exfat";
    struct attrlist request = {};
    request.bitmapcount = ATTR_BIT_MAP_COUNT;
    request.volattr = ATTR_VOL_INFO | ATTR_VOL_CAPABILITIES;
    struct { uint32_t size; vol_capabilities_attr_t caps; } response = {};
    if (getattrlist(root.c_str(), &request, &response, sizeof(response), 0) == 0) {
      const auto index = VOL_CAPABILITIES_INTERFACES;
      exclusive = (response.caps.valid[index] & response.caps.capabilities[index] &
                   VOL_CAP_INT_RENAME_EXCL) != 0;
    }
  }
#elif defined(__linux__) && defined(SYS_renameat2)
  struct statfs fs = {};
  const auto root = info[0].As<Napi::String>().Utf8Value();
  if (statfs(root.c_str(), &fs) == 0) {
    const auto type = static_cast<uint32_t>(fs.f_type);
    fat = type == 0x4d44;
    exfat = type == 0x2011bab0;
    // FAT, exFAT, ext, btrfs, XFS, overlay, tmpfs and NTFS3.
    exclusive = fat || exfat || type == 0xef53 || type == 0x9123683e ||
                type == 0x58465342 || type == 0x794c7630 || type == 0x01021994 ||
                type == 0x7366746e;
  }
#elif defined(_WIN32)
  const auto root = info[0].As<Napi::String>().Utf16Value();
  wchar_t volume[MAX_PATH] = {}, format[MAX_PATH] = {};
  if (GetVolumePathNameW(reinterpret_cast<LPCWSTR>(root.c_str()), volume, MAX_PATH) &&
      GetDriveTypeW(volume) != DRIVE_REMOTE &&
      GetVolumeInformationW(volume, nullptr, 0, nullptr, nullptr, nullptr, format, MAX_PATH)) {
    const std::wstring type(format);
    fat = type == L"FAT" || type == L"FAT32";
    exfat = type == L"exFAT" || type == L"EXFAT";
    exclusive = fat || exfat || type == L"NTFS" || type == L"ReFS";
  }
#endif
  result.Set("exclusive", exclusive);
  result.Set("fat", fat);
  result.Set("exfat", exfat);
  return result;
}

Napi::Value move(const Napi::CallbackInfo& info) {
  auto status = [&](const std::string& code) { return Napi::String::New(info.Env(), code); };
#ifdef _WIN32
  const auto source = info[0].As<Napi::String>().Utf16Value();
  const auto dest = info[1].As<Napi::String>().Utf16Value();
  // Neither replacement nor cross-volume copy is permitted.
  if (MoveFileExW(reinterpret_cast<LPCWSTR>(source.c_str()),
                  reinterpret_cast<LPCWSTR>(dest.c_str()), 0)) return status("ok");
  const DWORD error = GetLastError();
  if (error == ERROR_FILE_EXISTS || error == ERROR_ALREADY_EXISTS) return status("exists");
  if (error == ERROR_NOT_SUPPORTED || error == ERROR_INVALID_FUNCTION) return status("unsupported");
  return status("Windows error " + std::to_string(error));
#else
  const auto source = info[0].As<Napi::String>().Utf8Value();
  const auto dest = info[1].As<Napi::String>().Utf8Value();
#ifdef __APPLE__
  if (renamex_np(source.c_str(), dest.c_str(), RENAME_EXCL) == 0) return status("ok");
#elif defined(__linux__) && defined(SYS_renameat2)
  if (syscall(SYS_renameat2, AT_FDCWD, source.c_str(), AT_FDCWD, dest.c_str(),
              RENAME_NOREPLACE) == 0) return status("ok");
#else
  return status("unsupported");
#endif
  const int error = errno;
  if (error == EEXIST) return status("exists");
  if (error == ENOTSUP || error == ENOSYS) return status("unsupported");
  return status("OS error " + std::to_string(error));
#endif
}

Napi::Object init(Napi::Env env, Napi::Object exports) {
  exports.Set("describe", Napi::Function::New(env, describe));
  exports.Set("move", Napi::Function::New(env, move));
  return exports;
}
}  // namespace
NODE_API_MODULE(rocksync_commit, init)
