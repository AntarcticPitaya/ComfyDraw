"""Local ComfyUI discovery, UI/API workflow inspection and bounded input editing.

No nodes, scripts, or modules from the chosen installation are imported here.
"""
from __future__ import annotations

import json
import math
import os
import re
import zlib
from collections import defaultdict
from pathlib import Path, PureWindowsPath

MAX_BYTES = 32 * 1024 * 1024
WIDGETS = {"STRING", "BOOLEAN", "INT", "FLOAT", "COMBO"}
VIRTUAL = {"Note", "MarkdownNote", "PrimitiveNode", "Reroute"}
CONTROL = {"fixed", "increment", "decrement", "randomize"}


def _directory(raw: str) -> Path | None:
    name = str(raw or "").strip().strip('"')
    if not name:
        return None
    path = Path(os.path.expandvars(name)).expanduser()
    if path.is_file():
        path = path.parent
    return path.resolve() if path.is_dir() else None


def discover(extra: str = "") -> list[dict]:
    """Probe conventional roots on local drives only, never recurse over a disk."""
    home = Path.home()
    bases = [home, home / "Documents", home / "Desktop", home / "Downloads"]
    if os.name == "nt":
        import ctypes
        kernel = ctypes.windll.kernel32
        mask = kernel.GetLogicalDrives()
        for i in range(26):
            drive = chr(65 + i) + ":/"
            if mask & (1 << i) and kernel.GetDriveTypeW(drive) == 3:
                bases.extend(Path(drive) / name for name in ("", "AI", "Apps", "Tools", "Comfy"))
    candidates = []
    manual = _directory(extra)
    if manual:
        candidates.extend((manual, manual / "ComfyUI", manual / "ComfyUI_windows_portable/ComfyUI"))
    for base in bases:
        candidates.extend((base / "ComfyUI", base / "ComfyUI_windows_portable/ComfyUI"))
    candidates.append(home / "AppData/Local/Programs/ComfyUI/resources/ComfyUI")
    seen, found = set(), []
    for root in candidates:
        if not (root / "main.py").is_file() or not (
            (root / "comfy").is_dir() or (root / "nodes.py").is_file()
        ):
            continue
        root = root.resolve()
        if root in seen:
            continue
        seen.add(root)
        interpreters = [
            base / rel for base in (root, root.parent)
            for rel in (".venv/Scripts/python.exe", "venv/Scripts/python.exe",
                        "python_embeded/python.exe", "python_embedded/python.exe",
                        "python/python.exe", ".venv/bin/python", "venv/bin/python")
        ]
        if root.parent.name == "resources":
            interpreters.append(home / "Documents/ComfyUI/.venv/Scripts/python.exe")
        python = next((str(p) for p in interpreters if p.is_file()), "")
        found.append({"root": str(root), "python": python})
    return found


def _decode_json(raw: bytes) -> dict:
    if len(raw) > MAX_BYTES:
        raise ValueError("工作流 JSON 文件超过 32 MB")
    data = json.loads(raw.decode("utf-8-sig"))
    if isinstance(data, dict) and isinstance(data.get("prompt"), dict):
        data = data["prompt"]
    if isinstance(data, dict) and data:
        if isinstance(data.get("nodes"), list) and data["nodes"]:
            return data
        if all(isinstance(n, dict) and n.get("class_type") and
               isinstance(n.get("inputs"), dict) for n in data.values()):
            return data
    raise ValueError("文件不是有效的 ComfyUI 工作流或 API 格式")


