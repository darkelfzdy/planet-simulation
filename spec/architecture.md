# Cloudflare Pages 部署适配 · 技术架构与操作指南

本页记录 [V1.0 产品规格](product.md)的设计和拟用操作步骤。以[交接状态](status.md)为准判断哪些已实现、哪些经过线上验证。首次实际部署后需校准控制台名称和工具版本。

## 系统边界

GitHub 保存源码与规格。Pages 从 `cf-tmp` 构建，静态服务负责普通资源，唯一的边缘函数负责地球 ZIP 下载。模拟、渲染、解压及存档仍在浏览器执行。

上游代码定位：

- [地球加载入口](../src/ui/builtin-earth.ts)先查[本地存储](../src/ui/world-store.ts)中的 `earth-reference`，找到时直接复用。IndexedDB 和 HTTP 缓存是两套机制，更新站点不保证替换本地档案。
- [存档打包](../src/world-package.ts)使用 ZIP 并记录地球档案哈希。传输层须恢复原始字节。
- [上游构建命令](../package.json)、[WASM 构建](../scripts/build-wasm.cjs)和[打包校验](../scripts/verify-package.cjs)是构建流程的依据。仓库中的 `site/` 缺少生成物，不能直接部署。

## 部署模块

| 路径 | 职责 |
| --- | --- |
| `cloudflare/build.cjs` | 准备工具链，编排上游构建和发布前检查，报告阶段、耗时和错误 |
| `cloudflare/prepare-assets.cjs` | 生成独立副本，分片、校验、配置路由和补充必要署名 |
| `cloudflare/deploy.test.cjs` | 使用 Node.js 内置测试框架验证部署适配 |
| `functions/engine/data/earth/earth.planet.zip.js` | 由 Pages 从项目根目录发现的单一路由函数 |
| `dist-cloudflare/` | 临时静态输出，含 `_routes.json`；不提交，不放入函数源码或开发文档 |

构建脚本沿用上游 CommonJS 风格，优先使用 Node.js 标准库。边缘函数使用平台原生接口。实际文件调整时同步本表。

## 构建与发布前检查

