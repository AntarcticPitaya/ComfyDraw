"""Offline exercises only. Nothing is sent to ComfyUI and no nodes are executed."""
import json
import struct
import tempfile
import unittest
import zlib
from pathlib import Path
from unittest.mock import patch

from workflows import catalog, compile_workflow, discover, inspect_workflow


class WorkflowTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.path = self.base / "test.json"

    def write(self, graph):
        self.path.write_text(json.dumps(graph), encoding="utf-8-sig")

    @staticmethod
    def png_chunk(kind, payload):
        body = kind + payload
        return struct.pack(">I", len(payload)) + body + struct.pack(">I", zlib.crc32(body) & 0xffffffff)

    def png(self, text_chunk):
        signature = b"\x89PNG\r\n\x1a\n"
        header = struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0)
        pixels = zlib.compress(b"\0\0\0\0\xff")
        return (signature + self.png_chunk(b"IHDR", header) + text_chunk +
                self.png_chunk(b"IDAT", pixels) + self.png_chunk(b"IEND", b""))

    def test_portable_install_and_catalog(self):
        portable = self.base / "ComfyUI_windows_portable"
        root = portable / "ComfyUI"
        folder = root / "user/default/workflows/portrait"
        folder.mkdir(parents=True)
        (root / "main.py").touch()
        (root / "nodes.py").touch()
        python = portable / "python_embeded/python.exe"
        python.parent.mkdir()
        python.touch()
        self.assertEqual(discover(str(portable))[0], {"root": str(root), "python": str(python)})
        valid = '{"3":{"class_type":"PreviewImage","inputs":{}}}'
        (folder / "picture.json").write_text(valid)
        (folder / "invalid.json").write_text('{"not":"workflow"}')
        custom = self.base / "custom"
        custom.mkdir()
        (custom / "picture.json").write_text(valid)
        with patch.object(Path, "home", return_value=self.base):
            mapping = catalog(str(root), str(custom))
        self.assertEqual(set(mapping.values()), {custom / "picture.json", folder / "picture.json"})

    def test_labelled_and_legacy_widgets_use_their_own_inputs(self):
        self.write({"nodes": [
            {"id": 1, "type": "CLIPTextEncode", "widgets_values": ["A"]},
            {"id": 2, "type": "CLIPTextEncode", "widgets_values": ["B"]},
            {"id": 4, "type": "ConditioningCombine", "inputs": [{"name": "conditioning_1", "link": 0}]},
            {"id": 6, "type": "KSampler", "inputs": [
                {"name": "positive", "link": 1}, {"name": "negative", "link": 2}],
             "widgets_values": [800, "randomize", 32, 7, "euler", "normal", 0.7]},
            {"id": 7, "type": "UserNode", "inputs": [
                {"name": "seed", "widget": {"name": "seed"}},
                {"name": "amount", "widget": {"name": "amount"}}],
             "widgets_values": [10, "increment", 23]},
            {"id": 8, "type": "Note", "widgets_values": ["ignored"]}],
            "links": [[0, 1, 0, 4, 0], [1, 2, 0, 6, 0],
                      {"id": 2, "origin_id": 4, "origin_slot": 0}]} )
        view = inspect_workflow(self.path, {})
        roles = {f["id"]: f.get("role") for f in view["fields"]}
        self.assertEqual((roles["1:text"], roles["2:text"]), ("negative", "positive"))
        graph = compile_workflow(self.path, {}, {"6:seed": "812", "2:text": "new"})
        self.assertEqual(graph["6"]["inputs"], dict(positive=["2", 0], negative=["4", 0],
                         seed=812, steps=32, cfg=7, sampler_name="euler", scheduler="normal", denoise=0.7))
        self.assertEqual(graph["7"]["inputs"]["amount"], 23)
        self.assertNotIn("8", graph)

    def test_live_order_options_missing_nodes_and_links(self):
        self.write({"nodes": [
            {"id": 1, "type": "CheckpointLoaderSimple", "widgets_values": ["file"]},
            {"id": 2, "type": "LoraLoader", "inputs": [{"name": "model", "link": 1}],
             "widgets_values": ["a", 0.8, 0.6]},
            {"id": 3, "type": "LoraLoader", "inputs": [{"name": "model", "link": 2}],
             "widgets_values": ["a", 0.3, 0.2]}],
            "links": [[1, 1, 0, 2, 0], [2, 2, 0, 3, 0]]})
        info = {"LoraLoader": {
            "input": {"required": {
                "strength_clip": ["FLOAT", {"min": -2, "max": 2, "step": 0.1}],
                "model": ["MODEL"], "lora_name": ["COMBO", {"options": ["a", "b"]}],
                "strength_model": ["FLOAT"]}},
            "input_order": {"required": ["model", "lora_name", "strength_model", "strength_clip"]},
        }}
        self.assertEqual(inspect_workflow(self.path, info)["missing"], ["CheckpointLoaderSimple"])
        with self.assertRaises(ValueError):
            compile_workflow(self.path, info, {})
        info["CheckpointLoaderSimple"] = {"input": {"required": {"ckpt_name": [["file"]]}}}
        fields = {f["id"]: f for f in inspect_workflow(self.path, info)["fields"]}
        self.assertEqual(fields["3:lora_name"]["options"], ["a", "b"])
        self.assertEqual(fields["2:strength_clip"]["step"], 0.1)
        self.assertEqual(fields["2:strength_clip"]["role"], "lora")
        graph = compile_workflow(self.path, info, {"2:strength_clip": "1.2", "3:lora_name": "b"})
        self.assertEqual(graph["2"]["inputs"]["strength_clip"], 1.2)
        self.assertEqual(graph["3"]["inputs"], dict(model=["2", 0], lora_name="b",
                         strength_model=0.3, strength_clip=0.2))
        for invalid in [{"2:strength_clip": 3}, {"2:strength_clip": "NaN"}, {"3:lora_name": "x"},
                        {"3:model": ["1", 0]}, {"3:lora_name": {}}, {"3:code": "x"}]:
            with self.assertRaises(ValueError):
                compile_workflow(self.path, info, invalid)

    def test_bypass_and_primitive(self):
        self.write({"nodes": [
            {"id": 1, "type": "CheckpointLoaderSimple", "widgets_values": ["file"]},
            {"id": 2, "type": "LoraLoader", "mode": 4,
             "inputs": [{"type": "MODEL", "name": "model", "link": 1},
                        {"type": "CLIP", "name": "clip", "link": 2}],
             "outputs": [{"type": "MODEL"}, {"type": "CLIP"}]},
            {"id": 3, "type": "Reroute", "inputs": [{"link": 3}]},
            {"id": 4, "type": "PrimitiveNode", "widgets_values": ["sample"]},
            {"id": 5, "type": "CLIPTextEncode", "widgets_values": ["old"],
             "inputs": [{"name": "clip", "link": 4}, {"name": "text", "link": 5}]}],
            "links": [[1, 1, 0], [2, 1, 1], [3, 2, 1], [4, 3, 0], [5, 4, 0]]})
        graph = compile_workflow(self.path, {}, {})
        self.assertEqual(set(graph), {"1", "5"})
        self.assertEqual(graph["5"]["inputs"], {"clip": ["1", 1], "text": "sample"})

    def test_api_preserves_metadata_and_limits_filename_changes(self):
        source = {"7": {"class_type": "LoadImage", "inputs": {"image": "before.png"}},
                  "8": {"class_type": "SaveImage", "_meta": {"title": "output"},
                        "inputs": {"images": ["7", 0], "filename_prefix": "ComfyUI"}}}
        self.write({"prompt": source})
        info = {"LoadImage": {"input": {"required": {"image": [["before.png"]]}}}, "SaveImage": {}}
        self.assertEqual(compile_workflow(self.path, info, {}), source)
        result = compile_workflow(self.path, info, {"7:image": "uploaded.png"})
        self.assertEqual(result["7"]["inputs"]["image"], "uploaded.png")
        for invalid in [{"7:image": "../outside.png"}, {"7:image": "C:/other.png"},
                        {"8:filename_prefix": "other"}, {"8:images": [123, 1]}]:
            with self.assertRaises(ValueError):
                compile_workflow(self.path, info, invalid)

    def test_png_embedded_workflow_and_compressed_api_prompt(self):
        graph = {"nodes": [{"id": 1, "type": "CLIPTextEncode", "widgets_values": ["PNG prompt"]}],
                 "links": []}
        workflow_text = json.dumps(graph, ensure_ascii=False).encode("utf-8")
        t_text = self.png_chunk(b"tEXt", b"workflow\0" + workflow_text)
        png_path = self.base / "embedded.png"
        png_path.write_bytes(self.png(t_text))
        self.assertEqual(inspect_workflow(png_path, {})["fields"][0]["value"], "PNG prompt")

        api = {"3": {"class_type": "PreviewImage", "inputs": {}}}
        compressed = zlib.compress(json.dumps(api).encode("utf-8"))
        z_text = self.png_chunk(b"zTXt", b"prompt\0\0" + compressed)
        self.path.write_bytes(self.png(z_text))
        self.assertEqual(compile_workflow(self.path, {}, {}), api)

    def test_png_prefers_valid_api_prompt_and_falls_back_to_workflow(self):
        ui = {"nodes": [{"id": 1, "type": "PreviewImage", "inputs": {}}], "links": []}
        api = {"9": {"class_type": "PreviewImage", "inputs": {}}}
        prompt = self.png_chunk(b"tEXt", b"prompt\0" + json.dumps(api).encode())
        workflow = self.png_chunk(b"tEXt", b"workflow\0" + json.dumps(ui).encode())
        self.path.write_bytes(self.png(workflow + prompt))
        self.assertEqual(compile_workflow(self.path, {}, {}), api)

        non_workflow = self.png_chunk(b"tEXt", b"description\0\xff\xfe non-utf8")
        bad_prompt = self.png_chunk(b"tEXt", b"prompt\0not-json")
        self.path.write_bytes(self.png(non_workflow + bad_prompt + workflow))
        self.assertEqual(compile_workflow(self.path, {}, {}), {
            "1": {"class_type": "PreviewImage", "inputs": {}, "_meta": {"title": "PreviewImage"}}
        })

    def test_output_node_prunes_unrelated_missing_and_broken_nodes(self):
        self.write({"nodes": [
            {"id": 1, "type": "LoadImage", "widgets_values": ["input.png"]},
            {"id": 2, "type": "PreviewImage", "inputs": [{"name": "images", "link": 1}]},
            {"id": 3, "type": "PrimitiveInt", "widgets_values": [7]},
            {"id": 4, "type": "BrokenOrphan", "inputs": [{"name": "image", "link": 999}]},
        ], "links": [[1, 1, 0, 2, 0]]})
        info = {
            "LoadImage": {"input": {"required": {"image": [["input.png"]]}}},
            "PreviewImage": {"output_node": True,
                             "input": {"required": {"images": ["IMAGE"]}}},
        }
        fields = inspect_workflow(self.path, info)
        self.assertEqual(fields["missing"], [])
        self.assertTrue(any("未连接到工作流输出" in warning for warning in fields["warnings"]))
        graph = compile_workflow(self.path, info, {})
        self.assertEqual(set(graph), {"1", "2"})
        self.assertEqual(graph["2"]["inputs"]["images"], ["1", 0])

        offline = inspect_workflow(self.path, {})
        self.assertEqual(offline["missing"], [])
        self.assertTrue(any(field["id"] == "3:value" for field in offline["fields"]))

    def test_api_output_node_pruning_preserves_all_output_branches(self):
        source = {
            "1": {"class_type": "LoadImage", "inputs": {"image": "a.png"}},
            "2": {"class_type": "PreviewImage", "inputs": {"images": ["1", 0]}},
            "3": {"class_type": "SaveImage", "inputs": {"images": ["1", 0]}},
            "4": {"class_type": "OptionalUninstalledNode", "inputs": {"value": 1}},
        }
        self.write(source)
        info = {
            "LoadImage": {"input": {"required": {"image": [["a.png"]]}}},
            "PreviewImage": {"output_node": True},
            "SaveImage": {"output_node": True},
        }
        graph = compile_workflow(self.path, info, {})
        self.assertEqual(set(graph), {"1", "2", "3"})

    def test_catalog_lists_png_workflows(self):
        root = self.base / "ComfyUI"
        folder = root / "user/default/workflows"
        folder.mkdir(parents=True)
        (root / "main.py").touch()
        (root / "nodes.py").touch()
        graph = {"nodes": [{"id": 1, "type": "PreviewImage", "inputs": {}}], "links": []}
        text = json.dumps(graph).encode("utf-8")
        (folder / "embedded.png").write_bytes(self.png(
            self.png_chunk(b"tEXt", b"workflow\0" + text)))
        with patch.object(Path, "home", return_value=self.base):
            mapping = catalog(str(root))
        self.assertIn(folder / "embedded.png", mapping.values())

    def test_subgraph_instances_have_independent_controls(self):
        inner = {
            "id": "inner", "inputs": [{"name": "model", "type": "MODEL"},
                                      {"name": "strength_model", "type": "FLOAT"}],
            "outputs": [{"name": "MODEL", "linkIds": [3]}],
            "nodes": [{"id": 10, "type": "LoraLoaderModelOnly",
                       "inputs": [{"name": "model", "link": 1}, {"name": "strength_model", "link": 2}],
                       "widgets_values": ["file", 1]}],
            "links": [[1, -10, 0, 10, 0], [2, -10, 1, 10, 1], [3, 10, 0, -20, 0]],
        }
        outer = {
            "id": "outer", "inputs": inner["inputs"], "outputs": inner["outputs"],
            "nodes": [{"id": 10, "type": "inner", "inputs": inner["nodes"][0]["inputs"]}],
            "links": inner["links"],
        }
        self.write({"definitions": {"subgraphs": [inner, outer]}, "nodes": [
            {"id": 1, "type": "CheckpointLoaderSimple", "widgets_values": ["base"]},
            {"id": 2, "type": "outer", "inputs": [{"name": "model", "link": 1}], "widgets_values": [0.7]},
            {"id": 3, "type": "outer", "inputs": [{"name": "model", "link": 2}], "widgets_values": [0.4]},
            {"id": 4, "type": "Test", "inputs": [{"name": "model", "link": 3}]}],
            "links": [[1, 1, 0], [2, 2, 0], [3, 3, 0]]})
        graph = compile_workflow(self.path, {}, {"2:10:10:strength_model": "0.6"})
        self.assertEqual(graph["2:10:10"]["inputs"], dict(model=["1", 0], lora_name="file", strength_model=0.6))
        self.assertEqual(graph["3:10:10"]["inputs"], dict(model=["2:10:10", 0], lora_name="file", strength_model=0.4))
        self.assertEqual(graph["4"]["inputs"]["model"], ["3:10:10", 0])

    def test_dynamic_schema_and_lora_group(self):
        self.write({"nodes": [
            {"id": 5, "type": "UserNode", "widgets_values": ["custom", 3.5, True]},
            {"id": 6, "type": "Power Lora Loader (rgthree)", "widgets_values": [
                {}, {"on": True, "lora": "model", "strength": 1, "strengthTwo": 0.5},
                {"on": False, "lora": "other", "strength": 0.7}]}],
            "links": []})
        info = {"UserNode": {"input": {"required": {
            "style": ["COMFY_DYNAMICCOMBO_V3", {"options": [
                {"key": "custom", "inputs": {"required": {"size": ["FLOAT", {"max": 10}]}}}
            ]}],
            "visible": ["BOOLEAN"],
        }}}, "Power Lora Loader (rgthree)": {"input": {}}}
        fields = {f["id"]: f for f in inspect_workflow(self.path, info)["fields"]}
        self.assertEqual(fields["5:style.size"]["max"], 10)
        self.assertNotIn("5:style", fields)
        self.assertEqual(fields["6:lora_1.strength"]["type"], "float")
        graph = compile_workflow(self.path, info, {"5:style.size": 8, "6:lora_1.strength": 0.3})
        self.assertEqual(graph["5"]["inputs"], {"style": "custom", "style.size": 8, "visible": True})
        self.assertEqual(graph["6"]["inputs"]["lora_1"]["strength"], 0.3)
        self.assertFalse(graph["6"]["inputs"]["lora_2"]["on"])


if __name__ == "__main__":
    unittest.main()
