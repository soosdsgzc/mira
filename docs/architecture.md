# 从一张画布到两个交付包

[项目首页](../README.md) · [在线试摆](https://soosdsgzc.github.io/mira/) · [实测记录](verification.md)

## 同一个摄影棚，两条运行路径

试摆页和本机工作台复用 [Stage](../frontend/src/loft/Stage.tsx) 和 [render](../frontend/src/loft/render.ts)。试摆页把最终结果交给浏览器下载。本机工作台还要记录每张图通过审核时的版本，才能准确补发。

```mermaid
flowchart TD
    A["3 款示例或本地换图"] --> B["单文件试摆页"]
    C["本机工作台 · 最多 20 款"] --> D["摄影棚项目与布景版本"]
    B --> E["Canvas · 商品落点、阴影、前景与标签检查"]
    D --> E
    E --> F["试摆页 · 六张对照"]
    F --> G["下载当前 JPG"]
    E --> H["工作台 · 审核试样与整批成片"]
    H --> I{"当前画面全部通过？"}
    I -->|否| J["只返回待复核的画面"]
    J --> H
    I -->|是| K["校验实际 JPG 与交付路径"]
    K --> L["完整包"]
    K --> M["对比上次交付，生成补发包"]
```

静态页不连接本机服务。试摆动作不会写入工作台，也没有跨设备保存功能。下方是两条路径各自负责的工作。

## 一张图怎样摆正

1. [素材与落点](../frontend/src/loft/render.ts)　从商品图的有效像素计算边界。高瓶和矮罐即使源文件一样大，底部透明留白也可能不同。沿着有效边界对齐，商品才会落在同一张桌面上。
2. [共享与单张](../frontend/src/loft/state.ts)　画幅、商品、布景和单独调整共同决定画面。只想改面霜方图时，调「这张的阴影」。改共享布景可能影响多张。
3. [遮挡检查](../frontend/src/loft/render.ts)　根据前景的透明度和标签保护区判断遮挡。保护区需要与图片相符，换本地商品图会清掉旧保护区。不能把没有提醒当作文字一定清晰。
4. [输出与复核](../frontend/src/loft/proofs.ts)　导出使用目标像素尺寸。审核过的文件通过[成片读取逻辑](../frontend/src/loft/approvedProof.ts)复用，避免把屏幕预览当成交付文件。

## 为什么复审和补发要分开算

[保存和交付逻辑](../backend/app/services/loft/store.py)以商品和画幅的组合定位一张图。栖木面霜的方图与竖版分别记录。

| 时点 | 比较对象 | 产品行为 |
| --- | --- | --- |
| 保存草稿 | 当前[画面签名](../backend/app/services/loft/model.py)与旧稿签名、当前路径与旧稿路径 | 保留没变的审批，变化项回到待审 |
| 审稿 | 当前版本、画面标识、成片格式和像素尺寸 | 记录已确认的 JPG，拒绝过期操作 |
| 补发 | 已通过的实际 JPG 内容标识、交付路径与上一次交付记录 | 文件和路径相同就不再发送，移除或改名要给出处理说明 |
| 重下历史包 | 当时保存的设计版本、文件和路径 | 按当时记录重建，后续编辑不替换旧图 |

例如调整了辅助保护框，复核后导出的像素和文件路径都没变，就不需要让运营再替换一次。相反，改名即使像素相同，也要处理归档位置。

## 本机接口

[路由实现](../backend/app/api/loft.py)使用前缀 `/api/v1/studio-batch/loft`。前端经[本机代理](../frontend/vite.config.ts)转给 FastAPI，启动时生成临时鉴权值。接口字段以 [OpenAPI](openapi.json) 为准。

| 请求 | 用途 |
| --- | --- |
| `PUT /projects/{uid}` | 保存草稿，核对版本 |
| `GET /projects/{uid}/versions/{revision}` | 读取一个历史版本 |
| `POST /projects/{uid}/review` | 通过或撤回指定画面 |
| `POST /projects/{uid}/packs` | 确认完整包或补发包，同一次请求可以安全重试 |
| `GET /projects/{uid}/packs/{pid}` | 下载该次交付的 ZIP |
| `PUT /sets/{uid}` | 保存可复用的布景版本 |

## 本地数据与公开文件

- [公开构建](../frontend/examples/loft/publish.mjs)把示例素材、样式和应用脚本嵌入一个 HTML，禁用网络连接，并校验内联脚本。GitHub Pages 分支只含 `index.html` 和 `.nojekyll`。
- 本机预览的状态保存在 `data/browser-preview/`。它与静态页隔离。预览使用模拟模型，模型调用和图像合成是不同的步骤。
- 可选的 `npm run dev:cloud` 使用单独的 `data/browser-cloud/`。仅在明确允许素材发往自己的服务时启用。服务配置留在本机后端，使用前核对额度和数据去向。不要把密钥放进客户端或公开仓库。
- [Tauri 外壳](../frontend/src-tauri/src/main.rs)和[下载处理](../frontend/src-tauri/src/downloads.rs)属于桌面构建路径。离线 ZIP 只包含浏览器试摆和随附声明。
