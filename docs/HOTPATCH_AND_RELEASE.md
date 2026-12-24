# 热补丁与在线发布（GitHub）

Fairy Music 的更新方式：

| 通道 | 覆盖范围 | 体积 | 生效方式 |
| --- | --- | --- | --- |
| **完整安装包（installer，默认发布）** | 全部（含 `main/` 主进程、音频宿主等原生组件） | 约 120 MB | 应用内一键更新自动下载 Inno Setup 安装包并静默覆盖安装到原目录 |
| **热补丁（hotpatch，可选）** | 渲染层：`renderer/` 下的 HTML、CSS、JS、图标素材 | 约 0.5 MB | 应用内下载 → 校验 → 解压到用户目录 → 重启生效，无需重新安装 |

> v5.51 起默认 Release 资源精简为 **安装包 + `manifest.json`**。`manifest.json` 不再包含 `hotpatchUrl`；应用内一键更新会自动走完整安装包下载与静默覆盖安装。下面的热补丁机制仍保留，供本地开发或按需手动发布使用。

## 1. 工作原理

1. 应用启动时，本地静态服务把 `http://127.0.0.1:<端口>/app/` 指向渲染层：**优先读覆盖层** `<userData>/hotpatch/current/`，没有的文件回落到安装包自带的 `renderer/`。
2. 「设置 → 关于 → 热补丁与在线更新」里填更新源：GitHub 仓库简写 `owner/repo`（优先读最新 Release 的 `manifest.json` 资产，失败再回落到 `main` / `master` 分支的 `release/manifest.json`）或任意 `https://` 清单地址。
3. 一键更新 → `autoUpdate` 自动检查最新版本：
   - 清单只有 `installerUrl`（默认）：下载完整安装包 → 校验 sha256 → 用 `/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /CLOSEAPPLICATIONS` 静默覆盖安装并退出重启；
   - 清单含 `hotpatchUrl` 且当前版本满足 `minVersion`：下载渲染层 zip → 校验 → 解压替换覆盖层 → 重启生效；
   - 清单含 `hotpatchUrl` 但版本跨度过大或缺少补丁：回落到安装包更新。
4. 已应用的热补丁可随时在设置里移除，回滚到安装包自带版本。

### manifest.json 字段（默认：仅安装包）

```json
{
  "version": "5.51.0",
  "notes": "更新说明…",
  "publishedAt": "2026-12-19T00:00:00.000Z",
  "installerUrl": "Fairy-Music-Setup-5.51.0-x64.exe",
  "installerSha256": "<安装包的 sha256>",
  "installerSize": 125654594
}
```

可选热补丁清单在上述基础上增加：

```json
{
  "minVersion": "5.51.0",
  "hotpatchUrl": "Fairy-Music-hotpatch-5.51.0.zip",
  "sha256": "<zip 的 sha256>",
  "size": 520000
}
```

`hotpatchUrl` / `installerUrl` 可以是相对清单地址的相对路径，也可以是完整 URL。

## 2. 本地生成

```powershell
# 在工程根目录；先打包出安装包
npm run installer

# 默认发布方式：只生成 installer-only 的 release/manifest.json
node tools/make-hotpatch.mjs --installer-only

# 发布到 GitHub Releases 时把链接写成绝对地址（tag 与版本号一致）
node tools/make-hotpatch.mjs --installer-only --base-url "https://github.com/<owner>/<repo>/releases/download/v5.51.0"

# 可选：仍然生成本地热补丁 zip + 包含 hotpatchUrl 的 manifest.json
npm run hotpatch
```

更新说明默认读取 `release/notes/<version>.md`。

## 3. 发布到 GitHub

仓库自带 `.github/workflows/release.yml`，推送 `main` 后自动运行：

1. 语法检查全部 JS/MJS/CJS。
2. 若 `package.json` 版本号对应的 tag 尚不存在：安装 Inno Setup 6 并执行 `npm run installer`。
3. 生成 `release/manifest.json`（`--installer-only`）。
4. 创建/更新 GitHub Release，上传：
   - `Fairy-Music-Setup-<ver>-x64.exe`
   - `manifest.json`

在应用里填 `owner/repo` 即可：客户端优先读 `https://github.com/<owner>/<repo>/releases/latest/download/manifest.json`，也可通过 GitHub API 读取最新 Release 资产；`raw.githubusercontent.com` 不可达的网络会自动跳过，不用手动填完整地址。

## 4. 自动化发布（推荐）

```powershell
# 改完代码并更新了 package.json 的 version 与 release/notes/<version>.md 后
npm run publish            # 或 npm run publish -- "自定义提交说明"
```

- 推送到 `main` 且版本号对应 tag 不存在：自动打包并发布 Release。
- 推送到 `main` 但版本号没变（tag 已存在）：只跑语法检查，不重复发布。
- 推送 `v*` tag 或在 Actions 页面手动 `workflow_dispatch`：强制重新打包并更新该版本的 Release。

