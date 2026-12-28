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
| 新建 `v1.2.3` 形式的版本标签，也兼容 `app-v1.2.3` | 构建双端并归档到 GitHub Release，不重复发布网站或覆盖线上热更新 |

日常操作在仓库根目录执行，无需创建标签。

```bash
gh workflow run ci.yml --ref main
gh workflow run hot-update.yml --ref main
gh workflow run app-build.yml --ref main -f platform=android
gh workflow run app-build.yml --ref main -f platform=ios
gh workflow run app-build.yml --ref main -f platform=both
```

以上命令依次为单独发布网站、单独热更新、临时打包 Android、iOS、双端。临时包由 [Mobile apps](.github/workflows/app-build.yml) 保留 14 天，默认构建双端。

正式版本在已验收的提交上创建并推送版本标签。双端成功后归档调试 APK、未签名 IPA、模拟器包、热更新 ZIP 及签名清单、提交与运行记录、SHA-256 校验值和发布说明。标签用于追溯，不会自动修改 App 内的原生版本号。正式归档不代表商店签名或上架。

## 启用线上热更新

更新服务使用独立 Worker 和 R2。未启用时，App 仍可用内置页面访问线上目录。正式启用前核对 Cloudflare 账号、仓库和域名，另行安排发布。

1. 在相应 Cloudflare 账号创建私有 R2 存储桶 `ke-wan-ji-updates`。执行 `npm run build:updates`，然后在 `update-worker/` 内运行 `npx --yes cf@1.4.0 deploy --prebuilt --no-provision` 发布同名 Worker。确认地址与 [mobile.json](mobile.json) 的 `origin` 一致。不要在仓库根目录执行这条部署命令。
2. `mobile.json` 的 `pin` 只存公钥指纹。当前安装包对应的签名私钥保存在构建机的 `~/.config/ke-wan-ji/mobile-signing.pem`，应单独安全保管。使用 GitHub Actions Secret `MOBILE_SIGNING_KEY` 保存该私钥。可通过 `gh secret set MOBILE_SIGNING_KEY -R tvgh/game-ideas-store < ~/.config/ke-wan-ji/mobile-signing.pem` 从文件输入。禁止提交私钥或打印内容。仅在建立新签名身份时运行 `node --experimental-strip-types scripts/mobile-key.mjs`，脚本拒绝覆盖已有文件。更换指纹后重新分发原生包。
3. 用仅有更新桶对象写权限的 Cloudflare 用户 API 令牌设置 GitHub Secret `MOBILE_R2_TOKEN`。发布脚本校验令牌后通过 R2 的 S3 兼容接口上传，复用仓库变量 `CLOUDFLARE_ACCOUNT_ID`。保持网站部署和数据写入令牌原有权限。最后将仓库变量 `MOBILE_UPDATES_ENABLED` 设为 `true`。
4. 从 main 手动运行 [Mobile web update](.github/workflows/hot-update.yml) 可独立发布热更新。自动和手动路径共用[发布步骤](.github/actions/mobile-update/action.yml)，开关关闭时只测试和构建。工作流先上传 ZIP 并从 Worker 下载比对。若 main 的前端内容已变化，保留当前清单，等新版本发布。仅导入数据或更新后端不会打断热更新。

## 版本和故障恢复

- 兼容的前端改动只更新 Web 资源。新增游戏和兼容的后端变更不需要发布客户端。原生插件、权限、图标或运行环境变化应重新打包。涉及原生兼容性时同步递增 `mobile.json` 的 `native`、Android `versionName`、iOS `MARKETING_VERSION`，并递增原生构建号。
- App 启动和回到前台时检查清单，只接受和原生版本一致、构建号更高且签名有效的更新。CI 以提交的 Unix 时间戳为构建号。Capgo 插件校验 ZIP 后在进入后台时切换。启动时先挂载目录再确认成功，数据网络故障不影响确认。15 秒内未确认会回滚到上一个可启动的版本，并跳过标记失败的包。
- 如果版本已启动却发现业务问题，撤销问题代码后以更新的提交重新发布。旧清单不会让已更新的手机降级。暂停发布可关闭 Actions 变量，停止设备下载已发布包还需撤下 R2 中的 `latest.json`。
