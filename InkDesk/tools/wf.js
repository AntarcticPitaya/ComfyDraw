/* ============================================================
   ComfyUI 手机绘图台 · 工作流转换器（UI JSON → API JSON）
   对应桌面版 WfConverter
   ============================================================ */

// 各节点类型 widgets_values 的字段顺序
const WIDGET_MAP = {
  'CheckpointLoaderSimple': ['ckpt_name'],
  'CheckpointLoader':       ['config_name', 'ckpt_name'],
  'LoraLoader':             ['lora_name', 'strength_model', 'strength_clip'],
  'LoraLoaderModelOnly':    ['lora_name', 'strength_model'],
  'CLIPTextEncode':         ['text'],
  'TextEncodeQwenImage21':  ['prompt', 'negative_prompt', 'resolution'],
  'TextEncodeQwenImage':    ['prompt', 'negative_prompt', 'resolution'],
  'TextEncodeFlux':         ['clip_l', 't5xxl', 'guidance'],
  'T5TextEncode':           ['text', 'clip'],
  'StringLiteral':          ['value'],
  'ConditioningZeroOut':    [],
  'CLIPSetLastLayer':       ['stop_at_clip_layer'],
  'EmptyLatentImage':       ['width', 'height', 'batch_size'],
  'EmptySD3LatentImage':    ['width', 'height', 'batch_size'],
  'KSampler':               ['seed', 'control_after_generate', 'steps', 'cfg', 'sampler_name', 'scheduler', 'denoise'],
  'KSamplerAdvanced':       ['add_noise', 'noise_seed', 'control_after_generate', 'steps', 'cfg', 'sampler_name', 'scheduler', 'start_at_step', 'end_at_step', 'return_with_leftover_noise'],
  'VAEDecode':              [],
  'VAEEncode':              [],
  'VAELoader':              ['vae_name'],
  'SaveImage':              ['filename_prefix'],
  'PreviewImage':           [],
  'UpscaleModelLoader':     ['model_name'],
  'ImageUpscaleWithModel':  [],
  'ImageScale':             ['upscale_method', 'width', 'height', 'crop'],
  'ImageScaleBy':           ['upscale_method', 'scale_by'],
  'LatentUpscaleBy':        ['upscale_method', 'scale_by'],
  'ConditioningCombine':    [],
  'ConditioningConcat':     [],
  'ConditioningSetArea':    ['width', 'height', 'x', 'y', 'strength'],
  'ConditioningSetAreaPercentage': ['x', 'y', 'width', 'height', 'strength'],
  'ConditioningSetAreaStrength':   ['strength'],
  'ConditioningSetMask':    ['strength', 'set_cond_area'],
  'ConditioningAverage':    ['conditioning_to_strength'],
  'ConditioningSetTimestepRange': ['start', 'end'],
  'ControlNetLoader':       ['control_net_name'],
  'ControlNetApplyAdvanced':['strength', 'start_percent', 'end_percent'],
  'DWPreprocessor':         ['detect_hand', 'detect_body', 'detect_face', 'resolution'],
  'CLIPLoader':             ['clip_name', 'type'],
  'UNETLoader':             ['unet_name', 'weight_dtype'],
  'UnetLoaderGGUF':         ['unet_name'],
  'UnetLoader':             ['unet_name', 'weight_dtype'],
  'DualCLIPLoader':         ['clip_name1', 'clip_name2', 'type'],
};

// 纯 UI 辅助节点，不参与执行
const SKIP_TYPES = new Set(['Note', 'MarkdownNote', 'Reroute', 'PrimitiveNode']);

/**
 * 把 ComfyUI UI 格式工作流转成 API 格式
 * @param {object} ui   UI 工作流对象 ({nodes, links})
 * @param {object} opts {positive, negative, width, height, seed, ckpt, loras}
 * @returns {object} API 格式工作流
 */
