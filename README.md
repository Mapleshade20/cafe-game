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

- 首页会循环演示两名 AI 的实机对战。W/S（↑/↓）选人数，A/D（←/→）选 AI 难度；按空格、回车或点击开始按钮，进入全新的一局。单人时两套按键都能操作自己。
- 最后 30 秒进入 **Rush Hour**：小费翻倍（含快速上菜奖励，共享菜再平分），来客加速，但排队人数上限不变。
- P / Esc：暂停，暂停页会显示键位；暂停中 R 重开本局、H 回首页。
- 结算后 R 进入下一局（换一张随机地图，左右交换），H 回首页。
- M：静音，包括抢菜和 Rush Hour 的英文语音播报。不支持语音合成的浏览器仍会显示画面提示。
- `` ` ``：打开手感面板，即时试调常用参数；点 **Copy values** 会复制完整 JSON，可直接替换 `src/sim/feel.json`。面板内的修改不会自动写回文件。

### 手感精调

默认值统一在 [`src/sim/feel.json`](src/sim/feel.json)。修改后刷新开发版即可试玩；部署版需要重新构建。

| 参数 | 作用与单位 |
| --- | --- |
| `AIM.turnSpeed` | A/D 和方向键的转向速度，弧度/秒；越小越适合微调。 |
| `THROW.minSpeed / maxSpeed` | 轻投 / 满蓄力初速，像素/物理基准帧（1/60 秒）。`chargeSeconds`、`restockSeconds` 分别控制蓄力、补货时间。 |
| `ITEM.frictionAir` | 飞行阻尼。越小越滑，保持大于 0；直线理论射程 ≈ 初速 ÷ 阻尼。想放慢节奏但保留射程，就等比例降低两者。 |
| `ITEM.restitution / maxSpeed / stopSpeed` | 弹性、速度上限、停下阈值。速度单位同投掷，速度上限应不低于满蓄力初速。 |
| `ITEM.restSeconds / blinkSeconds` | 食材停稳后先保留 8 秒，再闪烁 2 秒后消失；重新滚动会重置计时。 |
| `QUEUE.walkSpeed / fetchSpeed / leaveSpeed` | 动物排队 / 追食 / 离场速度，像素/秒。 |
| `HOOK.speed / cooldownSeconds` | 爪钩伸出和收回的速度（像素/秒）、再次使用的冷却（秒）。 |
| `BLENDER.ejectSpeed` | 搅拌机吐出成品的初速，单位同投掷。 |
| `FOAM.massRatio / frictionAir / restitution` | 草捆相对于食物的质量倍数、滑动阻尼和弹性。 |

代码结构：`src/sim/` 是纯逻辑模拟（Matter.js，不依赖 Phaser，可在 Node 里测试）；`src/view/` 是 Phaser 画面、特效和音效。素材来源与许可见 `public/assets/CREDITS.md`。
