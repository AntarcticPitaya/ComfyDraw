# 从源码构建绘图台 8.0.9

在 Windows 64 位系统上，解压完整源码，在源码根目录打开 PowerShell。两端可以独立构建。安装包输出到 `dist`，不需要把个人配置、模型、API 密钥或签名文件复制进源码目录。

## 手机 APK

需要 Python 3.12、JDK 17、Android SDK Platform 35 和 Build Tools 34.0.0。APK 构建只用 Python 标准库；不需要 Gradle。下面两行路径是示例，请换成本机安装位置。

```powershell
$env:JAVA_HOME = 'C:\Tools\jdk-17'
$env:ANDROID_SDK_ROOT = 'C:\Tools\Android\Sdk'
py -3.12 .\build_apk.py
```

脚本从 `apk/AndroidManifest.xml` 读取版本和最低系统要求，编译 `apk/res`、`apk/src`，复制 `project/www` 的应用资源，构建并验证 `dist/ComfyDraw-8.0.9-dev.apk`。可用参数 `--output-dir` 自定义输出目录。需要使用另一套兼容的 Build Tools 时可设置 `STUDIO_BUILD_TOOLS`。

首次构建会在当前账户的 `~/.android/HuiHuaStudio/` 生成本机开发签名文件。下次会复用它们，便于更新自己编译的开发版。不要发布这个目录。开发版与其他签名的同包名 APK 不能直接互相覆盖，建议在单独的测试设备或模拟器上验证。

正式签名通过以下环境变量提供，脚本不会将密码拼到命令行。请在构建环境的密钥管理中注入这些变量。不要将它们写入仓库。

| 环境变量 | 内容 |
| --- | --- |
| `STUDIO_KEYSTORE` | 自有签名库文件路径 |
| `STUDIO_KEY_ALIAS` | 签名条目别名 |
| `STUDIO_STORE_PASS` | 签名库密码 |
| `STUDIO_KEY_PASS` | 条目密码；若与签名库密码相同，可省略 |

提供自有签名时输出为 `dist/ComfyDraw-8.0.9-signed.apk`。覆盖更新需要与已安装版本匹配的签名。

## Windows 单文件 EXE

使用 64 位 Python 3.12，图形界面需要 Microsoft Edge WebView2 Runtime。建议使用独立虚拟环境。

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m unittest discover -s InkDesk -p 'test_*.py'
.\build_desktop_single.ps1 -Python .\.venv\Scripts\python.exe
```

产物为 `dist/HuiHuaStudio.exe`。可通过 `-BuildDirectory` 和 `-OutputDirectory` 指定打包中间目录及输出目录。无需打包时可直接在上述虚拟环境中运行 `InkDesk/server.py`。程序使用 `InkDesk/ui` 和 `InkDesk/tools`，不从手机资源目录读取桌面页面。ComfyUI、模型、第三方工作流节点由使用者另行安装。

## 维护说明

- 两个构建脚本使用明确的资源清单。新增 HTML 引用、界面脚本、样式、图标或第三方声明文件后，在对应构建脚本里更新清单。
- 版本升级时同步更新 Android Manifest（递增 `versionCode`）、应用内关于页面及桌面端 `file_version.txt` 和版本显示。
- 源码归档只收录源文件、必要的静态资源、声明与构建说明。排除 `dist`、`build`、虚拟环境、运行数据和个人签名材料。

## 重新生成画师别名（可选）

构建安装包时直接使用两端已有的 `artist-alias-data.js`。如需重建，请在 Windows 安装 PyArrow，从 [supercatdoing](https://huggingface.co/datasets/supercatdoing/booru_artists_merged) 取得 `data/train-00000-of-00001.parquet`，从 [mengod-hf](https://huggingface.co/datasets/mengod-hf/danbooru-tags-kr) 取得下列 CSV，运行：

```powershell
python tools/build_artist_aliases.py train-00000-of-00001.parquet danbooru-tags-artists-kr-2026-12-25.csv
```

脚本检查两端标准目录一致性，按标准名关联，仅提取署名、账号和可唯一对应的 Pixiv UID；Windows 字符转换表用于简繁搜索。更换快照时请同步更新日期和来源声明。

## 可选界面验证

在安装好 Windows 桌面依赖的虚拟环境中运行。手机界面测试另外需要 Pillow、Playwright 和已安装的 Microsoft Edge。请在 Windows 下执行。

```powershell
.\.venv\Scripts\python.exe -m pip install playwright pillow
.\.venv\Scripts\python.exe qa\phone_modes.py
.\.venv\Scripts\python.exe qa\nai_mode.py
.\.venv\Scripts\python.exe qa\artist_search.py
.\.venv\Scripts\python.exe qa\smoke_exe.py dist\HuiHuaStudio.exe
```

手机测试使用模拟的 API、配对、监控及电源响应，截图写入 qa 目录。桌面测试先检查单文件包，再用临时用户配置启动和关闭；如 17965 端口被占用则跳过实际启动，可用以下命令单独验证源码窗口和页面。此模式不验证 EXE 启动。

```powershell
.\.venv\Scripts\python.exe qa\smoke_exe.py --test-harness InkDesk
```

## 8.0.9 双端修复版检查

共享标签、画师目录、动效、草稿和备份等资源以 `project/www` 为源。编辑后检查差异，确认后执行
`python tools/shared_assets.py --sync` 更新桌面副本。两端打包前均会检查一致性，发现差异会停止。
各端的存储桥、工作流和布局仍独立，不要整目录覆盖。

在项目根目录执行 `python -m unittest discover -s InkDesk` 以及
`python qa/history_safety.py`、`python qa/artist_lab.py` 和 `python qa/motion.py`。
均使用临时资料和模拟服务，不依赖在线绘图账号。
