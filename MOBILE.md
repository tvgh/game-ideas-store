# 游戏点子移动端

Web、Android 和 iOS 共用 `web/src`。本地安装包内置 Vite 生成的页面，目录和媒体仍然需要联网。手机通过 Capacitor 原生 HTTP 读取主站的 `/stats`、`/ideas` 和详情，分享链接指向主站。试玩和外部资料在系统浏览器组件中打开。App 不需要 D1、R2 或写入凭据。

## 日常开发

使用 Node.js 24 和 npm。第一次在干净的工作副本执行 `npm ci`。日常修改页面、筛选和查询后运行 `npm test`，用原有 `npm run dev` 预览。不要在原生工程的 public 目录直接改页面，下一次同步会重新生成。

| 命令 | 产物 |
| --- | --- |
| `npm run mobile:sync` | 生成 `dist-app/` 并同步到两个原生工程 |
| `npm run mobile:android` | 生成 `packages/gameidea-debug.apk` |
| `npm run mobile:ios` | 生成 `packages/gameidea-simulator.zip` 和 `packages/gameidea-unsigned.ipa` |
| `npm run build:updates` | 在 `update-worker/` 下构建只读更新服务 |
| `npm run mobile:bundle` | 在 `mobile-out/` 生成按 SHA-256 命名的 ZIP 和已签名的 `latest.json` |

- Android 使用 JDK 21、SDK Platform 37.0 和 Build Tools 36.0.0。设置 `JAVA_HOME` 和 `ANDROID_HOME`，或使用脚本支持的独立工具目录。需要 Android 8 及以上，建议更新系统 WebView 以支持网页使用的弹出菜单。APK 使用调试签名。不同机器和临时 CI 运行器的调试证书可能不同，覆盖安装需要相同证书。
- iOS 目标为 iOS 17 及以上，使用 macOS 和 Swift Package Manager。Capacitor 9 官方要求 Xcode 27 及以上。为缩短排队时间，CI 使用 `macos-latest` 的默认 Xcode，实际版本见构建日志。若出现 Xcode 兼容性问题或 Xcode 27 运行器供应恢复，可将 [app-build.yml](.github/workflows/app-build.yml) 中 `runs-on` 的 `macos-latest` 改回 `xcode-27`，推送后重新触发 Mobile apps。
  解压模拟器包后，可用 `xcrun simctl install booted App.app` 安装。真机需要在 Xcode 打开 `ios/App/App.xcodeproj`、选择开发团队并签名。未签名的 IPA 无法直接安装。
## 发布规则

推送到 `main` 时，[CI](.github/workflows/ci.yml) 根据本次推送的所有文件判断是否需要热更新，等 Worker 和 Render 都通过验收后再发布热更新。前端和后端一起修改也只安装一次依赖、跑一次测试。Render 服务仍单独执行自身的构建。

| 变更或操作 | 结果 |
| --- | --- |
| 仅 Markdown、`docs/**`、旧服务根目录 ideas 数据 | 跳过构建 |
| 后端代码 | 发布 Worker 和 Render |
| `web/**` 中的非文档文件、`index.html`、`vite.config.ts`、`mobile.json`、`package.json` 或锁文件 | 发布网站并热更新双端 |
| 新建正式版本标签 | 按下表发布和归档 |

日常操作在仓库根目录执行，无需创建标签。

```bash
gh workflow run ci.yml --ref main
gh workflow run hot-update.yml --ref main
gh workflow run app-build.yml --ref main -f platform=android
gh workflow run app-build.yml --ref main -f platform=ios
gh workflow run app-build.yml --ref main -f platform=both
```

以上命令依次为单独发布网站、单独热更新、手动打包 Android、iOS、双端。手动打包默认构建双端，Actions 构件保留 14 天。**在 main 手动打包成功会更新公开下载**。仅需内部测试时，选择非 main 分支手动打包。

## 首页安装包下载

PC 网页首页的「下载 APP」面板在展开时才读取版本清单。安卓二维码和按钮使用同一个固定直链。以下三个地址由独立的标准存储桶 `ke-wan-ji-downloads` 和 Cloudflare CDN 直接提供，均不经过业务 Worker。

