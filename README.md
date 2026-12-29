<div align="center">

<img src="docs/logo.svg" width="82" alt="映造 MIRA">

# 映造 MIRA · AI 商品创作工作台

**20 款商品，40 张成片。只改了一罐面霜的阴影，要重发几张？**

<img src="docs/stack.svg" width="510" alt="React 19 · Vite 8 · FastAPI · Tauri 2 · 1842 tests"><br>
<sub>项目更新于 2026-12-29 20:16（北京时间）</sub>

**[打开实景摄影棚 ↗](https://soosdsgzc.github.io/mira/)** · [离线试摆 ZIP](https://github.com/soosdsgzc/mira/releases/download/v0.7.0/MIRA-0.7.0-offline.zip) · [产品复盘](https://github.com/soosdsgzc/soosdsgzc/blob/main/projects/mira.md)<br>
[工作流程](#工作流程) · [技术实现](#技术实现) · [快速开始](#快速开始) · [验收记录](docs/verification.md)

</div>

## 先试一张

同一个窗边石台，松枝放在香氛瓶脚边刚好，换成矮罐就容易挡住标签。打开[在线试摆](https://soosdsgzc.github.io/mira/)，试试这三个动作。

1. 选 **栖木面霜**，切到 **竖版 3:4**。把罐子往右下拖到松枝后面，看看哪里压了线，哪里遮了字。
2. 点 **落回摆放线**。把「这张的阴影」调淡，观察罐底和台面的接缝。
3. 点 **并排试样**。在六张图里选一张，点「下载当前成片」导出 JPG。方图为 1080 × 1080，竖版为 1080 × 1440。

[![从高瓶切换到矮罐，拖动到松枝后，纠正压线、调整单张阴影，对照六张图后下载](docs/demo.gif)](https://soosdsgzc.github.io/mira/)

[桌面试摆](docs/studio.png) · [遮挡提醒](docs/warning.png) · [回到摆放线](docs/aligned.png) · [六张对照](docs/proof.png) · [下载确认](docs/download.png)<br>
[手机试摆](docs/mobile.png) · [手机对照](docs/mobile-proof.png) · [手机导出](docs/mobile-download.png)

> 在线版和离线 ZIP 都是 0.7.0 的摄影棚体验。可以换本地商品图、背景和前景。图片留在页面里，刷新会丢弃改动。示例使用预置素材，摆放、遮挡检查、合成和 JPG 导出在浏览器内完成，无需账号或模型密钥。批量审稿和 ZIP 交付请启动本机工作台。

## 工作流程

![在线试摆三款、比较六张、保存一张。本机先审六张，再完成四十张的交付，只补发改动的一张。](docs/workflow.svg)

### 先让高瓶、矮罐和礼盒各站一次

在本机首页选「实景摄影棚 → 试用 · 窗边石台」。高瓶要看瓶盖有没有出框，矮罐要看标签，礼盒要看边角。先看三种外形各自的方图和竖版。确认这 6 张后，再审其余 17 款的 34 张。

[![映造工作台首页，包含实景摄影棚、系列出图、活动创作台与批量上新](docs/workbench.png)](docs/workbench.png)

### 只改面霜方图的阴影

这次用 20 款练习商品走完了交付。先打一个完整包，再回到栖木面霜的**方图**，把「这张的阴影」从 89% 调到 49%。

| 步骤 | 审稿台的变化 | 交给运营的文件 |
| --- | --- | --- |
| [确认试样](docs/samples.png) | 先审 3 款 × 2 个画幅 | 还不交付 |
| [整批复核](docs/review.png) | 确认其余 34 张，全部通过 | 完整包，40 张 JPG |
| [重审一张](docs/delta.png) | 39 张保留通过状态，面霜方图重新确认 | 补发包，1 张 JPG |
| [重下原包](docs/delivery.png) | 历史记录同时保留两次交付 | 原完整包与第一次下载逐字节一致 |

两份 ZIP 都带有 `交付清单.csv` 和 `替换说明.txt`。本例只需替换 `LFT-02/栖木面霜-方图-1080x1080.jpg`，竖版继续用旧图。若改了货号或移除商品，还要按清单处理旧路径。

## 技术实现

| 环节 | 怎么做 | 从哪里读起 |
| --- | --- | --- |
| 商品与画幅 | React 19 和 TypeScript 管理共享布景与单张调整。高瓶、矮罐、盒装可以分别试摆 | [试摆入口](frontend/examples/loft/App.tsx) · [工作台](frontend/src/loft/Studio.tsx) |
| 画布与检查 | Canvas 按有效像素计算落点，叠加阴影和前景，检查标签保护区 | [拖动与缩放](frontend/src/loft/Stage.tsx) · [合成与诊断](frontend/src/loft/render.ts) |
| 审稿与交付 | FastAPI 保存版本和已通过的成片，对比上次交付的 JPG 内容和路径，生成完整包或补发包 | [审核界面](frontend/src/loft/ReviewBoard.tsx) · [存储与打包](backend/app/services/loft/store.py) |
| 运行方式 | Vite 负责浏览器工作台和单文件构建。Tauri 2 与 Rust 负责桌面外壳和文件下载 | [本机代理](frontend/vite.config.ts) · [离线构建](frontend/examples/loft/publish.mjs) · [桌面下载](frontend/src-tauri/src/downloads.rs) |

[查看架构、数据流与接口](docs/architecture.md) · [OpenAPI](docs/openapi.json) · [测试命令与实测记录](docs/verification.md)

## 快速开始

**只体验摄影棚**　[直接打开](https://soosdsgzc.github.io/mira/) 或下载[离线 ZIP](https://github.com/soosdsgzc/mira/releases/download/v0.7.0/MIRA-0.7.0-offline.zip)，解压后用浏览器打开 `index.html`。

**运行完整工作台**　以下命令在 macOS 上使用 Python 3.12 和 Node.js 26。首次安装依赖需要联网。

```sh
git clone https://github.com/soosdsgzc/mira.git
cd mira
python3.12 -m venv backend/.venv
backend/.venv/bin/python -m pip install -r backend/requirements.txt
cd frontend
npm ci
npm run build
npm run preview
```

打开 [127.0.0.1:4173](http://127.0.0.1:4173/)。预览服务会启动本机后端，工作区在 `data/browser-preview/`。开发时可以改用 `npm run dev`，默认端口 5173。两个入口都默认使用模拟模型，摄影棚实际合成图片，模拟模型结果不代表云端生成效果。

**重建单文件**　在 `frontend` 下执行 `npm run demo`，需要带 libwebp 的 FFmpeg。也可以用 `npm run demo -- --png` 保留原始 PNG。输出在仓库根目录的 `index.html`。

仓库提供源码、练习素材和静态试摆页。未分发本机工作区、模型服务凭据或 Mac 安装包。可选云端模式需要使用者自行配置服务并承担费用。请勿把密钥写入前端、截图或提交记录。

[第三方依赖声明](THIRD_PARTY_LICENSES.txt) · [字体授权](frontend/public/OFL-License.txt)
