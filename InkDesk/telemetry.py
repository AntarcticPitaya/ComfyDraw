"""Best-effort, read-only hardware samples for the paired phone console."""
from __future__ import annotations

import csv
import ctypes
import math
import os
import re
import subprocess
import time
from pathlib import Path, PureWindowsPath

import psutil


def _number(value, maximum=None):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if math.isfinite(number) and number >= 0 and (maximum is None or number <= maximum):
        return number
    return None


def _bytes(mib):
    value = _number(mib, 1024 * 1024 * 1024)
    return int(value * 1024 * 1024) if value is not None else None


def _smi(query):
    # Never invoke a shell or discover an executable from a user's current directory.
    if os.name == "nt":
        candidates = (
            Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/nvidia-smi.exe",
            Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "NVIDIA Corporation/NVSMI/nvidia-smi.exe",
        )
    else:
        candidates = (Path("/usr/bin/nvidia-smi"),)
    exe = next((path for path in candidates if path.is_file()), None)
    if not exe:
        return []
    try:
        result = subprocess.run(
            [str(exe), "--query-" + query, "--format=csv,noheader,nounits"],
            capture_output=True, text=True, errors="replace", timeout=2, check=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        return list(csv.reader(result.stdout.splitlines(), skipinitialspace=True))
    except (OSError, subprocess.SubprocessError, csv.Error):
        return []


def _dedicated_memory():
    """Windows WDDM drivers often omit per-process memory in nvidia-smi."""
    if os.name != "nt":
        return {}
    class CounterValue(ctypes.Structure):
        _fields_ = [("status", ctypes.c_uint32), ("value", ctypes.c_int64)]
    class CounterItem(ctypes.Structure):
        _fields_ = [("name", ctypes.c_wchar_p), ("counter", CounterValue)]
    query, counter = ctypes.c_void_p(), ctypes.c_void_p()
    pdh = ctypes.WinDLL("pdh")
    if pdh.PdhOpenQueryW(None, 0, ctypes.byref(query)):
        return {}
    try:
        path = r"\GPU Process Memory(*)\Dedicated Usage"
        if pdh.PdhAddEnglishCounterW(query, path, 0, ctypes.byref(counter)) or pdh.PdhCollectQueryData(query):
            return {}
        size, count = ctypes.c_uint32(), ctypes.c_uint32()
        fmt = 0x400  # PDH_FMT_LARGE
        pdh.PdhGetFormattedCounterArrayW(counter, fmt, ctypes.byref(size), ctypes.byref(count), None)
        if not 0 < size.value <= 8 * 1024 * 1024:
            return {}
        buf = ctypes.create_string_buffer(size.value)
        if pdh.PdhGetFormattedCounterArrayW(counter, fmt, ctypes.byref(size), ctypes.byref(count), buf):
            return {}
        result = {}
        for item in (CounterItem * count.value).from_buffer(buf):
            match = re.match(r"pid_(\d+)_", item.name or "")
            if match and item.counter.status in (0, 1) and item.counter.value > 0:
                pid = int(match[1])
                result[pid] = result.get(pid, 0) + item.counter.value
        return result
    finally:
        pdh.PdhCloseQuery(query)


def _cpu_temperature():
    # Do not substitute ACPI thermal-zone readings for CPU temperatures.
    sensors = getattr(psutil, "sensors_temperatures", None)
    if sensors:
        try:
            for source, rows in sensors().items():
                if source.lower() in {"coretemp", "k10temp", "zenpower", "cpu_thermal"}:
                    temperatures = [_number(row.current, 150) for row in rows]
                    return max((value for value in temperatures if value is not None), default=None)
        except (OSError, psutil.Error, NotImplementedError):
            pass
    return None


def _processes(uuid, total, single_gpu):
    records = {}
    for row in _smi("compute-apps=gpu_uuid,pid,process_name,used_memory"):
        if len(row) < 4 or row[0] != uuid or not row[1].isdecimal():
            continue
        pid = int(row[1])
        # Executable paths may contain commas. Send only the filename.
        name = PureWindowsPath(",".join(row[2:-1])).name[:96]
        memory = _bytes(row[-1])
        records[pid] = dict(pid=pid, name=name or "—", bytes=memory)
    if single_gpu and any(item["bytes"] is None for item in records.values()):
        try:
            memory = _dedicated_memory()
        except (ValueError, OSError, AttributeError):
            memory = {}
        for pid, item in records.items():
            # WDDM counters occasionally report allocations larger than the adapter.
            if item["bytes"] is None and pid in memory and total and memory[pid] <= total:
                item["bytes"] = memory[pid]
    return sorted(records.values(), key=lambda item: item["bytes"] or 0, reverse=True)[:64]


def sample(device=""):
    """Called in a worker thread. Missing sensors are null, never simulated."""
    data = dict(cpu=None, cpuTemp=_cpu_temperature(), gpu=None, gpuTemp=None,
                vram=None, free=None, device="", uptime=None, processes=[])
    try:
        data["uptime"] = max(0, int(time.time() - psutil.boot_time()))
        data["cpu"] = _number(psutil.cpu_percent(interval=0.12), 100)
    except (OSError, psutil.Error):
        pass
    cards = [row for row in _smi("gpu=name,uuid,utilization.gpu,temperature.gpu,memory.total,memory.free")
             if len(row) == 6 and row[1].startswith("GPU-")]
    if not cards:
        return data
    card = next((row for row in cards if row[0].casefold() in device.casefold()), None)
    if card is None:
        if device and "cuda" not in device.lower() or len(cards) > 1 and device:
            return data
        card = cards[0]
    name, uuid, gpu, temp, total, free = card
    data.update(device=name, gpu=_number(gpu, 100), gpuTemp=_number(temp, 150),
                vram=_bytes(total), free=_bytes(free))
    data["processes"] = _processes(uuid, data["vram"], len(cards) == 1)
    return data