1. 保留 Pages 的自动依赖安装，本地先执行 `npm ci`。`CF_PAGES=1` 时，若找不到 rustup，入口通过 curl 调用 Rust 官方安装器，再安装指定 Rust 和 `wasm32-unknown-unknown` 目标。本地使用已有 rustup 默认工具链。
2. 顺序执行 `npm run build:all`、`npm run build:wasm`、`npm run verify:package`。按[上游发布检查表](../docs/release-checklist.md)确认关键文件存在且非空。原始校验依赖完整 ZIP，必须先于分片。
3. 仅清理已核实的专用输出目录，复制构建好的 `site/`。所有部署改写在副本中完成，不回写上游受控文件。
4. 在副本首页品牌下补充「星球推演 · 世界生成器」和[源码地址](https://github.com/yuuranku/planet-simulation)，适配地球仪模组请求。用同一版本的上游 `buildCatalog` 重建模组清单，再按协议切割并校验，移除副本完整 ZIP。生成 `_headers`、`_routes.json`，复制 `LICENSE`、`NOTICE.md` 和 `android/assets/licenses` 中的声明，保留站内许可证。
5. 核对路由、资源、文件数及大小。任何检查失败均输出可定位的原因并以失败状态退出。成功后由 Pages 统一发布函数和静态文件。

## 分片与请求协议

- 目标目录为输出根下的 `engine/data/earth/`。设原文件共 N 字节，`earth.planet.zip.001` 保存前一半（奇数时多一字节），`.002` 保存余下部分。固定先 001 后 002，无分片清单。
- 在构建时使用原文件和按序读取的两片分别计算 SHA-256，并比较总字节数。原文件超过 50 MiB 或新出现其他超限文件时报告路径并阻止部署。
- `_routes.json` 采用版本 1，`include` 只列 `/engine/data/earth/earth.planet.zip`，`exclude` 为空。按路径匹配，不固定查询参数值。分片路径不得再次调用函数。
- 函数用 `env.ASSETS.fetch()` 读取同次部署的两个固定静态路径；不把客户端的查询参数、Range 或条件请求透传给分片。先检查两片的状态、响应体及内容类型，防止缺失资源回退为首页 HTML。
- GET 按序流式转发为 `application/zip`，不整包缓冲、不逐字节复制、不在边缘重算哈希。HEAD 返回对应响应头且无正文；其他方法返回 405。V1 忽略 Range 并返回完整 GET 响应。
- 响应开始前发现错误则返回非成功状态；开始后出错则中止流并释放未使用的读取资源。保留平台默认静态缓存，不额外设置长期强缓存。

## 测试与验收方法

| 层级 | 验证方法 |
| --- | --- |
| 上游基线 | 按 [AGENTS.md](../AGENTS.md) 第 6 节执行适用的提交前检查；记录基线问题，区分适配回归。 |
| 适配专项 | 构建后运行 `node --test cloudflare/deploy.test.cjs`。覆盖奇偶切割、大小边界、额外超限文件、重复构建、原件不变、模组清单、署名、路由、错误回退和流中断。 |
| 本地集成 | 在 Linux 仓库根目录先执行 `node cloudflare/build.cjs`，再运行 `npx wrangler@4.177.0 pages dev dist-cloudflare --port 18971 --compatibility-date 2026-12-01`。访问 `http://127.0.0.1:18971/`，检验带与不带查询参数的 GET、HEAD、下载哈希和游戏入口。`dist-cloudflare/` 及 `.wrangler/` 为临时目录，提交时显式指定源码和文档路径。 |
| 真实部署 | 对照 [FR-01 至 FR-08、NFR-01 至 NFR-04](product.md) 核验。记录部署提交、日期、构建耗时、CPU 指标、浏览器验证结果及未测项。 |

### 平台限制与待验证风险

免费方案规划值：单文件 25 MiB、每站 20,000 个文件、每月 500 次构建、每次 20 分钟；函数与同账户 Workers 共享每日 10 万次请求，单次 CPU 10 ms。实施和排障时复核 [Pages 限制](https://developers.cloudflare.com/pages/platform/limits/)、[构建环境](https://developers.cloudflare.com/pages/configuration/build-image/)、[函数计费](https://developers.cloudflare.com/pages/functions/pricing/)及 [Workers 限制](https://developers.cloudflare.com/workers/platform/limits/)。

首要验证 Rust 工具链准备及编译耗时、流式拼接的真实 CPU 用量。网络下载时长不能代替 CPU 指标。本地模拟通过也不能证明免费版实测通过。若必须改动上游、改变部署方式或产生费用，先报告影响并征求用户确认。

## 部署与维护

### 首次设置（控制台步骤待 M6 实测）

1. 在 Cloudflare 控制台进入 Workers 和 Pages，创建 **Pages** 项目，选择连接 Git，授权访问自己的 GitHub Fork。
2. 项目名决定 `pages.dev` 地址。选择生产分支 `cf-tmp`，框架预设选 None，根目录留空。构建命令填 `node cloudflare/build.cjs`，输出目录填 `dist-cloudflare`。在生产环境变量设 `NODE_VERSION` 为 `26.15.0`（本地实测版本），保留自动安装依赖。Rust 由脚本准备，不用在 GitHub 配令牌。保存并部署。
3. 在构建的分支控制中开启生产自动部署，把预览分支设为 None。核对[分支控制说明](https://developers.cloudflare.com/pages/configuration/branch-build-controls/)。
4. 在部署记录查看首次构建日志，应出现 `verify-package: PASS` 和 `部署检查通过`。确认生产提交与预期一致，使用项目固定地址而非单次部署地址，避免切换来源后找不到本地存档。
5. 用独立浏览器配置测试首次加载，避免删除个人存档。核验首页、署名、随机星球、地球、推演、保存和刷新读档。检查 WASM 实际运行，并在控制台核对函数调用、CPU 和免费方案。
6. 在生产网址后追加 `/engine/data/earth/earth.planet.zip?build=1703r1` 下载。可让 AI 复核：与该次构建日志中的字节数、SHA-256 对照，并测试解压。验证日常 `cf-tmp` 推送触发构建，`main` 同步不触发。

### 更新上游

先备份重要存档。同步原作者更新时，明确选择 Fork 的 `main` 为目标，不要直接同步到默认分支 `cf-tmp`。请 AI 检查兼容性后，将 `main` 单向合入 `cf-tmp`，本地验证通过后推送。核对生产结果，分别记录已合入的上游基线和成功部署的提交。

可复制给新会话的提示词：

> 请按 AGENTS.md 和 spec/index.md 开始工作，用 Git 核实 spec/status.md 中的上游基线，比较它与最新 main。检查工具链和构建命令、资源路径及大小、地球加载和路由、浏览器服务依赖、存档、许可证和署名。列出影响、必要的调整及验证方法。先报告，不合并、不推送。

### 排障、重试与回滚

- **构建失败**：在 Pages 的部署记录打开失败项，找首个错误及耗时。先区分依赖、Rust 目标、上游校验或文件超限。临时网络错误可重试该次部署；代码问题修复后推送新提交。
- **地球下载失败**：检查请求路径、响应类型和两片是否存在，排除 HTML 回退，再查函数日志和账户额度。不要通过清空网站数据排障，可能丢失存档。
- **新版本异常**：在部署记录选择上一次正常的生产部署并回滚，核对生产地址，再修复分支。回滚不修改 Git 历史或本地存档；下一次生产推送仍可替换回滚版本。

## 重要决策

| 编号 | 选择与原因 |
| --- | --- |
| ADR-01 | Pages 原生 Git 集成，减少部署工作流及令牌管理。 |
| ADR-02 | 二进制切割，避免 7z 解码依赖和存档哈希变化。 |
| ADR-03 | 在边缘恢复 ZIP，保留前端地址和加载流程；代价是占用函数免费额度。 |
| ADR-04 | 固定等分两片。当前仅一个超限文件，新增情况由上游检查处理。 |
| ADR-05 | 沿用 IndexedDB，不引入额外长期缓存和失效管理。 |
| ADR-06 | 独立适配目录降低上游合并冲突。仅在根目录 `AGENTS.md` 追加 AI 工作入口，在 `README.md` 开头提供在线体验和部署指南，保留上游正文。 |
| ADR-07 | 不用额外云存储，简化维护并遵守零成本约束。 |
| ADR-08 | 中文操作指南并入本页，初期只维护五份文档，避免重复。 |
| ADR-09 | 署名后、分片前刷新模组清单，使首页哈希和入口偏移反映实际部署内容，同时保留完整 ZIP 的逻辑路径和哈希。 |
| ADR-10 | 在清单生成后写入 Pages 静态资源 `_headers`，按 FR-05 开启跨源隔离，允许新版地区计算使用共享内存。第三方跨域资源需兼容 COEP；同源 ZIP 函数不承担页面隔离配置。 |
| ADR-11 | Pages 对 `engine/globe/globe.html` 返回 308。仅在副本 `engine/app/mod-launch.js` 和 `__mods/sw.js` 的目录 URL 处理点追加精确映射，直接请求 `engine/globe/globe`。保持清单键、禁止跳转和内容校验；匹配点缺失、重复或入口变化时阻断发布。 |