def _png_text(raw: bytes) -> dict[str, list[str]]:
    """Read only ComfyUI metadata, skipping unrelated PNG text chunks."""
    if not raw.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("文件不是 PNG 图片")
    found: dict[str, list[str]] = defaultdict(list)
    offset = 8
    while offset + 12 <= len(raw):
        length = int.from_bytes(raw[offset:offset + 4], "big")
        kind = raw[offset + 4:offset + 8]
        start, end = offset + 8, offset + 8 + length
        if length > MAX_BYTES or end + 4 > len(raw):
            raise ValueError("PNG 图片结构无效或超过 32 MB")
        payload = raw[start:end]
        key = b""
        compressed_text = False
        try:
            if kind == b"tEXt":
                key, value = payload.split(b"\0", 1)
                text_bytes = value
            elif kind == b"zTXt":
                key, compressed = payload.split(b"\0", 1)
                if key.lower() not in (b"workflow", b"prompt"):
                    offset = end + 4
                    if kind == b"IEND": break
                    continue
                if not compressed or compressed[0] != 0:
                    raise ValueError("invalid text compression")
                text_bytes = compressed[1:]
                compressed_text = True
            elif kind == b"iTXt":
                key, rest = payload.split(b"\0", 1)
                if key.lower() not in (b"workflow", b"prompt"):
                    offset = end + 4
                    if kind == b"IEND": break
                    continue
                if len(rest) < 2: raise ValueError("invalid text")
                compressed, method, rest = rest[0], rest[1], rest[2:]
                _, rest = rest.split(b"\0", 1)
                _, text_bytes = rest.split(b"\0", 1)
                if compressed:
                    if method != 0: raise ValueError("invalid text compression")
                    compressed_text = True
            else:
                offset = end + 4
                if kind == b"IEND": break
                continue
            if key.lower() in (b"workflow", b"prompt"):
                if compressed_text:
                    inflater = zlib.decompressobj()
                    text_bytes = inflater.decompress(text_bytes, MAX_BYTES + 1)
                    if (len(text_bytes) > MAX_BYTES or inflater.unconsumed_tail or
                            not inflater.eof):
                        raise ValueError("compressed metadata exceeds limit or is truncated")
                    text_bytes += inflater.flush()
                    if len(text_bytes) > MAX_BYTES:
                        raise ValueError("metadata exceeds limit")
                text = text_bytes.decode("utf-8-sig")
                if text:
                    found[key.decode("ascii").lower()].append(text)
        except (ValueError, UnicodeError, zlib.error) as exc:
            # Bad or unrelated text should not prevent trying the other metadata.
            pass
        offset = end + 4
        if kind == b"IEND":
            break
    return found


def _is_api_prompt(data) -> bool:
    if isinstance(data, dict) and isinstance(data.get("prompt"), dict):
        data = data["prompt"]
    return bool(isinstance(data, dict) and data and all(
        isinstance(node, dict) and node.get("class_type") and isinstance(node.get("inputs"), dict)
        for node in data.values()))


def read_bytes(raw: bytes, filename: str = "workflow.json") -> dict:
    """Parse a JSON workflow or a PNG carrying ComfyUI metadata."""
    if len(raw) > MAX_BYTES:
        raise ValueError("工作流文件超过 32 MB")
    if raw.startswith(b"\x89PNG\r\n\x1a\n") or Path(filename).suffix.lower() == ".png":
        metadata = _png_text(raw)
        # The API prompt matches the locally installed node definitions most
        # closely. Fall back to the UI graph when it is absent or malformed.
        for text in metadata.get("prompt", []):
            try:
                data = json.loads(text)
                if _is_api_prompt(data):
                    return _decode_json(json.dumps(data, ensure_ascii=False).encode("utf-8"))
            except (ValueError, TypeError):
                continue
        for text in metadata.get("workflow", []):
            try:
                data = json.loads(text)
                return _decode_json(json.dumps(data, ensure_ascii=False).encode("utf-8"))
            except (ValueError, TypeError):
                continue
        raise ValueError("PNG 中没有可用的 ComfyUI workflow 或 API prompt")
    return _decode_json(raw)


def _read(path: Path) -> dict:
    with Path(path).open("rb") as stream:
        raw = stream.read(MAX_BYTES + 1)
    return read_bytes(raw, str(path))