## 5. 热补丁开发约定（可选通道）

- 只改 `renderer/` 下的文件；每次发版同步升 `package.json` 的 `version`。
- 新增的渲染层资源放进 `renderer/assets/` 或 `renderer/js/`，若需热补丁请同步加入 `tools/make-hotpatch.mjs` 的 CSS 白名单。
- 热补丁 zip 被解压后的根目录必须能直接看到 `index.html`。
- `main/*.js` 主进程改动无法通过热补丁生效，必须走安装包更新。

## 6. 原生组件（FFmpeg 转码器）升级约定

v6.2.1 起，随包的 Windows FFmpeg 不再来自 npm 里 2018 年的旧包，而是由 `tools/ffmpeg.lock.json` 固定版本、来源、体积与 SHA-256：

- 锁定字段：`version`、`branch`、`license`、`source`、`sourceTag`、`archiveSize`、`archiveSha256`、`exeMember`、`exeSize`、`exeSha256`、`licenseMember`、`licenseSize`、`licenseSha256`。
- 同步命令：`npm run ffmpeg:sync`（等价于 `node tools/fetch-ffmpeg.mjs`）。压缩包缓存在 `tools/.cache/ffmpeg/`，只下载一次；`--check` 只校验、`--offline` 禁止联网、`--force` 强制重新展开、`--archive <zip>` 使用本地已下载的锁定压缩包。
- `tools/pack-release.mjs` 每次打包前自动同步并校验 `ffmpeg.exe`；打包完成后再核对 `resources/audio/ffmpeg.exe` 的 SHA-256，不一致直接终止发布。
- `.github/workflows/release.yml` 会缓存锁定压缩包并在打包前执行 `node tools/fetch-ffmpeg.mjs`。
- 安装后的 `resources/audio/` 包含 `ffmpeg.exe`、`ffmpeg-build.json`（组件版本与哈希）和 `ffmpeg-LICENSE.txt`。
- `runtimeHash` 计算包含 `resources/audio/ffmpeg.exe` 与 `ffmpeg-build.json`，因此只要更换 FFmpeg，旧安装的 `app.asar` 快速更新会自动失效，更新器会提示“检测到音频组件更新”并改走完整安装包；`manifest.json` 同时写入 `components.ffmpeg` 便于排查当前版本使用的组件。
- v6.2.2 起，现场编译的 `FairyTaskbar.exe` 不按二进制字节计入指纹（.NET Framework csc 每次生成随机 MVID 会导致同一份源码的产物哈希不同），改用 `tools/taskbar-host/FairyTaskbar.cs` 的源码哈希；v6.2.3 进一步按 LF 归一化，避免 Windows 构建机 `core.autocrlf` 把源码检出为 CRLF 时再次出现指纹漂移。这样同一份运行库在不同构建机上的 `runtimeHash` 保持稳定，未改动原生组件的后续版本可以真正走 35MB 左右的 `app.asar` 快速更新。修改任务栏辅助程序源码时指纹仍会变化，自动回退完整安装包。
- 删除 `@ffmpeg-installer/win32-x64` 依赖后，开发机若残留 `node_modules/@ffmpeg-installer` 请不要手动把它打回安装包。

### 升级 FFmpeg 的步骤

1. 从上游（推荐 BtbN/FFmpeg-Builds，选择带日期的固定 tag，优先 LGPL 构建）获取新的 Windows x64 压缩包。
2. 计算压缩包、`ffmpeg.exe`、`LICENSE.txt` 的体积与 SHA-256，更新 `tools/ffmpeg.lock.json` 中全部字段（包括 `exeMember` / `licenseMember` 内的目录名）。
3. 执行 `node tools/fetch-ffmpeg.mjs --force` 重新展开并校验；确认 `ffmpeg -version` 与所需音频解码器/FLAC 编码器齐全。
4. 使用 `main/transcoder.js` 的 `Transcoder` 对 AIFF / WMA / DSF 等样本做一次转码与缓存命中测试。
5. 升 `package.json` 版本并在 `release/notes/<version>.md` 写一句纯文本更新说明，提交后由 GitHub Actions 打包；因为 `runtimeHash` 会变化，本次更新会自动走完整安装包；之后的版本如果没有再改动原生组件，可以继续使用 `app.asar` 快速更新。

### 转码安全边界

- 转码器只接受本地母带文件路径，调用参数固定为 `-nostdin -y -hide_banner -loglevel error -max_alloc 536870912 -protocol_whitelist file -i <src> -map 0:a:0 -vn -sn -dn -map_chapters -1`，仅输出 FLAC 到 `userData/transcode-cache`。
- 不解析网络协议、不启用视频/字幕/章节输出、不写交互输入；单次分配上限 512MB，任务 15 分钟超时，缓存总量超过 3GB 自动清理最旧文件。
- 普通 MP3 / FLAC / WAV / M4A / AAC / OGG / Opus 由 Chromium 内置解码，不经过随包 `ffmpeg.exe`。