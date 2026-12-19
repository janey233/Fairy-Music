# 热补丁与在线发布（GitHub）

Fairy Music 的更新分两条通道：

| 通道 | 覆盖范围 | 体积 | 生效方式 |
| --- | --- | --- | --- |
| **热补丁（hotpatch）** | 渲染层：`renderer/` 下的 HTML、CSS、JS、图标素材 | 约 0.5 MB | 应用内一键下载 → 校验 → 解压到用户目录 → 重启生效，无需重新安装 |
| **完整安装包（installer）** | 全部（含 `main/` 主进程、音频宿主等原生组件） | 约 120 MB | 下载 Inno Setup 安装包覆盖安装到原目录 |

> 主进程代码（`main/*.js`）不在热补丁范围内。只要本次改动只涉及界面、样式、交互逻辑（`renderer/`），就可以走热补丁。

## 1. 工作原理

1. 应用启动时，本地静态服务把 `http://127.0.0.1:<端口>/app/` 指向渲染层：**优先读覆盖层** `<userData>/hotpatch/current/`，没有的文件回落到安装包自带的 `renderer/`。
2. 「设置 → 关于 → 热补丁与在线更新」里填更新源：GitHub 仓库简写 `owner/repo`（优先读最新 Release 的 `manifest.json` 资产，失败再回落到 `main` / `master` 分支的 `release/manifest.json`）或任意 `https://` 清单地址。
3. 检查更新 → 读取 `manifest.json` → 版本号比当前高即可用：
   - `hotpatchUrl` 指向的 zip 下载到暂存目录；
   - 校验 `sha256`；
   - 用系统自带 `tar.exe` 解压（zip 根目录需含 `index.html`）；
   - 替换覆盖层并写入 `current.json` 元数据；
   - 重启后生效。可随时「移除热补丁」回滚到安装包自带版本。
4. 清单里没有 `hotpatchUrl` 或 `minVersion` 高于当前版本时，只提供「打开完整安装包下载」。

### manifest.json 字段

```json
{
  "version": "5.36.0",
  "notes": "更新说明…",
  "publishedAt": "2026-12-19T00:00:00.000Z",
  "minVersion": "5.36.0",
  "hotpatchUrl": "Fairy-Music-hotpatch-5.36.0.zip",
  "sha256": "<zip 的 sha256>",
  "size": 520000,
  "installerUrl": "Fairy-Music-Setup-5.36.0-x64.exe",
  "installerSha256": "<安装包的 sha256>",
  "installerSize": 125654594
}
```

`hotpatchUrl` / `installerUrl` 可以是相对清单地址的相对路径，也可以是完整 URL。

## 2. 本地生成

```powershell
# 在工程根目录；先打包出安装包时同时写入 installerUrl
npm run installer

# 生成 release/Fairy-Music-hotpatch-5.36.0.zip 与 release/manifest.json（相对路径）
npm run hotpatch

# 发布到 GitHub Releases 时，把链接写成绝对地址（tag 与版本号一致）
node tools/make-hotpatch.mjs --base-url "https://github.com/<owner>/<repo>/releases/download/v5.36.0"

# 也可以自定义备注 / 最低版本
node tools/make-hotpatch.mjs --notes "修复 xxx" --min-version 5.36.0
```

更新说明默认读取 `release/notes/<version>.md`。

## 3. 发布到 GitHub（任选其一）

### 方式 A：GitHub Releases（推荐）

1. 在 GitHub 新建仓库（公开或私有均可；私有仓库需要能带 token 访问 raw / release，客户端目前只支持公开地址）。
2. 推送代码：`git init && git add . && git commit -m "v5.36.0" && git remote add origin <url> && git push -u origin main`。
3. 打 tag 并推送：`git tag v5.36.0 && git push origin v5.36.0`。
4. `.github/workflows/release.yml` 会在 tag 推送后自动打包安装包与热补丁，创建 / 更新 Release，并上传：
   - `Fairy-Music-Setup-<ver>-x64.exe`
   - `Fairy-Music-hotpatch-<ver>.zip`
   - `manifest.json`（其中链接已替换为 Release 资产绝对地址）
5. 在应用里填 `owner/repo` 即可：客户端会先读 `https://github.com/<owner>/<repo>/releases/latest/download/manifest.json`（最新 Release 的清单资产，相对资产路径也会解析到同一 Release）；`raw.githubusercontent.com` 不可达的网络会自动跳过，不用手动填完整地址。

### 方式 B：仓库内 release/ 目录（配合 `owner/repo` 简写）

```powershell
# 1) 生成带 Release 资产绝对地址的清单与 zip
node tools/make-hotpatch.mjs --base-url "https://github.com/<owner>/<repo>/releases/download/v5.36.0"
# 2) 把 release/manifest.json 与 release/Fairy-Music-hotpatch-5.36.0.zip 一起提交并推到 main/master
```

之后在应用内更新源只填 `owner/repo` 即可：客户端优先读最新 Release 的 `manifest.json` 资产，读不到时回落到 `raw.githubusercontent.com/<owner>/<repo>/main|master/release/manifest.json`。仓库内 `release/` 方式仅用于尚未发布 Release 的仓库。

## 4. 热补丁开发约定

- 只改 `renderer/` 下的文件；每次发版同步升 `package.json` 的 `version`。
- 新增的渲染层资源放进 `renderer/assets/` 或 `renderer/js/`，会被 `tools/make-hotpatch.mjs` 的白名单自动带上。
- 热补丁 zip 被解压后的根目录必须能直接看到 `index.html`；脚本已按这个结构打包（不要手动再套一层目录）。
- 更新后若界面异常：设置 → 关于 → 移除热补丁 → 重启，即可回到安装包版本。

## 5. 自动化发布（推荐）

仓库自带 `.github/workflows/release.yml`，日常只需要一条命令：

```powershell
# 改完代码并更新了 package.json 的 version 与 release/notes/<version>.md 后
npm run publish            # 或 npm run publish -- "自定义提交说明"
```

脚本会 `git add -A` → 提交 → 推送 `main`；tag `v<version>` 由 Actions 在检测到新版本号后自动创建，不需要手动打 tag。

GitHub Actions 的行为：

- 推送到 `main` 且 `package.json` 的版本号对应 tag 尚不存在：自动 `npm run installer` + 生成热补丁与 `manifest.json`，创建 `v<version>` tag 并发布 GitHub Release（安装包、热补丁 zip、`manifest.json` 三个资产）。
- 推送到 `main` 但版本号没变（对应 tag 已存在）：只跑语法检查，不重复发布。
- 推送 `v*` tag 或在 Actions 页面手动 `workflow_dispatch`：强制重新打包并更新该版本的 Release。

热补丁的 `minVersion` 取当前版本号：低版本客户端不会拿到不兼容的渲染层补丁，而是被引导下载完整安装包。

应用内「设置 → 关于 → 热补丁与在线更新」填写 `owner/repo`（优先读最新 Release 的 `manifest.json` 资产，回落到 `main` 分支的 `release/manifest.json`），或直接填清单地址 `https://github.com/<owner>/<repo>/releases/download/v<version>/manifest.json`。