def catalog(root: str, extra: str = "") -> dict[str, Path]:
    """Name → resolved local file; callers accept only names from this mapping."""
    sources = []
    if custom := _directory(extra):
        sources.append(("自选", custom, True))
    if base := _directory(root):
        sources.extend([
            ("ComfyUI", base / "user/default/workflows", True),
            ("ComfyUI", base / "workflows", True),
            ("ComfyUI", base, False),
        ])
        sources.extend((p.name, p, True) for p in base.glob("*-API") if p.is_dir())
    desktop = Path.home() / "Desktop/AI绘画/工作流"
    sources.append(("桌面", desktop, True))
    result, seen = {}, set()
    for label, folder, recurse in sources:
        if not folder.is_dir():
            continue
        folder = folder.resolve()
        candidates = folder.glob("**/*" if recurse else "*")
        for path in sorted(p for p in candidates if p.suffix.lower() in (".json", ".png")):
            rel = path.relative_to(folder)
            if any(part.startswith((".", "_")) for part in rel.parts[:-1]):
                continue
            try:
                resolved = path.resolve()
                if resolved in seen or not resolved.is_relative_to(folder) or not resolved.is_file():
                    continue
                seen.add(resolved)
                _read(resolved)
            except (OSError, ValueError, RecursionError, RuntimeError):
                continue
            name = f"{label} / {rel.with_suffix('').as_posix()}"
            key = name
            index = 2
            while key in result:
                key = f"{name} ({index})"
                index += 1
            result[key] = resolved
    return result


# Fallback for older workflow JSON that has unlabelled widget arrays, offline.
# Live node definitions or the names embedded in the UI always take precedence.
OFFLINE = {
    "KSampler": "seed steps cfg sampler_name scheduler denoise",
    "KSamplerAdvanced": "add_noise noise_seed steps cfg sampler_name scheduler start_at_step end_at_step return_with_leftover_noise",
    "LoraLoader": "lora_name strength_model strength_clip",
    "LoraLoaderModelOnly": "lora_name strength_model",
    "CLIPTextEncode": "text",
    "CLIPTextEncodeSDXL": "width height crop_w crop_h target_width target_height text_g text_l",
    "CLIPTextEncodeFlux": "clip_l t5xxl guidance",
    "TextEncodeQwenImage21": "prompt negative_prompt resolution",
    "CheckpointLoaderSimple": "ckpt_name",
    "CheckpointLoader": "config_name ckpt_name",
    "UNETLoader": "unet_name weight_dtype",
    "UnetLoaderGGUF": "unet_name",
    "CLIPLoader": "clip_name type device",
    "DualCLIPLoader": "clip_name1 clip_name2 type device",
    "VAELoader": "vae_name",
    "EmptyLatentImage": "width height batch_size",
    "EmptySD3LatentImage": "width height batch_size",
    "LoadImage": "image",
    "LoadImageMask": "image channel",
    "SaveImage": "filename_prefix",
    "ImageScale": "upscale_method width height crop",
    "ImageScaleBy": "upscale_method scale_by",
    "ImageScaleToTotalPixels": "upscale_method megapixels resolution_steps",
    "LatentUpscaleBy": "upscale_method scale_by",
    "UpscaleModelLoader": "model_name",
    "ModelPatchLoader": "name",
    "QwenImageDiffsynthControlnet": "strength",
    "ConditioningSetAreaPercentage": "width height x y strength",
    "ConditioningSetArea": "width height x y strength",
    "ControlNetLoader": "control_net_name",
    "ControlNetApplyAdvanced": "strength start_percent end_percent",
    "DWPreprocessor": "detect_hand detect_body detect_face resolution bbox_detector pose_estimator scale_stick_for_xinsr_cn",
    "CannyEdgePreprocessor": "low_threshold high_threshold resolution",
    "FaceSwapMini": "face_index paste_back blend",
    "LoadBackgroundRemovalModel": "bg_removal_name",
    "ImageCompositeMasked": "x y resize_source",
    "UltralyticsDetectorProvider": "model_name",
    "VAEEncodeForInpaint": "grow_mask_by",
    "ImageAddNoise": "seed strength",
    "ImageSharpen": "sharpen_radius sigma alpha",
    "RandomNoise": "noise_seed",
    "KSamplerSelect": "sampler_name",
    "BasicScheduler": "scheduler steps denoise",
    "FluxGuidance": "guidance",
    "ModelSamplingAuraFlow": "shift sampling",
    "ModelSamplingSD3": "shift",
    "CFGGuider": "cfg",
    "PrimitiveInt": "value",
    "PrimitiveFloat": "value",
    "PrimitiveBoolean": "value",
    "PrimitiveStringMultiline": "value",
    "PrimitiveString": "value",
    "StringConcatenate": "string_a string_b delimiter",
    "TextEncodeQwenImageEditPlus": "prompt",
    "CLIPVisionEncode": "crop",
    "ManualSigmas": "sigmas",
    "EmptyFlux2LatentImage": "width height batch_size",
    "ImageFromBatch": "batch_index length",
    "CFGNorm": "strength",
}


