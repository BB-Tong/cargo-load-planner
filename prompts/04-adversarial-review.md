# Step 4：对抗性代码与架构二审 → 审查 `git diff`

- **适用阶段**：所有切片完成、准备合并或发布前。
- **会话建议**：**【必须新开一个干净会话】**（最好切换一个与刚才写代码不同的工具或全新上下文，例如 Claude Code 写完后用 Antigravity 新会话审，或者 Claude Code 执行 `/clear` 后再审）。
- **核心原理**：写代码的会话往往带着“盲目自信”的上下文惯性；干净会话以“挑刺的资深架构与 3D 审阅者”身份只看真实 `git diff`，能抓出坐标系混用、纯计算层污染、双语缺键、显存泄漏与物理回归漏洞。

---

## 复制下方 Prompt 使用

```text
请先只读加载 `AGENTS.md` 和 `docs/changes/[填入feature-slug]/proposal.md`、`design.md`。
**你现在不是编写者，而是一位挑剔、严谨的资深架构、物理引擎与安全审阅专家（Adversarial Reviewer）。** 本轮严禁直接修改代码。

请运行 `git diff [填入对比基准，如 main...HEAD 或 feat/smartpack-kd...HEAD]`（若有未提交改动也请一并查看 `git diff` 与 `git status`），逐项对照以下红线做对抗性审查，只报告基于真实代码证据看到的问题：

1. **双坐标系与内部单位红线（最高优先级）**
   - `src/scene/` 中是否存在绕过 `src/scene/coords.ts` 手写 Z-up ↔ Y-up 轴翻转或负号变换的代码？
   - `domain / physics / rules / packing / smartpack/engine` 中是否混入了英制单位、显示格式化逻辑，或破坏了 `m / kg / L / km` 内部公制统一？
2. **纯计算层隔离、SmartPack 与持久化兼容**
   - `domain / physics / rules / packing / sim / smartpack/engine.ts` 是否意外引入了 `window`、`document`、React 或 Three.js 渲染器（导致 Vitest `node` 环境或 Web Worker 报错）？
   - `src/smartpack/engine.ts`、`plannerBridge.ts` 或 `src/io/` 的改动是否破坏已有装箱流程、旧版方案 JSON、LocalStorage 或 URL 压缩分享链接的向后兼容？
3. **中英双语同步（`src/i18n/`）**
   - 新增或修改的界面/领域文案是否同步写入了 `src/i18n/zh.ts` 与 `src/i18n/en.ts`，并通过 `src/i18n/i18n.test.ts` 键一致性测试？有无组件内硬编码的中/英文提示？
4. **Three.js / R3F 稳定性、缓存与部署路径**
   - 是否存在 `useFrame` 或 `requestAnimationFrame` 内高频触发 React `setState` 或写入 Zustand？
   - 新增或修改的 `BufferGeometry`、`Material`、`Texture` 是否复用 `src/scene/goods/cache.ts` 或在卸载时显式 `.dispose()`？
   - 静态资源与部署改动是否同时兼容 `vite.config.ts` 的 `base: './'` 与 `deploy/`（Docker + Nginx）配置？
5. **物理准确性与测试真实性**
   - 涉及 `physics / rules / packing / io / smartpack` 的改动是否补充了对应的 `*.test.ts`？有没有为了过测试而削弱或跳过原有手算标定断言？
6. **脱敏、安全与范围遵守（含未来后端/多租户条件检查）**
   - 代码与构建产物中是否存在硬编码密钥、未脱敏的客户真实数据，或误将 `release/` 纳入版本跟踪？
   - （若本次涉及服务端/API/数据库）是否存在未鉴权接口、跨租户 IDOR 越权、漏配置 RLS 或破坏性 DB 迁移？
   - 是否出现了超出 `proposal.md` Non-Goals 的过度设计、死代码或未经批准的第三方依赖？

请按以下三级严重程度输出审查报告（每条注明精确文件名与行号、风险说明、最小修复建议）：
- **P0（阻断上线）**：坐标系错误、物理/SmartPack 算错、Worker/测试崩溃、数据兼容断裂、未脱敏数据/密钥/越权安全漏洞
- **P1（强烈建议上线前修复）**：中英双语缺键、显存泄漏、`useFrame` 掉帧、缺失关键边界测试、明显架构异味
- **P2（可延后优化）**：代码精简、可读性或局部性能微调

最后给出明确结论：**是否允许进入合并与上线检查**。
```
