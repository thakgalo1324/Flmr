"""Find or stop ONE private MT5 terminal by its full exe path, without PowerShell.

usage: procs.py count|kill <absolute terminal64.exe>   (prints the number of matches)
"""
import ctypes
import ntpath
import sys


def norm(path):
    path = str(path).replace("/", "\\")
    if path.startswith("\\\\?\\"):
        path = path[4:]
    return ntpath.normcase(ntpath.normpath(path))


def main(action, exe):
    from ctypes import wintypes as w

    class Entry(ctypes.Structure):
        _fields_ = [("dwSize", w.DWORD), ("cntUsage", w.DWORD), ("pid", w.DWORD),
                    ("heap", ctypes.c_size_t), ("module", w.DWORD), ("threads", w.DWORD),
                    ("parent", w.DWORD), ("priority", w.LONG), ("flags", w.DWORD),
                    ("name", w.WCHAR * 260)]

    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateToolhelp32Snapshot.argtypes, k.CreateToolhelp32Snapshot.restype = [w.DWORD, w.DWORD], w.HANDLE
    k.Process32FirstW.argtypes = k.Process32NextW.argtypes = [w.HANDLE, ctypes.POINTER(Entry)]
    k.OpenProcess.argtypes, k.OpenProcess.restype = [w.DWORD, w.BOOL, w.DWORD], w.HANDLE
    k.QueryFullProcessImageNameW.argtypes = [w.HANDLE, w.DWORD, w.LPWSTR, ctypes.POINTER(w.DWORD)]
    k.TerminateProcess.argtypes = [w.HANDLE, w.UINT]
    k.WaitForSingleObject.argtypes = [w.HANDLE, w.DWORD]
    k.CloseHandle.argtypes = [w.HANDLE]

    snap = k.CreateToolhelp32Snapshot(2, 0)
    if not snap or snap == ctypes.c_void_p(-1).value:
        raise OSError("Cannot list processes")
    count, entry = 0, Entry()
    entry.dwSize = ctypes.sizeof(entry)
    try:
        more = k.Process32FirstW(snap, ctypes.byref(entry))
        while more:
            if entry.name.lower() == "terminal64.exe":
                # QUERY_LIMITED_INFORMATION, plus TERMINATE | SYNCHRONIZE only when stopping
                handle = k.OpenProcess(0x1000, False, entry.pid)
                if handle:
                    size = w.DWORD(32768)
                    image = ctypes.create_unicode_buffer(size.value)
                    same = (k.QueryFullProcessImageNameW(handle, 0, image, ctypes.byref(size))
                            and norm(image.value) == norm(exe))
                    k.CloseHandle(handle)
                    if same:
                        count += 1
                        if action == "kill":
                            target = k.OpenProcess(0x0001 | 0x00100000, False, entry.pid)
                            if not target or not k.TerminateProcess(target, 0):
                                raise OSError("Access denied stopping MT5")
                            k.WaitForSingleObject(target, 5000)
                            k.CloseHandle(target)
            more = k.Process32NextW(snap, ctypes.byref(entry))
    finally:
        k.CloseHandle(snap)
    return count


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] not in ("count", "kill") or sys.platform != "win32":
        sys.exit("usage (Windows): procs.py count|kill <terminal64.exe>")
    print(main(sys.argv[1], sys.argv[2]))