def _schema(schema: dict) -> dict:
    """Return ordered {name: (type string or options array, attributes)}."""
    result = {}
    for group in ("required", "optional"):
        entries = schema.get("input", {}).get(group) or {}
        order = schema.get("input_order", {}).get(group) or []
        for name in dict.fromkeys([*order, *entries]):
            spec = entries.get(name)
            if isinstance(spec, (list, tuple)) and spec:
                props = spec[1] if len(spec) > 1 and isinstance(spec[1], dict) else {}
                result[name] = (spec[0], props)
    return result


def _widgets(node, specs, warnings):
    raw = node.get("widgets_values") or []
    if isinstance(raw, dict):
        return {k: v for k, v in raw.items() if not specs or k in specs}
    if not isinstance(raw, list) or not raw:
        return {}
    cls = node["type"]
    if "power lora loader" in cls.lower():
        entries = [item for item in raw if isinstance(item, dict) and "lora" in item and "strength" in item]
        if entries:
            return {f"lora_{index}": item for index, item in enumerate(entries, 1)}
    labels = [i["name"] for i in node.get("inputs", []) if i.get("widget") and
              i.get("name") and not str(i.get("type")).startswith("COMFY_AUTOGROW")]
    live = [name for name, (typ, props) in specs.items() if not props.get("forceInput")
            and (isinstance(typ, list) or isinstance(typ, str) and
                 (typ in WIDGETS or typ == "COMFY_DYNAMICCOMBO_V3"))]
    canonical = live or OFFLINE.get(cls, "").split()
    names = labels or canonical
    # Some saved nodes list only widgets converted into sockets alongside true links.
    if set(labels).issubset(canonical) and len(canonical) > len(labels) and len(raw) > len(labels):
        names = canonical
    if not names:
        warnings.append(f"#{node['id']} {cls} 的控件没有名称，请连接 ComfyUI 或导出 API 格式")
    values = {}
    pos = 0
    for idx, name in enumerate(names):
        if pos >= len(raw):
            break
        values[name] = raw[pos]
        pos += 1
        typ, opts = specs.get(name, (None, {}))
        if typ == "COMFY_DYNAMICCOMBO_V3":
            nested = _combo_specs(name, opts, values[name])
            specs.update(nested)
            names[idx + 1:idx + 1] = [
                child for child, (child_type, props) in nested.items()
                if child not in names and not props.get("forceInput") and
                (isinstance(child_type, list) or child_type in WIDGETS)
            ]
        # The UI serializes the seed's post-generation mode as an extra widget.
        if (name in ("seed", "noise_seed") or cls == "PrimitiveInt" or opts.get("control_after_generate")) and (
            pos < len(raw) and isinstance(raw[pos], str) and raw[pos] in CONTROL
        ):
            pos += 1
    if pos < len(raw) and cls not in {"LoadImage", "LoadImageMask", "TextEncodeQwenImage21"} and names:
        warnings.append(f"#{node['id']} {cls} 有未映射控件，建议使用 API 格式")
    return values


def _combo_specs(name, props, value):
    for option in props.get("options", []):
        if isinstance(option, dict) and option.get("key") == value:
            selected = _schema({"input": option.get("inputs", {})})
            return {name + "." + child: spec for child, spec in selected.items()}
    return {}


def _link(item):
    if isinstance(item, list):
        return item[:3]
    return item["id"], item["origin_id"], item["origin_slot"]