function convertWorkflow(ui, opts) {
  opts = opts || {};
  if (!ui || !ui.nodes) throw new Error('不是 ComfyUI 工作流（缺 nodes）');

  // linkId -> {src, slot}
  const linkMap = {};
  (ui.links || []).forEach(l => {
    if (Array.isArray(l) && l.length >= 5) {
      linkMap[l[0]] = { src: l[1], slot: l[2] };
    }
  });

  const api = {};

  for (const n of ui.nodes) {
    const type = n.type || '';
    const nodeTitle = n.title || '';
    if (!type || SKIP_TYPES.has(type)) continue;
    // mode: 0=正常 2=静音 4=旁路
    if (n.mode === 2 || n.mode === 4) continue;

    const inputs = {};

    // 1) 连线输入
    (n.inputs || []).forEach(inp => {
      if (!inp || !inp.name) return;
      const lid = inp.link;
      if (lid === null || lid === undefined || lid <= 0) return;
      const link = linkMap[lid];
      if (!link) return;
      inputs[inp.name] = [String(link.src), link.slot];
    });

    // 2) widgets_values
    const wv = n.widgets_values;
    const names = WIDGET_MAP[type];
    if (Array.isArray(wv) && names) {
      for (let k = 0; k < names.length && k < wv.length; k++) {
        const key = names[k];
        if (key === 'control_after_generate') continue;   // UI 专用
        if (inputs[key] !== undefined) continue;          // 连线优先
        inputs[key] = wv[k];
      }
    }

    // 外部工作流每个 LoRA 节点单独覆盖权重（同一 LoRA 出现多次也互不影响）。
    if ((type === 'LoraLoader' || type === 'LoraLoaderModelOnly') && opts.loraWeights) {
      const key = String(n.id);
      if (Object.prototype.hasOwnProperty.call(opts.loraWeights, key)) {
        const weight = Number(opts.loraWeights[key]);
        if (Number.isFinite(weight)) {
          inputs.strength_model = weight;
          if (type === 'LoraLoader') inputs.strength_clip = weight;
        }
      }
    }

    // 3) 参数替换
    const TEXT_NODES = ['CLIPTextEncode', 'TextEncodeQwenImage21', 'TextEncodeQwenImage',
                        'T5TextEncode', 'StringLiteral'];
    const TEXT_KEYS = ['text', 'prompt'];
    const curKey = TEXT_KEYS.find(k => inputs[k] !== undefined);
    if (TEXT_NODES.includes(type) && curKey) {
      let replaced = false;

      // ① 优先按 title 匹配（双人分区的【基础】【左】【右】【负向】）
      if (opts.textOverrides && nodeTitle) {
        for (const key in opts.textOverrides) {
          if (nodeTitle.indexOf(key) >= 0 && opts.textOverrides[key] !== undefined) {
            inputs[curKey] = opts.textOverrides[key];
            replaced = true;
            break;
          }
        }
      }

      // Qwen 系节点有独立的 negative_prompt 字段
      if (inputs.negative_prompt !== undefined && opts.negative !== undefined) {
        inputs.negative_prompt = opts.negative;
      }

      // ② 没有 title 规则时，按内容判断
      if (!replaced) {
        const cur = String(inputs[curKey]);
        let looksNeg = /worst quality|lowres|bad anatomy|blurry|low quality|低质量|最差/i.test(cur);
        if (nodeTitle && nodeTitle.indexOf('负向') >= 0) looksNeg = true;
        if (looksNeg && opts.negative !== undefined) inputs[curKey] = opts.negative;
        else if (!looksNeg && opts.positive !== undefined) inputs[curKey] = opts.positive;
      }
    }
    else if (type === 'EmptyLatentImage' || type === 'EmptySD3LatentImage') {
      if (opts.width > 0) inputs.width = opts.width;
      if (opts.height > 0) inputs.height = opts.height;
      if (opts.batch > 0) inputs.batch_size = Math.max(1, Math.min(8, opts.batch));
    }
    else if (type === 'KSampler') {
      if (opts.seed > 0) inputs.seed = opts.seed;
      else if (inputs.seed !== undefined && inputs.seed < 0) inputs.seed = Math.floor(Math.random() * 2147483647);
      if (opts.steps) inputs.steps = opts.steps;
      if (opts.cfg) inputs.cfg = opts.cfg;
      if (opts.sampler) inputs.sampler_name = opts.sampler;
      if (opts.scheduler) inputs.scheduler = opts.scheduler;
    }
    else if (type === 'CheckpointLoaderSimple' && opts.ckpt) {
      inputs.ckpt_name = opts.ckpt;
    }

    api[String(n.id)] = { class_type: type, inputs: inputs };
  }

  return api;
}

