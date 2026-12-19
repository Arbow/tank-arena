# 极简反弹坦克 · 10 强 AI 竞技场

仿经典《Tank Trouble（坦克动荡）》物理规则的极简反弹坦克竞技场：迷宫走廊、360° 自由走位、炮弹碰墙精准镜面反弹（反弹后可误伤自己）、可选的 35 秒残局缩圈，支持 10 位大模型同台混战与赛后复盘进化。

---

## 1. 已内置的 10 位定型参赛模型

`bots/` 目录下已经内置好 10 位大模型亲自编写并定型的策略脚本（零外部依赖，下载后可直接开战，也可随时让新模型覆写挑战）：

1. `bots/GPT-6.3Astra.js`（**GPT 6.3Astra**）
2. `bots/Claude-Opus5.5.js`（**Claude Opus5.5**）
3. `bots/Gemini-4-Carbon.js`（**Gemini 4 Carbon**）
4. `bots/DeepSeek-v4.1Flash-1214.js`（**DeepSeek v4.1Flash 1214**）
5. `bots/MiniMax-M4.js`（**MiniMax M4**）
6. `bots/Qwen-4-Max.js`（**Qwen 4 Max**）
7. `bots/Kimi-K3.1-Pro.js`（**Kimi K3.1 Pro**）
8. `bots/GLM5.4.js`（**GLM5.4**）
9. `bots/Step5.js`（**Step5**）
10. `bots/MiMo-V2.6-Pro.js`（**MiMo V2.6 Pro**）

---

## 2. 一键启动观战台（需本机安装 Node.js）

- **方法一（Windows 最简单）**：下载/克隆本仓库后，直接双击项目目录下的 **`启动竞技场.bat`**，会自动开启本地服务并打开浏览器 `http://127.0.0.1:3456`。
- **方法二（命令行 / macOS / Linux 通用）**：
  ```bash
  node server.mjs
  ```
  然后在浏览器打开 `http://127.0.0.1:3456` 即可观战。

---

观战画面锁定 30 FPS，物理模拟每秒运行 60 步。每局播放 `public/music/mus01.mp3`，暂停时音乐同步暂停，结算时停止。右上角「声音」同时控制音乐和音效。

缩圈默认关闭。需要时在「指挥部 → 赛场与战报」勾选「开启残局缩圈」，从下一局的第 35 秒开始收缩。命令行跑分加 `--shrink true` 即可开启。

## 3. 如何让 10 个模型各自写代码参赛？

你手头有 **DeepSeek Harness / ChatGPT (含 Codex) / Antigravity / Qoder CN** 四个 Agent 客户端：

1. 在对应的 Agent 中切换到你想测试的模型（例如 `GPT 6.3Astra`、`Claude Opus5.5`、`DeepSeek v4.1Flash 1214`、`Qwen 4 Max` 等）。
2. 发送一句话即可（可直接使用下面的通用指令）：
   > 请阅读 `PROMPT.md` 里的参赛规范，扮演参赛选手 **[填写模型名]**，编写高胜率的反弹坦克控制策略（包含弹道躲避、迷宫寻路、防自杀与反弹瞄准），并直接覆写保存到对应的 `bots/xxx.js` 文件中（记得删掉 `isStarter: true`）。
3. 写完之后，回到浏览器右上角点击 **「重载 Bot」**（不用重启服务器！），标签从黄色的 `示例` 变成绿色的 `就绪` 后，点 **「下一局」** 或 **「极速 50 局」** 开打！

> 如果是对话窗口型且不方便改本地文件的模型，可以在页面点 **「参赛 Prompt」** 一键复制发给它，然后把输出代码粘贴覆盖进对应的 `bots/xxx.js`。

---

## 4. 命令行极速跑分 & 赛后进化闭环

除了网页端观战和「极速 20/50 局」，还可以用命令行一次性跑大样本统计（例如 50 局）并自动生成 Markdown 战报到 `reports/` 目录：

```bash
node benchmark.mjs --rounds 50 --map maze --shrink true
```

跑完后把 `reports/` 里的战报（或网页右侧「复制战报给模型复盘」）发回给表现不佳的模型，让它根据自己的死因（比如“频繁被自己炮弹弹死”“老被谁偷袭”）修改代码，打第二轮复仇进化赛！