def _flatten(data, warnings):
    """Inline each subgraph instance, preserving input overrides and output ports."""
    definitions = {s["id"]: s for s in (data.get("definitions") or {}).get("subgraphs", [])}
    if not definitions:
        return data
    nodes, links = [], []

    def visit(scope, prefix="", parent=None, overrides=None, chain=()):
        if len(chain) > 24 or len(nodes) + len(scope["nodes"]) > 20_000:
            raise ValueError("工作流子图过多或嵌套过深")
        source = {str(n["id"]): n for n in scope["nodes"]}
        nested = {k for k, n in source.items() if n["type"] in definitions and n.get("mode") not in (2, 4)}
        in_id = str((scope.get("inputNode") or {}).get("id", -10))
        out_id = str((scope.get("outputNode") or {}).get("id", -20))
        direct = {}
        if parent is not None:
            outer = {i["name"]: i for i in parent.get("inputs", [])}
            raw = parent.get("widgets_values") or []
            proxies = (parent.get("properties") or {}).get("proxyWidgets") or []
            default = dict(overrides or {})
            if isinstance(raw, dict):
                default.update(raw)
            elif proxies and len(proxies) == len(raw):
                for (key, name), value in zip(proxies, raw):
                    if value is None or name == "control_after_generate":
                        continue
                    if str(key) == "-1":
                        default[name] = value
                    else:
                        direct.setdefault(str(key), {})[name] = value
            elif raw:
                widgets = [i["name"] for i in scope.get("inputs", []) if i.get("type") in WIDGETS]
                if len(widgets) == len(raw):
                    default.update(zip(widgets, raw))
                else:
                    warnings.append(f"子图 #{prefix[:-1]} 的部分外部控件未映射，请核对或导出 API 格式")
            for slot, port in enumerate(scope.get("inputs", [])):
                name = port["name"]
                link = outer.get(name, {}).get("link")
                uid = f"{prefix}@in{slot}"
                if link is None and default.get(name) is not None:
                    nodes.append({"id": uid, "type": "PrimitiveNode", "widgets_values": [default[name]]})
                else:
                    nodes.append({"id": uid, "type": "Reroute", "inputs": [{"link": link}]})
        outputs = {}
        for item in scope.get("links") or []:
            index, origin, slot = _link(item)
            uid = prefix + str(origin)
            if str(origin) in nested:
                uid, slot = f"{uid}:@out{slot}", 0
            elif parent is not None and str(origin) == in_id:
                uid, slot = f"{prefix}@in{slot}", 0
            links.append([prefix + str(index), uid, slot])
            if isinstance(item, dict) and str(item.get("target_id")) == out_id:
                outputs[item["target_slot"]] = index
            elif isinstance(item, list) and len(item) > 4 and str(item[3]) == out_id:
                outputs[item[4]] = index
        if parent is not None:
            for slot, port in enumerate(scope.get("outputs", [])):
                target = outputs.get(slot, (port.get("linkIds") or [None])[0])
                link = prefix + str(target) if target is not None else None
                nodes.append({"id": f"{prefix}@out{slot}", "type": "Reroute", "inputs": [{"link": link}]})
        for key, node in source.items():
            ports = [dict(i, link=prefix + str(i["link"])) if i.get("link") is not None else i
                     for i in node.get("inputs") or []]
            new = dict(node, id=prefix + key, inputs=ports)
            cls = node["type"]
            if key in nested:
                if cls in chain:
                    raise ValueError("子图定义存在循环引用，请导出 API 格式")
                visit(definitions[cls], new["id"] + ":", new, direct.get(key), (*chain, cls))
            else:
                new["_overrides"] = direct.get(key, {})
                nodes.append(new)

    visit(data)
    return {"nodes": nodes, "links": links}