| 对象 | 用途 | CDN 缓存 |
| --- | --- | --- |
| [android/latest.apk](https://download.gameidea.net/android/latest.apk) | 调试签名 APK | 300 秒 |
| [ios/latest.ipa](https://download.gameidea.net/ios/latest.ipa) | 未签名 IPA | 300 秒 |
| [latest.json](https://download.gameidea.net/latest.json) | 各平台版本、工作流运行序号、提交、发布时间、字节数和 SHA-256 | 60 秒 |

- [Mobile apps](.github/workflows/app-build.yml) 在 main 手动构建成功或正式原生标签归档成功后运行 `downloads`。双端都成功才发布双端包。单平台仅替换对应文件。网站和热更新流程不发布安装包。手动构建显示工作流编号，正式标签显示发布版本号，原生版本号仍按项目配置。
- [发布脚本](scripts/publish-downloads.mjs) 在同一队列中读取 R2 源站清单，按各平台的工作流运行序号跳过旧任务。先验证所有目标安装包，再上传并回读比对，最后写清单。若上传中断，在原运行重试失败的下载发布任务即可。各地缓存独立过期，清单和文件短时间内可能不同步。历史正式包保留在 GitHub Releases。
- 仓库 Secret `DOWNLOADS_R2_TOKEN` 为仅允许读写下载桶对象的 R2 用户 API 令牌，账号沿用 `CLOUDFLARE_ACCOUNT_ID`。与私有热更新桶及其凭据隔离。下载桶只放上述公开文件，绑定 `download.gameidea.net`，CORS 允许任意来源匿名 GET、HEAD。站点缓存规则仅匹配该域名的三个路径，允许缓存并遵循源站的 `s-maxage`，浏览器遵循 `max-age=0`。
- 验收时用 GET 请求清单和两个安装包，核对下载响应的 `Content-Disposition`、文件大小和 SHA-256。连续 GET 验证 CDN 命中，单独的 HEAD 请求可能显示 DYNAMIC。

## 按标签正式发布

每次选一个范围，使用三段数字版本号。推送新标签后，GitHub Actions 使用标签指向的提交构建。所有成功的正式发布都在 [GitHub Releases](https://github.com/tvgh/game-ideas-store/releases) 留存对应产物、发布说明、提交和运行链接（`BUILD.txt`）以及文件校验值（`SHA256SUMS`）。

| Git Tag 示例 | 触发行为 | 归档产物 |
| --- | --- | --- |
| `web-v1.2.0` | 部署 Cloudflare Worker 和 Render，双站通过后发布 App 热更新 | 网站静态资源 `web.zip`、热更新 ZIP 和签名清单 |
| `server-v1.2.0` | 仅部署网站和后端，跳过热更新 | 网站静态资源 `web.zip` |
| `ota-v1.2.0` | 仅发布 Android、iOS 共用的 App 热更新 | 热更新 ZIP 和签名清单 |
| `android-v1.2.0` | 仅构建 Android，不申请 macOS 运行器 | 调试 APK |
| `ios-v1.2.0` | 仅构建 iOS | 无签名 IPA、模拟器 ZIP |
| `app-v1.2.0` | 同时构建 Android 和 iOS | APK、IPA、模拟器 ZIP、热更新 ZIP 和签名清单 |
| `v1.2.0` | 保留原有双端发布入口，行为与 `app-v1.2.0` 相同 | 同上 |

网站和热更新标签会写入生产环境。原生标签打包归档后会更新首页下载，双端包中附带的热更新文件不会上传 R2。标签不会改写原生版本号，也不会触发苹果签名或商店上架。

### 示例与验收

以下示例从远端 `main` 创建一个仅 Android 的正式版本。执行前将 `tag` 换成目标范围和未使用的版本号，核对提交后再推送。手动打包时注意区分公开下载和内部测试分支。

```bash
git fetch origin main --tags
sha=$(git rev-parse origin/main)
git show --no-patch --oneline "$sha"
tag=android-v1.2.0
git tag "$tag" "$sha" && git push origin "refs/tags/$tag"
```

在 [Actions](https://github.com/tvgh/game-ideas-store/actions) 按标签确认运行成功。也可以执行以下命令，核对 `headBranch` 为目标标签、`headSha` 为目标提交，再查看归档文件。

```bash
gh run list --event push --commit "$sha" --json headBranch,headSha,conclusion,url
gh release view "$tag" --json tagName,url,assets
```

- 只响应新建标签。代码改动后使用新版本号，避免移动已发布的标签。旧提交使用该提交当时的工作流配置。
- [iOS 运行器巡检](.github/workflows/retry-ios-runner.yml) 在默认分支每 5 分钟检查一次 Mobile apps，也可从 Actions 手动启动巡检。GitHub 调度繁忙时可能延迟。巡检覆盖 app-v1.0.0 起、最近 30 天内的标签构建和手动打包。
- 只重试 GitHub 明确报告托管运行器分配失败且没有开始执行任何步骤的 iOS 任务。同批 Android 须已成功或未安排。排队中、执行中、已成功、手动取消、编译和签名失败均跳过。成功后按原流程归档。
- 每次工作流首次构建之外最多重跑 50 次，手动重跑也计入。达到上限后停止，原失败记录保留在 Actions。不要删除或移动已发布标签。需要手动重试时在原运行页面选择 iOS 任务，或执行 `gh run rerun <运行 ID> --job <iOS 任务 ID>`。
- `web-`、`server-`、`ota-` 与主站发布共用队列。标签代码若与远端 `main` 不一致，工作流会停止，文档和旧服务 JSON 数据差异除外。标签触发与分支触发独立，同一个提交若已自动发布，再推送网站或热更新标签会重发对应内容。
- `web-` 和 `ota-` 要求 `MOBILE_UPDATES_ENABLED=true`。若发布期间前端已变化，旧包不会覆盖当前更新清单。构建号来自提交时间，同一提交换标签不会让手机重复安装。业务回滚应撤销代码并用更新的提交发布。

## 启用线上热更新

更新服务使用独立 Worker 和 R2。未启用时，App 仍可用内置页面访问线上目录。正式启用前核对 Cloudflare 账号、仓库和域名，另行安排发布。

1. 在相应 Cloudflare 账号创建私有 R2 存储桶 `ke-wan-ji-updates`。执行 `npm run build:updates`，然后在 `update-worker/` 内运行 `npx --yes cf@1.4.0 deploy --prebuilt --no-provision` 发布同名 Worker。确认地址与 [mobile.json](mobile.json) 的 `origin` 一致。不要在仓库根目录执行这条部署命令。
2. `mobile.json` 的 `pin` 只存公钥指纹。当前安装包对应的签名私钥保存在构建机的 `~/.config/ke-wan-ji/mobile-signing.pem`，应单独安全保管。使用 GitHub Actions Secret `MOBILE_SIGNING_KEY` 保存该私钥。可通过 `gh secret set MOBILE_SIGNING_KEY -R tvgh/game-ideas-store < ~/.config/ke-wan-ji/mobile-signing.pem` 从文件输入。禁止提交私钥或打印内容。仅在建立新签名身份时运行 `node --experimental-strip-types scripts/mobile-key.mjs`，脚本拒绝覆盖已有文件。更换指纹后重新分发原生包。
3. 用仅有更新桶对象写权限的 Cloudflare 用户 API 令牌设置 GitHub Secret `MOBILE_R2_TOKEN`。发布脚本校验令牌后通过 R2 的 S3 兼容接口上传，复用仓库变量 `CLOUDFLARE_ACCOUNT_ID`。保持网站部署和数据写入令牌原有权限。最后将仓库变量 `MOBILE_UPDATES_ENABLED` 设为 `true`。
4. 从 main 手动运行 [Mobile web update](.github/workflows/hot-update.yml) 可独立发布热更新。自动、手动和标签发布共用[发布步骤](.github/actions/mobile-update/action.yml)，开关关闭时自动和手动路径只测试和构建，要求热更新的正式标签会报错。工作流先上传 ZIP 并从 Worker 下载比对。若 main 的前端内容已变化，保留当前清单，等新版本发布。仅导入数据或更新后端不会打断热更新。

## 版本和故障恢复

- 在 Android 或 iOS 的首页或趋势页，点左上角的 gameidea.net 标志即可打开「应用更新」弹窗，查看当前构建版本并下载可用更新。下载期间请保持应用打开。下载完成后点「立即生效」重新加载，或切到后台再返回。目录刷新按钮只更新游戏数据。
- 若下载中断，重新点左上角标志可重试尚未生成校验值的失败下载。自动检查不会重试失败记录。已下载并因启动失败而回滚的版本仍会跳过。
- 兼容的前端改动只更新 Web 资源。新增游戏和兼容的后端变更不需要发布客户端。原生插件、权限、图标或运行环境变化应重新打包。涉及原生兼容性时同步递增 `mobile.json` 的 `native`、Android `versionName`、iOS `MARKETING_VERSION`，并递增原生构建号。
- App 启动和回到前台时检查清单，只接受和原生版本一致、构建号更高且签名有效的更新。CI 以提交的 Unix 时间戳为构建号。Capgo 插件校验 ZIP 后在进入后台时切换。启动时先挂载目录再确认成功，数据网络故障不影响确认。15 秒内未确认会回滚到上一个可启动的版本，并跳过标记失败的包。
- 如果版本已启动却发现业务问题，撤销问题代码后以更新的提交重新发布。旧清单不会让已更新的手机降级。暂停发布可关闭 Actions 变量，停止设备下载已发布包还需撤下 R2 中的 `latest.json`。