/** 从 UI 工作流里读出模型和 LoRA（用于下拉显示） */
function readWorkflowInfo(ui) {
  const out = { ckpt: null, modelType: null, loras: [], loraDetails: [], sampler: null, scheduler: null, size: null,
                hasText: false, isDual: false, texts: [], negativeText: '', negativeTexts: [] };
  if (!ui || !ui.nodes) return out;

  const ckptTypes = ['CheckpointLoaderSimple', 'CheckpointLoader', 'UNETLoader', 'UnetLoaderGGUF', 'UnetLoader'];
  const linkMap = {};
  (ui.links || []).forEach(l => {
    if (Array.isArray(l) && l.length >= 5) linkMap[String(l[0])] = { src: String(l[1]) };
  });
  const negativeNodeIds = new Set();
  for (const n of ui.nodes) {
    const t = n.type || '';
    if (t !== 'KSampler' && t !== 'KSamplerAdvanced') continue;
    const negInput = (n.inputs || []).find(inp => inp && inp.name === 'negative');
    if (negInput && negInput.link !== null && negInput.link !== undefined) {
      const link = linkMap[String(negInput.link)];
      if (link) negativeNodeIds.add(link.src);
    }
  }

  for (const n of ui.nodes) {
    const t = n.type || '';
    const wv = n.widgets_values || [];
    if (!wv.length) continue;

    if (ckptTypes.includes(t)) {
      out.ckpt = t === 'CheckpointLoader' ? (wv[1] || wv[0]) : wv[0];
      out.modelType = t;
    } else if (t === 'LoraLoader' && wv.length >= 2 && n.mode !== 2 && n.mode !== 4) {
      const name = wv[0];
      if (name && name !== 'None') {
        const w = Number(wv[1]);
        out.loras.push(name.replace('.safetensors', ''));
        out.loraDetails.push({ nodeId: String(n.id), name: name.replace('.safetensors', ''), fileName: name,
                               type: t, weight: Number.isFinite(w) ? w : 1.0,
                               defaultWeight: Number.isFinite(w) ? w : 1.0,
                               clipWeight: Number.isFinite(Number(wv[2])) ? Number(wv[2]) : null });
      }
    } else if (t === 'LoraLoaderModelOnly' && wv.length >= 1 && n.mode !== 2 && n.mode !== 4) {
      const name = wv[0];
      if (name && name !== 'None') {
        const w = Number(wv[1]);
        out.loras.push(name.replace('.safetensors', ''));
        out.loraDetails.push({ nodeId: String(n.id), name: name.replace('.safetensors', ''), fileName: name,
                               type: t, weight: Number.isFinite(w) ? w : 1.0,
                               defaultWeight: Number.isFinite(w) ? w : 1.0, clipWeight: null });
      }
    } else if (t === 'KSampler') {
      out.sampler = wv[4];
      out.scheduler = wv[5];
    } else if (t === 'EmptyLatentImage' || t === 'EmptySD3LatentImage') {
      out.size = { w: wv[0], h: wv[1] };
    }

    const TEXT_TYPES = ['CLIPTextEncode', 'TextEncodeQwenImage21', 'TextEncodeQwenImage',
                        'T5TextEncode', 'StringLiteral'];
    if (TEXT_TYPES.includes(t)) {
      out.hasText = true;
      const tt = n.title || '';
      if (tt.indexOf('【左】') >= 0 || tt.indexOf('【右】') >= 0) out.isDual = true;
      if (out.isDual) out.texts.push({ title: tt, text: wv[0] || '' });

      let negative = '';
      if (t === 'TextEncodeQwenImage21' || t === 'TextEncodeQwenImage') {
        negative = String(wv[1] || '').trim();
      } else {
        const cur = String(wv[0] || '').trim();
        const titleNeg = /负向|反向|负面|negative/i.test(tt);
        const contentNeg = /worst quality|lowres|low quality|bad anatomy|blurry|低质量|模糊|水印/i.test(cur);
        if (negativeNodeIds.has(String(n.id)) || titleNeg || (negativeNodeIds.size === 0 && contentNeg)) negative = cur;
      }
      if (negative && !out.negativeTexts.some(x => x.text === negative)) {
        out.negativeTexts.push({ nodeId: String(n.id), title: tt, text: negative });
      }
    }
  }
  const preferred = out.negativeTexts.find(x => /负向|反向|负面|negative/i.test(x.title)) || out.negativeTexts[0];
  out.negativeText = preferred ? preferred.text : '';
  return out;
}

/** 模型短名 */
function shortName(full) {
  if (!full) return '?';
  return String(full)
    .replace('.safetensors', '')
    .replace(/-XL-v[\d.]+/i, '')
    .replace(/_v[\d.]+/i, '')
    .replace(/V\d+$/i, '');
}

window.WF = { convert: convertWorkflow, info: readWorkflowInfo, short: shortName, WIDGET_MAP };