def _convert(data: dict, info: dict, warnings: list) -> dict:
    if not isinstance(data.get("nodes"), list):
        return data
    data = _flatten(data, warnings)
    nodes = {str(node["id"]): node for node in data["nodes"]}
    if len(nodes) != len(data["nodes"]):
        raise ValueError("工作流包含重复的节点 ID")
    links = {}
    for item in data.get("links") or []:
        index, origin, slot = _link(item)
        links[str(index)] = (str(origin), int(slot))

    def resolve(index):
        visited = set()
        while index is not None:
            if str(index) in visited:
                warnings.append("工作流连线存在循环，已跳过无法解析的输入")
                return None
            visited.add(str(index))
            origin, slot = links.get(str(index), ("", 0))
            src = nodes.get(origin)
            if not src:
                warnings.append(f"工作流连线 {index} 的源节点不存在，已跳过该输入")
                return None
            if src.get("mode") == 2:
                return None
            cls = src["type"]
            if cls == "PrimitiveNode":
                return (src.get("widgets_values") or [None])[0]
            sockets = src.get("inputs") or []
            if cls == "Reroute":
                index = sockets[0].get("link") if sockets else None
            elif src.get("mode") == 4:
                outputs = src.get("outputs") or []
                typ = outputs[slot].get("type") if 0 <= slot < len(outputs) else None
                matches = [i for i in sockets if i.get("link") is not None and
                           (typ in (None, "*") or i.get("type") in (typ, "*"))]
                if not matches:
                    # A disabled optional source is an unplugged socket, not an
                    # error. Required consumers are checked by ComfyUI itself.
                    return None
                index = (sockets[slot] if 0 <= slot < len(sockets) and sockets[slot] in matches
                         else matches[0])["link"]
            elif cls in VIRTUAL:
                return None
            else:
                return [origin, slot]
        return None

    graph = {}
    for uid, node in nodes.items():
        cls = node["type"]
        if cls in VIRTUAL or node.get("mode") in (2, 4):
            continue
        schema = info.get(cls) or {}
        inputs = _widgets(node, _schema(schema), warnings)
        inputs.update(node.get("_overrides", {}))
        for socket in node.get("inputs") or []:
            if socket.get("name") and socket.get("link") is not None:
                value = resolve(socket["link"])
                if value is not None:
                    inputs[socket["name"]] = value
        title = node.get("title") or schema.get("display_name") or cls
        graph[uid] = {"class_type": cls, "inputs": inputs, "_meta": {"title": title}}
    if not graph:
        raise ValueError("工作流没有可执行节点")
    return graph


def _prune_to_outputs(graph: dict, info: dict, warnings: list) -> dict:
    """Keep branches feeding explicitly identified ComfyUI output nodes."""
    outputs = [uid for uid, node in graph.items()
               if (info.get(node.get("class_type")) or {}).get("output_node") is True]
    if not outputs:
        return graph

    parents = defaultdict(set)

    def refs(value):
        if not isinstance(value, list):
            return
        if (len(value) == 2 and isinstance(value[1], int) and not isinstance(value[1], bool)
                and str(value[0]) in graph):
            yield str(value[0])
            return
        for item in value:
            yield from refs(item)

    for uid, node in graph.items():
        for name, value in (node.get("inputs") or {}).items():
            schema = (info.get(node.get("class_type")) or {}).get("input") or {}
            scalar = False
            for group in ("required", "optional"):
                spec = (schema.get(group) or {}).get(name)
                if isinstance(spec, (list, tuple)) and spec:
                    kind = spec[0]
                    scalar = isinstance(kind, list) or isinstance(kind, str) and (
                        kind in WIDGETS or kind == "COMFY_DYNAMICCOMBO_V3")
                    if scalar:
                        break
            if not scalar:
                parents[uid].update(refs(value))

    keep = set(outputs)
    stack = list(outputs)
    while stack:
        uid = stack.pop()
        for parent in parents.get(uid, ()):
            if parent not in keep:
                keep.add(parent)
                stack.append(parent)
    pruned = {uid: node for uid, node in graph.items() if uid in keep}
    removed = len(graph) - len(pruned)
    if removed:
        warnings.append(f"已忽略 {removed} 个未连接到工作流输出的节点")
    return pruned


