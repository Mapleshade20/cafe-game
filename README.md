# 动物园咖啡店 · 投掷厨房 (Zoo Café: Throw Kitchen)

本地双人对战的物理投掷厨房游戏，Phaser 4 像素风。设计文档见 `动物园咖啡店投掷厨房GDD(MVP).html`。游戏内文字为英文。

```bash
npm install
npm run dev      # 打开终端里显示的地址，按空格开始
npm test         # 无头玩法测试（真实 Matter.js 物理）
npm run build    # 静态产物输出到 dist/，可部署到 Cloudflare Pages / Vercel
```

| 操作 | P1 | P2 |
| --- | --- | --- |
| 瞄准 | A / D | ← / → |
| 投掷（按住蓄力，松开出手） | W | ↑ |
| 抓钩 | S | ↓ |
| 切换生食材 | Q | / |

- R：对局中重开（站位不变）/ 结算后再来一局（交换左右）
- M：静音
- `` ` ``：手感调参面板，调好后点 "Copy values" 贴回 `src/sim/config.ts`

代码结构：`src/sim/` 是纯逻辑模拟（Matter.js，不依赖 Phaser，可在 Node 里测试）；`src/view/` 是 Phaser 画面、特效和音效。素材来源与许可见 `public/assets/CREDITS.md`。
