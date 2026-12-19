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