def _prompt_roles(graph):
    """Trace branches upstream instead of assuming the second text is negative."""
    roles = defaultdict(set)
    stack = []
    for node in graph.values():
        for name, value in node["inputs"].items():
            if name in ("positive", "negative") and isinstance(value, list) and value:
                stack.append((str(value[0]), name))
    while stack:
        uid, role = stack.pop()
        if role in roles[uid] or uid not in graph:
            continue
        roles[uid].add(role)
        node = graph[uid]
        for name, value in node["inputs"].items():
            if isinstance(value, list) and value and name not in (
                "positive", "negative", "clip", "model", "vae", "latent_image", "image", "mask",
            ):
                stack.append((str(value[0]), role))
    return roles


def _role(cls, title, name, roles):
    if name in {"negative_prompt", "negative", "negative_text", "text_negative"}:
        return "negative"
    if name in {"positive_prompt", "positive", "positive_text", "text_positive"}:
        return "positive"
    if name in {"prompt", "text", "text_g", "text_l", "clip_l", "t5xxl", "string", "value"} and (
        roles or "textencode" in cls.lower() or "prompt" in cls.lower() or name == "prompt"
    ):
        if len(roles) == 1:
            return next(iter(roles))
        return "negative" if re.search(r"negative|反向|负面|负向", title, re.I) else "positive"
    if "lora" in name.lower() or "lora" in cls.lower() and name not in {"model", "clip"}:
        return "lora"
    if name in {"image", "image_name"} and "load" in cls.lower():
        return "image"
    if name in {"ckpt_name", "unet_name", "model_name"}:
        return "model"
    if name in {"seed", "noise_seed"}:
        return "seed"
    if name in {"width", "height"} and ("latent" in cls.lower() or cls in {"ImageScale", "EmptyImage"}):
        return name
    if name in {"batch_size", "steps", "cfg", "denoise", "sampler_name", "scheduler"}:
        return name
    return None


_PRIVATE = re.compile(
    r"(^|_)(key|api_key|token|secret|password|command|cmd|script|code|executable|url|path|dir|directory|filename|filename_prefix)($|_)",
    re.I,
)


def _inspect(graph, info, warnings):
    roles = _prompt_roles(graph)
    fields = []
    missing = set()
    for uid, node in graph.items():
        cls, inputs = node["class_type"], node["inputs"]
        schema = info.get(cls) or {}
        title = (node.get("_meta") or {}).get("title") or schema.get("display_name") or cls
        if info and cls not in info:
            missing.add(cls)
        specs = _schema(schema)
        for name, value in inputs.items():
            if isinstance(value, dict) and "lora" in cls.lower() and "lora" in value:
                for key, kind in (("on", "bool"), ("lora", "string"), ("strength", "float"),
                                  ("strengthTwo", "float"), ("strength_clip", "float")):
                    if not isinstance(value.get(key), (str, int, float, bool)):
                        continue
                    field = dict(id=f"{uid}:{name}.{key}", node=uid, title=title,
                                 name=f"{name}.{key}", value=value[key], type=kind, role="lora")
                    if key == "lora":
                        opts = _schema(info.get("LoraLoader", {})).get("lora_name", (None, {}))
                        choices = opts[0] if isinstance(opts[0], list) else opts[1].get("options")
                        if choices:
                            field.update(type="choice", options=choices)
                    fields.append(field)
                continue
            if not isinstance(value, (bool, int, float, str)) or _PRIVATE.search(name):
                continue
            typ, props = specs.get(name, (None, {}))
            if typ == "COMFY_DYNAMICCOMBO_V3":
                specs.update(_combo_specs(name, props, value))
                # Changing the discriminator would also require rebuilding all
                # dependent inputs and edges. Expose only the selected branch.
                continue
            if props.get("password") or props.get("sensitive") or props.get("forceInput"):
                continue
            choices = typ if isinstance(typ, list) else props.get("options")
            role = _role(cls, title, name, roles[uid])
            if role in {"positive", "negative"} and not isinstance(value, str):
                role = None
            if isinstance(choices, list):
                kind = "choice"
            elif isinstance(typ, str) and typ in {"INT", "FLOAT", "BOOLEAN", "STRING"}:
                kind = {"INT": "int", "FLOAT": "float", "BOOLEAN": "bool", "STRING": "string"}[typ]
            elif isinstance(value, bool):
                kind = "bool"
            elif isinstance(value, (int, float)):
                kind = "float" if (isinstance(value, float) or name in {
                    "strength", "strength_model", "strength_clip", "denoise", "cfg", "scale_by",
                }) else "int"
            else:
                kind = "string"
            field = dict(id=f"{uid}:{name}", node=uid, title=title, name=name, value=value, type=kind)
            if role:
                field["role"] = role
            if kind == "choice":
                field["options"] = [v for v in choices if isinstance(v, (str, int, float, bool))]
                if value not in field["options"] and role != "image":
                    warnings.append(f"#{uid} {name} 的选项在当前环境不可用，请重新选择")
            for attr in ("min", "max", "step"):
                bound = props.get(attr)
                if isinstance(bound, (int, float)) and math.isfinite(bound):
                    field[attr] = bound
            fields.append(field)
    return {"fields": fields, "warnings": warnings, "missing": sorted(missing)}


