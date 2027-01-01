# 许可与数据说明

自有代码 © 2026 AntarcticPitaya，见 [LICENSE](LICENSE)。下列资料保留各自的作者、许可与使用条件，不纳入项目自有代码的 MIT 授权范围。两端各自保存一份资源，位于 `project/www` 与 `InkDesk/tools`。

| 资源 | 来源与说明 |
| --- | --- |
| `artist-data.js` | u/Carlyone 的 NovelAI Tag Experiments 与 mengod-hf 的 danbooru-tags-kr。按 CC BY 4.0 保留来源、快照及整理方式，详见 `ARTIST-DATA-NOTICE.txt` 第 1、2 项。 |
| `artist-alias-data.js` | supercatdoing / booru_artists_merged（CC0 1.0）的署名、平台账号、唯一 Pixiv UID，以及 mengod-hf / danbooru-tags-kr（CC BY 4.0）中的部分署名。见 `ARTIST-DATA-NOTICE.txt` 第 5 项。 |
| `skill-library.js` 中的 11 套提示词资料 | Miint-Sunny 的 nai5-prompting，GPL-3.0-only，含原作者注明的第三方材料。以可读文本存储，按应用格式组织。见 `NAI5-SKILLS-LICENSE.txt`、`NAI5-SKILLS-NOTICE.txt`。 |
| 画风串工坊 | jianghubujian 的 nai-style-craft，MIT。移动端入口等适配说明见 `NAI-STYLE-CRAFT-NOTICE.txt`；保留 `NAI-STYLE-CRAFT-LICENSE.txt`。 |
| Python 与桌面依赖 | 构建依赖与版本见 `requirements.txt`。各依赖使用其上游许可；源码不含 Python 环境、SDK 或 ComfyUI 安装文件。 |

## 可选画师索引

旧版作品评级和 Pixiv UID 索引的来源快照未注明再分发许可。公开版仅保留加载逻辑、字段定义与空占位，不包含两份索引的实际记录。缺少索引时仍可使用画师名、作品数、分类、收藏及组合预设。已有来源和整理方法见 `ARTIST-DATA-NOTICE.txt` 第 3、4 项。

新版的别名和 UID 使用第 5 项来源，独立于这两个可选文件。若提供额外的 UID 索引，则同一标准标签优先使用额外索引的 UID。

如有可供使用的数据，在两端对应目录放入以下两份 UTF-8 文件并重新构建。下方仅为虚构的格式示意；多行记录用换行符分隔，标签须与主目录一致。

```js
// artist-nsfw-data.js：名称 | 有评级作品数 | questionable 与 explicit 合计 | sensitive 数
window.AL_NSFW_DATA = { meta: {snapshot: "YYYY-MM-DD"}, payload: "sample_artist|100|8|2" };

// artist-pixiv-uid-data.js：名称 | UID
window.AL_PIXIV_UID_DATA = { meta: {snapshot: "YYYY-MM-DD"}, payload: "sample_artist|12345" };
```

使用自有数据时，应同时更新应用内说明、快照日期和来源记录。