def _load(path, info):
    warnings = []
    info = info or {}
    if not info:
        warnings.append("离线预览：连接 ComfyUI 后可校验节点、模型及选项")
    try:
        graph = _convert(_read(path), info, warnings)
        graph = _prune_to_outputs(graph, info, warnings)
        return graph, _inspect(graph, info, warnings)
    except (TypeError, KeyError, IndexError, AttributeError, RecursionError, OverflowError) as exc:
        raise ValueError("无法解析节点或连线，请从 ComfyUI 导出 API 格式后重试") from exc


def inspect_workflow(path: Path, info: dict) -> dict:
    """Describe only scalar controls. Links, hidden inputs and paths are not editable."""
    return _load(path, info)[1]


def _validate(field, value):
    key = field["id"]
    kind = field["type"]
    if not isinstance(value, (str, bool, int, float)) or isinstance(value, str) and len(value) > 160_000:
        raise ValueError(f"{key} 参数格式无效或过长")
    if kind == "bool":
        if not isinstance(value, bool):
            raise ValueError(f"{key} 需要开关值")
    elif kind in {"int", "float"}:
        try:
            if isinstance(value, bool) or kind == "int" and isinstance(value, float) and not value.is_integer():
                raise ValueError()
            value = int(value) if kind == "int" else float(value)
            if not math.isfinite(value) or not field.get("min", -math.inf) <= value <= field.get("max", math.inf):
                raise ValueError()
        except (ValueError, OverflowError) as exc:
            raise ValueError(f"{key} 数值格式错误或超出允许范围") from exc
    elif kind == "choice" and field.get("role") != "image":
        for choice in field["options"]:
            if str(choice) == str(value):
                return choice
        raise ValueError(f"{key} 选项无效，请刷新节点信息")
    elif not isinstance(value, str):
        raise ValueError(f"{key} 需要文本")
    elif field.get("role") in {"image", "lora", "model"}:
        file = PureWindowsPath(value)
        if not value.strip() or file.anchor or ":" in value or "\x00" in value or ".." in file.parts:
            raise ValueError(f"{key} 只接受相对文件名")
    return value


def compile_workflow(path: Path, info: dict, values: dict) -> dict:
    """Re-read the trusted local file. Never accept a replacement graph or link."""
    graph, view = _load(path, info)
    if view["missing"]:
        raise ValueError("缺少 ComfyUI 节点：" + "、".join(view["missing"]))
    if not isinstance(values, dict):
        raise ValueError("参数必须是对象")
    fields = {f["id"]: f for f in view["fields"]}
    for key, value in values.items():
        if key not in fields:
            raise ValueError("工作流已改变，或包含不可编辑的参数，请重新载入")
        field = fields[key]
        target = graph[field["node"]]["inputs"]
        name = field["name"]
        if name not in target and field.get("role") == "lora" and "." in name:
            parent, name = name.rsplit(".", 1)
            target = target[parent]
        target[name] = _validate(field, value)
    return graph
