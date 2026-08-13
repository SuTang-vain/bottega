# Blit — 从 Viewport 到 Blit 的完整历程

> 一份回溯性文档，覆盖 2026-08-06 → 2026-08-13 之间四个 Claude Code session
> （`91e571cf`、`b496e3f0`、`aa03e1f8`、`e234f68c`，位于
> `~/.claude/projects/-Users-richard-Projects-harness-experiments/`）里做过的事、
> 提出过的问题、来回争论过的产品决策，以及 benchmark 的优化—回归—再优化过程。
>
> `HANDOFF.md` 是第二个 session 结束时写的交接文档，只覆盖到 2026-08-09 夜；
> 这份文档把它前后的内容都接上，并用源码与产物的 mtime（`src/*.ts` 集中在
> 08-12，`docs/cache.md` 08-12 04:21，`bench/terminal_bench/*.csv` 08-09→08-12）
> 校准时间线。

---

## 0. 一句话概括

一个实验性 agent harness：**agent 的上下文不是 message list，而是一组 app
window**——把可横向滚动的平铺窗口管理器（PaperWM / niri）做成 agent loop。
项目最初叫 **viewport**，中途取过代号 **Foil（二向箔）**，最终定名 **blit**。

七天里它从"agent 要 navigate 才能看东西"的死板设计，变成"syscall 直给、
成本控制放在 render 层"的设计；从"上下文 1860 tokens 抠到不能用"，变成
"填满你允许它用的那块屏幕"；从"比 pi 贵 3–4 倍"，变成"每步成本砍半而通过率不变"。

---

## 1. 起源：把 agent loop 做成窗口管理器（Session 1，08-06 → 08-09）

### 1.1 用户提出的原始构想

- 上下文**不是 message list，而是 window list**；心智模型直接来自 PaperWM /
  niri 这种**可滚动的平铺窗口管理器**。原话是"把 agent loop 做成 window manager"。
- app 不限于编码：browser、slack、notion cli 各自是一个 window。
- **假设**：比 message-list harness 有更好的上下文理解力和更高的 token 效率，
  并且适用范围超出写代码（研究、日常电脑使用）。
- 基础 app 三件套：**files、chat、text editor**（多 tab，直接用 tool call 编辑）。

### 1.2 第一个关键认知：一维空间

用户给出的、后来贯穿全项目的洞见：

> in-context app 是在一个**线性一维空间**里表达结构化内容——window 的尺寸
> 不是 cols×rows，而是**token 长度当作高度**。

所以：没有屏幕宽度、没有需要 clip 的列，可视化工具也应该是纵向的。这条至今写在
`HANDOFF.md` 的 "Core principles（settled, do not re-litigate）" 里。

### 1.3 第二个关键认知：不要照搬人的 GUI

> "不能照搬人的 GUI，agent 有他的性质，不用死板只渲染当前 focus tab。"

这被明确定义成一个 **app 内部的 UI/UX 设计问题**：editor 该怎么在一维空间里
呈现多个 buffer，是 editor 这个 app 对 **agent experience（AX）** 的设计。

### 1.4 决定性的自我批评（08-08 22:35）

这是整个项目的转折点。用户看完 baseline agent 的行为后说：

> "这说明我们现在的 viewport 非常死板。"

理由：baseline agent 直接 read/write 文件，没有任何理由强迫 agent 先
navigate、再 select。agent **本来就能直接操作**；viewport 唯一真正的差异是有一层
**抽象的 Agent OS 在管理 window 状态**，因此我们可以**只渲染我们希望 agent 看到的
东西**，而不是因为没有状态机制就把每个动作的结果一股脑倒进上下文。

由此定下两条原则：

1. **syscall 直给**（`read`/`write`/`edit`/`ls`/`sh`/`grep`），和任何 agent 的
   工具一样。早期那版让 agent 去"导航"的设计，实测**步数是两倍**。
2. **成本控制属于 render 层，不属于交互层。**

### 1.5 其他在 S1 里定下来的东西

- **编辑就是保存**："editor 显然需要自动保存"——不能指望 agent 记得 save。
- **scratch app 钉在上下文末尾**用于追加重要信息（从 drafts 改名为 scratch；
  这个想法后来演化成 **notes**）。
- **journal 的设计**：日志要可搜索、可过滤、可展开，每行省略式（像 VSCode /
  浏览器的返回栈），滚动预算（例如最近 100 条），agent 可以自己调、搜、滚、过滤。
- 复用 pi（开源）的组件，但**不要**它的 agent loop 和上下文管理。
- 要求 app 级的 E2E "UI 测试"，在一维文本空间里断言渲染结果。
- 要求一个约 10 题的 benchmark，"先感受一下和前沿 harness 的差距"。
- 明确暂时**不管 cache prefix**："先不考虑 cache prefix，先关注功能性"——先确认
  模型真的会调这些工具。

### 1.6 评测方法的第一次校正（08-09 03:44）

> 不要用 benchmark 自带的框架跑，"看不出来 harness 的水平"；要和 **Claude Code**
> 直接比；挑一个 CC / codex 已有成熟 pipeline 的 benchmark，**≥10 题**，不一定是编码题。

---

## 2. 填满上下文，还是抠着用？（Session 2，08-07 → 08-10）

S2 是 S1 的超集续写，主题是**预算**。

### 2.1 "非常抠"

跑完一轮后用户看到：120 步之后上下文只有 1860 tokens。评价是**"非常抠"**——
应该**把上下文窗口填满**，而且要**动态窗口预算**，不是固定值。附加约束：
预算没用完**不许用空行填充**。

后续几轮里这条被反复加压：

- "真实测试必须用 250K 或 512K，你给 3K 是不是太抠了。"
- 坚持 CC 和 pi 都**可以**设置上下文窗口——"你自己去搜一搜"（后来证明是对的）。

### 2.2 editor 多 buffer：从 300 tokens 到 flexbox

- 08-09 20:58：要求 editor 像 VS Code 一样**一屏显示多个文件**——"agent 读了两个
  文件，那两个都有用"；agent 可以 close 一个 buffer，但**系统不许覆盖它**——
  "这其实是 editor 这个 app 对 agent experience 的设计"。先等分，策略可调。
- 21:43：**300 tokens/buffer 远远不够**，一个文件至少要能显示 ≥10K。要求
  **从第一性原理想**：editor window 拿到其他 app 没用掉的全部空间，一个大文件
  独占时可以整份显示 50–100K；一旦打开 todo 窗口或第二个 buffer，它就被挤压。
  并且要求参考一个**主流公开的布局算法**。

答案是 **CSS Flexbox §9.7 "resolve flexible lengths"**，两级水填充：window 争
屏幕预算，pane 争 editor 的窗口预算。pane 的 flex-basis 就是整份文件，只在压力
下才裁切，且**公平裁切**。这替换掉了早先"当前 tab 拿全部，其他给 90 token 窥视孔"
的设计——那个方向是反的。

用户后来自己给这件事下了结论：

> "看来我们确实在发明一种 context 管理层面的 flexbox。"

### 2.3 app 集合与 tasks

- 按 pi / kimi-cli 的精神补齐内置 app（等价于 toolset）。
- web 用 vercel agent-browser（抽象/精选过的）；search 就是 files app +
  `files_grep`；background / ask-user 跳过。
- **todo 是需要的 = tasks，而且要两层：project + task**，这样能同时跟踪多个项目。
- "我要轻版，没那么夸张，workspace 不一定对。"
- **think tool 不需要。**
- tasks 需要 in-progress 状态 → `task_update`。
- 一次任务失败后的态度：**"没做对是好事，这样我们才能分析，目前加什么 app ROI 最高"**
  → 要求给出 app ROI 排名（对照 pi / kimi 的 toolset）。

### 2.4 数据要求

> "跑了半天什么信息都没 get 到，不太合理。"

要求每次 run 必须给出：steps、token 效率、output 价格。后来进一步细化：
每步 in/out token，每题步数与总量，时间，成本——"你这个太概述了"。

### 2.5 命名

viewport = agent OS + WM，用户想要更有意思的代号 → 头脑风暴 → **二向箔 → Foil**，
"Foil 确实还可以"。（最终名字在 S4 才定。）

### 2.6 Terminal-Bench 版本之争

用户坚持用**最新版**而不是 core 0.1.1：

> "你确定 Head 就是 Terminal Bench V2 吗？" …… "所以你搞了半天，再搞个旧版？haha，
> 我们当然要用最新的。"

结果是迁移到 **Harbor 0.20.0 + `terminal-bench@2.0`**（89 题，4E/55M/30H，16 类）。
迁移中最重要的发现：Harbor **支持按 import path 加载自定义 agent**
（`--agent blit_agent:BlitAgent`），所以这次迁移**删掉的代码比加的多**——
claude-code / codex / pi 都内置在 Harbor 里，比较用的 adapter 全部不用维护了。

### 2.7 另外两条

- bench 系统建议用 Python 或 Go 重写，因为 bash 容易出错。
- trajectory："你当然也可以把每一时刻的 context 直接写成文本文件"——直接催生了
  `steps/NNNN.prompt.txt` + `steps/NNNN.response.md` 这种"两个连续 prompt 的 diff
  就是窗口管理器的状态变化"的记录形式，不依赖 git。
- 不要发布产物到外部，直接给本地文件看："你为什么要用 assets，直接本地给我看不就行了。"
- S2 最后一条消息担心 safety review、希望把聊天优雅地存下来——**这就是
  `HANDOFF.md` 存在的原因**。

---

## 3. 基建、AX 与工具形状（Session 3，08-10 → 08-12，最长的一段）

S3 以 "从 @viewport/HANDOFF.md 回复一下，继续做" 开场。

### 3.1 TB 2.0 / Harbor 基建的磨合

方针：**"我们挑几个显然可以跑过的，调整基建，直到 viewport、cc、pi 都能完整跑完。"**

期间用户几次纠正了错误的解释：

- 对 CPU 争用的担心："难道最慢的不是推理的网络请求吗"——主要开销是 LLM 推理 IO，
  所以并行条件不完全对等**不影响结论**。
- 对并行冲突的解释是错的："并行的肯定是多个容器……不同 agent 跑肯定是分容器的呀。"
- **60 步上限**："显然首先这个上限就不应该存在，就算存在也应该是 1000 步。"
- setup 慢："肯定是可以缓存的呀……难道不能类似 viewport 直接离线上传解包"
  → 离线安装包 + `fetch-node.sh` 缓存。
- 反复要 step 数据："我说了，我现在更想看 step 数，不是 token 消耗。"

这一阶段踩到的硬坑（也写在 `HANDOFF.md`）：

1. **2.0 的任务镜像是 `linux/amd64`。** 在 Apple Silicon 上每个 trial 都是**模拟
   执行**，墙钟更慢、有效超时更紧。离线安装必须按**容器**的 `uname -m` 选 node，
   不是宿主机的；不匹配会报 `exit 127: cannot execute: required file not found`，
   看起来像缺二进制，实际是缺 ELF interpreter。
2. **"16 GB 机器"是错的。** 宿主 32 GB，但 **Docker Desktop 的 VM 只有 15.7 GB**，
   容器受它约束。`bench.py` 读 `docker info`，按内存**和** CPU 双重限制并发
   （留出两个核），因为 CPU 饥饿会让 grader 在 agent 其实已经解出来的题上超时。
3. **`KNOWN_BAD` 对 2.0 故意留空**：数据集自带 oracle agent 验证每题可解，
   这正是 0.1.1 里坏 grader（nginx-request-logging、password-recovery）代价高昂的原因。

还有一个真实的 harness bug：`sh` 的 120s 超时**根本没生效**——定时器只杀了 bash，
启动了 server 的命令留下孙进程占着管道，`close` 永不触发，而 `done` 只从 `close`
调用，于是这一步永久挂住。在 kv-store-grpc 上烧掉了 30 分钟预算里的 28 分钟。
修法：给 shell 独立进程组，并在超时时**直接结算这次调用**，不等一个可能被子进程
扣住的 `close`。

### 3.2 窗口管理器的行为审计

用户要求一份报告："context window 利用率……是否事实上占满了？window 是否被缩小了。"
这类"先量一量再改"的要求在 S3/S4 反复出现，也是后来 cache 工作的方法论基础。

### 3.3 editor 与工具形状：**要主流，不要发明**

这是 S3 里最重要的产品决策之一：

> "想想为什么 agent 宁愿用 sh 编辑文件也不用 editor？……不用强求 editor 有什么特殊
> 的工具，我们显然可以继续沿用曾经主流的文件编辑 tool 的定义，只是 context 管理上，
> 体现在 editor app。"

推论出的具体语义：

- `read` 不带参数 = 整份显示；带 offset = 从那一行显示；**同一文件两个不同 offset
  = 两个 buffer**（都保留）。
- editor 显示行号。
- `edit` 支持按行（offset+limit，和 read 对称），并且**edit 失败时要显示最接近的
  实际文本 + 行号**。

以及关于记忆的一句话，直接决定了"读过的东西尽量留在上下文里"这条策略：

> "人什么都没记得……agent 不记得，所以你把它从 context 里去掉，它就不记得了……
> 尽可能把最近看过的东西仍然保持在 context 里。"

### 3.4 并行、步数与"中立"

trajectory 分析发现 26 次重复读同一文件 / 重复重写同一文件。用户的判断：

> "step 数高，除了本身 OOD 之外，只可能因为 context 给的不够。"

两条独立的 `sh` 应该是**一步**→ terminal 需要支持并行调用（多个 pane），
`read` 同理支持并行。"task 管理显然不是问题，是帮助模型思考的。"

但同时提出**中立性**要求，这是很微妙的一条产品原则：

> "我们 harness 应该更中立一点，重点在于做好每个工具每个 app 的 AX，而不是有所偏向。"
> "不要过于在 context 里强调他们结果的区别……不要刻意劣化就行……甚至也可以强调
> write/edit 优先于 sh。" "让模型意识到没改几行。"

即：不能靠"把 sh 做难用"来赢，要靠把 editor 做好用来赢。

另外，**省略必须显式**："参数被省略了……需要明确提示，比如省略号"——journal 每行
的 `+2593 chars` 这种标记就是这条要求的产物。

### 3.5 notes app 的诞生（一次教科书式的 back-and-forth）

推理链是这样的：

1. "如果 editor 不够好用，用户就会倾向于用 terminal。"
2. → agent 能不能 close 文件？
3. → "如果我们要让它能 close，但同时它又希望能记住一些东西的话（close 掉的文件，
   除了 journal 之外，模型根本不知道自己看过），我们可能会需要像 Notes 这样的 App。"
4. → **"会不会 close with note 更对？"**
5. → "引导 agent 在 close 一个 window/buffer/tab 的时候，记住点什么。"

于是 `close` 带一个可选的 `note`——**不是为了省一步**（`note_add` 和 `close` 本来
就能放同一步），而是因为**时机**：一旦关掉，那东西就离开了屏幕，而一个只有屏幕作为
记忆的 agent 再也没有别的地方能想起它。

A/B 一度被提出，随后被免除："notes 肯定是要加了，加上吧，不用 A/B 了。"
（不过 notes 的 A/B 还是跑了，见 §5.3，结论是它确实赢。）

后来又补：`close` 应该接受**列表**——"agent 运行了 100 个命令，就有 100 个窗口……
之后可能想一起关掉，再记个 note"，"你这个 tool 就让他接受一个 list 参数不就行？"

### 3.6 上下文长度是一个超参数

- 发现 200K 的 screen budget **不含 system prompt 和 tool 定义** → "那听起来还能再
  放宽一点啊，我们甚至应该约束 SP 和 tool 的长度上限"。
- "我其实是希望约束 context 长度的使用的，比如我们可能用 1M 上下文也希望只用其中 256K。"
- "我希望我们能调节这个超参数来看什么上下文长度效果最好"——测 64/128/256/512/1M。
- "策略默认值不要 200K……我希望默认是 256K 上下文，实际可用 budget 是
  256K − SP − tools − 其他固有开销。"
- 但同时划定优先级："现在这不是重点，只是希望做好可配置性。"

### 3.7 淘汰与裁切策略

> "为什么会有槽位上限，没道理，不是窗口会进行 LRU 吗？……上限显然只有一个就是
> screen budget。"
> "journal 这种显然是需要限制高度的，打开的文件则不一定，后者反而应该 agent 自己决定关。"
> "我们可以仔细梳理一下淘汰和裁切策略先，别急着改实现。"

结果：**没有固定的 per-window 上限**，一个 window 的天花板就是屏幕预算本身
（`MAX_WINDOW_BUDGET` 退化为 1M 的安全兜底）；journal 有高度上限，但从过紧
放宽到 **500 条**，并且 agent 可以自己 `resize`。窗口在预算不够时**站下来
（stand down）**成一行提示，而不是被饿死或被删除。

### 3.8 sh 的语义变化

> "改提示词，每个 sh 调用都单独 session 吧（也就是说打开单独的 window，注意这时候
> 其实 terminal window 的语义已经发生略微变化了，更不像 terminal app 了）。"
> "terminal 这名字倒不需要改。"

于是：每个命令一个 window、一个自己的 shell，**什么都不从上一条命令带过来**——
所以 `cd build && make` 是一条命令，而 `cd build` 单独一条什么也不做。

### 3.9 评测方法学的进一步收紧

- **pass@1 × 3 轮**，不是 pass@3："主流的模型一般怎么跑的？我记得之前都是 1 pass，
  但整个题库跑好几遍。"
- 并发 10："我们电脑配置很高啊。"
- 先 20 道可跑的 easy/medium，再 30 道。
- **"不要乱比较题目总数，必须确保只对比都跑完了的题。"**
- **"你这是修正吗，显然不能通过减少分母来修正。"**（对一次可疑的"修正"的当场否决）
- 只分析 **cc/pi 过了而 viewport 没过**的题："我要你分析的不是 pi 和 cc 也过不了的题。"
- 抓到 pi 的成本单价 bug："pi 的 token 消耗量有点假，你确定没统计错吗
  （**先不要改任何现有评测和统计脚本，我们先分析**）。"
- 从数据得出的产品结论：**"这说明我们不能鼓励盲目并行，应该要注意操作间的依赖关系"**
  —— 这就是今天 system prompt 里"判据不是这次调用是否依赖上一步，而是**这一步内的
  调用是否互相干扰**"那段话的来源。

### 3.10 进度 TUI 的打磨

要求所有任务的**矩阵**而不是几个数字（running/done/queued）、要对齐、用 `rich`、
全屏、留边。还有一句很有代表性的质问：

> "为什么有的状态是 emoji，有的是 ASCII，你质疑过自己吗？"

### 3.11 先重构，再动 cache

"重构以提升可维护性，然后再做 cache/token 的工作。"以及一个远期想法：
"我们会不会最终可以引入 react？有点像 ink 用 react 做 DOM 状态管理。"

### 3.12 面向人的 TUI（08-12 05:06 起）

- CLI 要像一个正常的编码 agent。
- **只有 `say` 能到达用户**，agent 其他动作不许泄漏——"否则用户会看到 Agent 进行了
  一通操作之后直接闭麦了"。（这条今天写在 system prompt 里：用户只能看到
  `chat_send`。）
- 常驻输入框，像 Claude Code（怀疑需要 ink）。
- 用户输入进入 agent 的 chat app 并唤醒它。
- "agent 不输出 tool call 了就是 done 了吧"→ 删掉 `done` 这个动作。
- "say 没什么特别的，只是本质上，**TUI 是 chat app 的另一面**。"
- chat 和 journal 拆成两个面板；颜色；footer；`--context 32k` 感受一下。

S3 的结尾是这个项目最有意思的一段用户反馈：

> "我们能不能给这玩意起个名字，太牛逼了，我感觉我的心智模型完全变了，甚至怀疑
> context 只要 16K 就够了。**这是一个永不需要压缩的 agent harness。**"
> "这个 screen 其实也有点像棋盘，每个 step 其实是根据现有棋局走下一步。"

---

## 4. 收尾：命名、session、locked（Session 4，08-12 → 08-13）

S4 是 S3 上下文重置后的续写。

### 4.1 度量基准的简化

> "理论上来说，目前我们优化 viewport token efficiency，只需要跟 viewport 的
> baseline 比就行，不用再跑 cc 的，对吧。"
> "后面的测试不需要跑 3 个 trial 了，之前跑三个只是为了获得一个比较好的 baseline。"

于是 08-11 之后的所有 cache 实验都是 **1 trial × 全套件，对齐 viewport baseline**。

### 4.2 汇总报告

要求把**所有完整的测试结果**汇总：不同 agent runtime、以及 viewport 自身不同逻辑
之间的对比，"所有数据尽可能详细易读"+"帮我浏览器打开"；然后"先给我一个总的报告，
包括 viewport 基线、cc、pi、现在"；再次强调"必须确保只对比都跑完了的题"；
并要求"分析一下我们相比 baseline 成本增加的那些，看看是为什么"。

产物：`final-report.html`、`final-baseline.html`、`notes-baseline.html`、
`notes-cache.html`（均 08-11 21:57），以及 `final_report.py` / `arm_report.py`。

### 4.3 回归猎捕（重要）

> "分析一下目前最新的这个优化过 cache 的 viewport 版本，然后把刚才所有做过的题的
> trajectory 都分析一遍，看看有没有因为我们引入了新的机制或变化，导致它工作其实
> 并不理想的情况。如果有的话，我们得把它修了。"

这一轮从 trajectory 里挖出三处**因 cache 优化而引入的回归**：

1. **窗口槽位上限**——为了稳定前缀而设的槽位数上限，会挤掉本该显示的窗口。
   否决："为什么会有槽位上限，没道理……上限显然只有一个就是 screen budget。"
2. **journal 被夹得太狠**——"journal 限制的可能太过了，另外 agent 应该也可以 resize"
   → 放宽到 500 条 + 允许 resize。（git log 里对应两次提交：
   "Raise the journal's ceiling, which was cutting off the agent's memory"、
   "Let the journal hold 500 entries before it starts forgetting"。）
3. **chat 窗口的限制**同样过紧。

修完后跑全套件 1 trial，"核心目标是对比 baseline 的完成率、步数、token 消耗和成本"，
然后合并：**"优化可以先暂时告一段落，挺不错的，合并到 main 吧。"**

### 4.4 TUI 阶段的细节

ink、常驻输入框、只有 `say` 可见、按项目的输入历史、alternate screen 显示
screen/journal/help（vim 键位 + esc/q）、ctrl-c 语义、闪烁修复、resume 时重放对话、
footer、去掉尚未实现的 `@file` 提示。评价："非常符合我的期待，提交吧" /
"相当不错，提交吧"。

一个被**否决**的方向：把 screen 画成真正的面板——"算了，screen 还是 exact agent
看到的吧，稍微高亮一下行了"。（即：调试视图不该美化成人类界面，要看 agent 真正看到的字节。）

### 4.5 命名的终局

Slate / Vellum 都被占用 →

> "我突然想到，会不会这玩意应该叫 **Windows**？"
> → "**blit** 好像不错，相当不错，我喜欢 Bell 实验室，和 Plan 9。"
> → "可以，改成 blit 吧。"

`ced8af64 Name it blit`（08-12 04:31）。随后是 git 卫生："你这改完了 git 状态是
一坨屎"；底线是"不要把密钥填进去，其次是之前跑的历史记录……都得在本地，别删"。

### 4.6 session 模型

> "workspace.json 这些文件都在哪啊" → "说明 workspace 管理的逻辑好像不对啊……
> 可以学一下 pi、claude 主流的 session 概念。在当前位置打开默认就是开个新 session，
> 然后可以 resume。"
> "因为我们 context 永远不会超，没有开新 session 的动机（但是不能不允许）。"

→ `src/session.ts`（08-12 14:00）+ 命令表重构；`tui.ts` / `chat.ts` 变成 presenter。

### 4.7 locked，而不是 pinned（又一次概念澄清）

> "chat 居然是 pinned，无论如何 chat 应该是参与动态重排的。"
> → "chat 是需要永远可见的，不允许关的。"
> → "pinned 可能还是不应该删，比如 tasks、notes、chat 是不希望 agent 关掉的，
>    但可以随意重排……更像 **locked** 是不是？pin 给人一种要'置顶'的感觉。"
> → "所以是不是 **dock 已经没有意义了**，只要确保 lock 在 screen 里，它自动就会
>    根据变化重排。"

于是 `dock` 的概念被删除，只剩 **locked**：不能关，但和其他窗口一样参加
least-recently-changed 重排。（`225252a1`，08-12 13:01）

同时指出 chat/notes/tasks 其实是**易变的**："chat 便宜是因为你跑的是 bench，
用户不说话"；"我怀疑之后 chat 得想办法拆分 window，不过这个后面再说"。

### 4.8 find 的结果必须是自己的窗口

> "chat_find 出来是不是应该是一个单独 window？我怀疑 journal find 也应该是，
> 不然 find 出来结果，覆盖之前的 window，那近期内容又看不到了。"

→ "Give every search its own window, not one window that keeps being overwritten"。
这与"每个命令一个窗口""每个文件一个窗口"是同一条原则的三次应用：
**一个动作，一个窗口；窗口只保留它被给到的东西。**

---

## 5. Benchmark：跑了什么、怎么优化、怎么回归、怎么优化回来

### 5.1 两个时代

| 时代 | 框架 | 数据集 |
|---|---|---|
| 08-06 → 08-09 | `tb` 0.2.18 | `terminal-bench-core==0.1.1` |
| 08-09 起 | **Harbor 0.20.0** | **`terminal-bench@2.0`**（89 题） |

0.1.1 时代的结论（历史性，`HANDOFF.md` §"What we knew"）：

- **小文件任务上 blit 明显省 token**：约为 claude-code 累计 prompt token 的一半，
  而成本相当（fix-git 176k vs 362k、organization 176k vs 360k、
  fix-permissions 66k vs 95k、fix-pandas 248k vs 454k）；peak prompt 一直很小。
- **通过率大致打平**（都约 7/9，扣掉基建 flake 和 grader 超时）。
- **真正的弱点是"终止"与"多步硬题上的 cache-write 成本"**：configure-git 跑到
  60 步上限（`steps_exhausted`），烧掉约 \$4。为此加了 **stall guard**
  （同一调用 + 同一结果 N 次 → 3 次告警、6 次停止）。
- 一个当时新出现的担忧：editor "填满窗口"的方向可能**放大 edit-heavy 任务的
  cache-write**——chess-best-move 解出来了（36 步）但花了 **\$7.06**，
  cache_write 1.02M vs cache_read 165K（6:1）。

### 5.2 2.0 上的第一批真实数据（08-09 夜，6 题 × 1 trial）

- **完成度：blit 6/6，pi 4/6**；pi 失败的两题（`kv-store-grpc`、`polyglot-c-py`）
  blit 都过了。这是"窗口管理器式上下文在**功能上**有竞争力"的第一份直接证据。
- **步数：blit 比 pi 多 1.3–2.2 倍**（fix-git 12 vs 9、prove-plus-comm 8 vs 6、
  openssl 7 vs 5、cobol 24 vs 11）。同一题单次波动很大（cobol 曾经 49 步），
  所以"单个数字是噪声，方向是真的"。
- **token 的说法站得住，成本的说法站不住**：对 claude-code，blit 用 3.8–5.4 倍更少
  的输入 token，成本却**相同**（fix-git 95,940 vs 338,092，\$0.38 vs \$0.33）；
  对 pi 则**贵 3–4 倍**。原因是 cache 方向。

### 5.3 baseline 全量与 notes A/B（08-10）

`baseline-0810.csv`（207 行 = 69 题 × 3 harness）：

| harness | n | pass | 成本 | 输入 token |
|---|---|---|---|---|
| viewport | 69 | 46 | \$104.99 | 22.1M |
| claude-code | 69 | **51** | \$87.17 | **76.3M** |
| pi | 69 | 48 | **\$4.79** | 8.9M |

读法：viewport 的输入 token 只有 claude-code 的 **29%**，但成本更高——因为它写
cache 而从不读回。pi 便宜得离谱这件事本身也被质疑过统计口径（§3.9）。

`notes-ab.csv`（9 题 × 2 臂，08-10 18:04）：

| 臂 | n | pass | 成本 | 输入 token | 步数 |
|---|---|---|---|---|---|
| viewport@bare | 9 | 8 | \$21.79 | 4.17M | 218 |
| **viewport@notes** | 9 | **9** | **\$13.35** | **2.89M** | **182** |

notes 这个 app **同时**改善了通过率、成本、token 和步数。这也是"close 带 note"
这个设计的实证。

### 5.4 cache 分支：一夜之间的成本优化（08-11）

任务书（08-11 09:18，用户原话）：

> "你开个新分支来优化 cache 命中吧，**在不降低成功率的情况下降低 overall 的总成本**
> 是优化目标。其他方面，只要不改核心逻辑，其他的都可以调整，包括 window 的格式编码、
> 编号、layout、动态顺序。" + 要一份详细的 HTML 报告 +
> "你持续工作不要停，在 10 小时内不要期待我回复。"

用户同时给了几条方向性提示，事后看每一条都命中：

- "不排除，buffer 和 pane 的概念需要取缔，所有 app 就是多 window app，这样 window
  这层可以统一管理顺序，也不太会出现 title 文字发生变化的情况。"
- "**locality 是关键**，很明显 cache prefix 就是一种 locality-based 优化。"
- "那就不要用顺序编号来标记 window 啊，每个 window 一旦被打开，就 assign 一个
  固定数字不再变。"
- 把上下文拆成**多个 API text block**，避免 block 之间的垃圾改变前缀。

#### 诊断（`docs/cache.md`）

1. **breakpoint 落错了地方。** pi-ai 把 `cache_control` 打在最后一条 user message
   的最后一个 text block 上——对会话列表是对的（下一次请求以上一次为前缀），
   但 blit 的 user message **就是整块屏幕**，每轮都被替换，所以断点落在
   "下一轮一定不同"的地方：屏幕以 1.25× 的价格写入，然后**永远读不回来**。
2. **前缀是存在的，只是从未被声明。** `prefix_share` 中位数 0.41——
   **291,266 token（写入量的 32%）**坐在一段字节完全相同的前缀里，
   而请求从不说这段前缀在哪结束。
3. **paint order 没干成它的活。** cobol 第 40 步的顺序是
   chat(314), files(4), **terminal(7,289)**, editor(2,584), tasks(83), journal(1,765)
   ——**最大且最易变的窗口排在第三**，于是每个 `sh` 都把它后面的一切推移，
   稳定前缀只剩前 ~318 token。（49 步中有 30 步只重绘了两个窗口，
   说明窗口**确实**是稳定的，只是位置不对。）
4. **注意力是有局部性的，而排序早就用上了它**：agent 这一步改的窗口，
   下一步 **94%**（1114 次转移中的 1044 次）还是同一个。所以
   least-recently-changed-first 的设计本来就是对的。问题是"排在最后"在
   你占屏幕 55% 的时候没有用。

#### 两个被量化后否决的方案

- **重排**（把所有易变窗口放到所有安静窗口之后）：前缀复用 13.4% → 16.6%，
  1.24×，不花钱但收益小，因为排在 terminal 前面的东西只有屏幕的五分之一。
- **每个 pane 都变成 window**（让 WM 而不是 app 来排序命令和文件）：
  **一点收益都没有**——terminal 本来就按最旧优先输出命令，那已经是 cache 想要的顺序。
  它的理由是**一致性**，不是成本。（用户提的方向，量完之后诚实地报告为零收益；
  最终还是做了，因为"一个动作一个窗口"的一致性本身值得。）

#### 真正的问题：窗口在重写它已经给过的文本

四处改动，形状全都一样——**永远不要重写模型已经拿到的文本**：

1. **折叠了的命令保持折叠。** terminal 原本每轮都用当轮预算重新决定哪些命令展开，
   于是一条新命令能把旧命令挤成摘要，从而**重写**它。
2. **标题栏去掉 `~cost/budget` 和 `FOCUS`。** 预算每次渲染都重算，一个窗口的需求
   变化会重写**所有**窗口的标题——而标题就在它自己的内容前面。而这两个字段服务的
   `resize` / `screen_budget` / `scroll_window` / `focus`，在 **2019 次工具调用里
   各被调用了 0 次**。
3. **editor 标题不再写当前文件名**、不再计数文件、去掉当前 pane 的 `*`。
   依次读六个文件原本会把前缀从 19% 压到 5%；改后是 19% **升到** 78%。
4. **status line 移到末尾。** 它带着步号，按构造必变，而它原来夹在打包窗口和
   docked 窗口之间——notes、tasks、journal 无论多稳定都永远无法复用。

editor 还继承了 terminal 的折叠规则：真正预算不足时，付不起的文件**永久**折叠成
一行文件名，而不是所有人都缩成一条缝。**三个完整文件 + 三个标签，胜过六条缝**，
而一个标签之后再也不会动。agent 自己 `read` 一个折叠文件会展开它——
**agent 自己的动作可以付重绘的代价，预算算术不可以。**

24 步混合脚本会话上，可复用前缀 **46% → 73%**，且剩下的每一次断裂都落在
agent 真正改过的那个窗口上，这是理论下限。

#### 更狠的一刀：那个我们一直在付钱、却从来没用过的 breakpoint

上面全都在讲"字节从哪里开始不匹配"。但没人问过那四个 breakpoint **花在哪了**——
其中一个花在了最坏的位置。

一旦屏幕在稳定前缀处被切开，pi-ai 打在"最后一个 text block"上的那个 breakpoint
标记的就是**易变的尾巴**：按构造下一轮一定不同。所以每个请求都写了一条以此结尾的
cache entry，而**每一条都被读了 0 次**。

算术上根本没有它能赢的情形：写入是读取的 12.5×，是不缓存直接发送的 1.25×，
所以一条 entry 至少要被读两次才划得来，而这一条一次都读不到。486 步长跑上实测
**每步为一块 3,984 token 的屏幕写入 5,980 token**，占总账单的 71%：

| | tokens | \$/M | 成本 | 占比 |
|---|---|---|---|---|
| cache_read | 4.85M | 0.50 | \$2.43 | 8% |
| **cache_write** | **3.59M** | **6.25** | **\$22.47** | **71%** |
| fresh | 1K | 5.00 | \$0.01 | 0% |
| output | 277K | 25.00 | \$6.92 | 22% |

改成显式 breakpoint、尾巴上一个都不放。cobol-modernization 上，写入从第四步起归零
并保持归零。（`5949230f Stop marking a cache breakpoint on the volatile tail`）

#### 然后"粘住"必须被撤销，因为它的前提消失了

把 mark 钉死是让缓存**开始**工作的那次改动——在**尾巴反正要被写入**的时候，
它是对的：mark 不动不花额外的钱。但一旦尾巴不再有 breakpoint，
mark 之后的一切**每步都按 fresh 计费**，同一次跑里 mark 在第三步就冻住，
而 fresh input 从 1,158 爬到每步 4,268 token。

于是 mark 重新会动，而且**有两个**：

- **deep mark** = 已经持有的那条 entry，作为地板；屏幕缩到近 mark 之前时，
  代价是一个 block 而不是全部。
- **near mark** = 走到两次屏幕仍然一致的最远处，只要 delta 值得一个 block 就前进。
  写这个 delta 的代价是"新鲜发送一次的 1.25×"，而之后**每一步**都省下它的 0.9×，
  所以**不到两步就回本**。

| cobol-modernization | write/step | read/step | fresh/step | input \$/step |
|---|---|---|---|---|
| before | 6,493 | 7,329 | 2 | \$0.0563 |
| 尾巴上不打 breakpoint | **0** | 11,731 | 2,966 | \$0.0326 |
| **+ 两个 breakpoint** | **0** | 11,746 | 2,750 | **\$0.0277** |

**每步输入成本砍半，而这题依然通过。**

#### 一个方法论上的教训（这份文档自己也踩了）

看 `cache hit` 这个比率：三行分别是 64% → 66%，几乎没动。因为它把 read 算在
read+write+fresh 之上，**分不清"写了 6K 永远不会读"和"为需要的 3K 付了 fresh 价"**。
**每步成本是这里唯一诚实的数字**，而它恰好不是当时那份文档在追踪的指标。

另外，得出上面结论之前**有三次测量被扔掉了**：把 `*.prompt.txt` 和
`*.response.md` 相比（两者排序到同一个 step 号）、把断裂归因于"在输出字符串里
恰好排第一"的窗口、以及读 trace 的 `prefix_share` 却没注意到它和自己的结论不一致。
最终采用的数字是能和 loop 独立记录的 `prefix_share` 对上的那一组。

#### cache 分支的产物与量化结果

| CSV（mtime） | 内容 | n | pass | 成本 |
|---|---|---|---|---|
| `baseline-0810.csv`（08-10 23:56） | viewport / cc / pi 全量 baseline | 69×3 | 46/51/48 | 104.99 / 87.17 / 4.79 |
| `breakpoint-0811.csv`（08-11 21:57） | 显式 breakpoint | 69 | **58** | \$104.85 |
| `cache-prefix-0811.csv`（08-11 21:57） | 前缀稳定化（不重写已给文本） | 69 | 56 | \$110.28 |
| `sticky-0811.csv`（08-11 21:57） | 粘住 mark（后被撤销） | 12 | 9 | \$27.77 |

合并提交：`66c8d921 Merge cache-prefix: half the cost of a step, at the same pass rate`
（08-11 21:57）。另有 `4e5507dc Record the result: 31% to 58% reuse on the runs
that cost anything`。

### 5.5 回归与修复（见 §4.3）

cache 分支带来的三处回归——窗口槽位上限、journal 夹得过狠、chat 窗口限制——
都是**从 trajectory 里读出来的，不是从聚合数字里读出来的**。这是这个项目最有用的
工作方式：`trace.jsonl` 给分析，`steps/NNNN.prompt.txt` 的 diff 给"窗口管理器
到底做了什么"。

修复对应的提交：
`6783e532 Make the screen budget the only bound on a screen`、
`212048bf Raise the journal's ceiling, which was cutting off the agent's memory`、
`4719d2fc Let the journal hold 500 entries before it starts forgetting`、
`c99a8731 Fix two things the trajectories caught, one of them expensive`。

### 5.6 修复后的全套件（08-12）

`suite-locked-0812.csv`（08-12 20:12，locked/dock 重构之后，blit 单臂 1 trial）：

| | 值 |
|---|---|
| n | 20 |
| pass | **16 / 20（80%）** |
| 总成本 | **\$20.80**（平均 \$1.04/题） |
| 总步数 | 424（平均 21) |
| 输入 token | 7.40M |

失败的四题：`largest-eigenval`、`polyglot-c-py`、`query-optimize`、`raman-fitting`
（raman-fitting 跑到 90 步 / \$5.90，是典型的"多步硬题"形态，和 0.1.1 时代
configure-git 的失败形状一致）。`query-solo-0812.csv` 是对 `query-optimize`
的单题复跑（10 步、\$0.37、仍 fail）。

对照读法：baseline 时代 69 题花 \$104.99（约 \$1.52/题）且 pass 率 67%；
修复后的 20 题子集是 \$1.04/题、80%。**题集不同，不能直接比分**——这正是用户
反复强调的"必须确保只对比都跑完了的题"。真正干净的对照是 §5.4 最后那张
每步成本表。

### 5.7 还没做完的事

- **上下文每轮被整体替换，而不是追加**——这是 claude-code 不用任何技巧就能到
  97% 命中的原因。"一个窗口管理器能不能做成 append-only 而不失去它作为窗口管理器
  的本质"，是**仍然开放的结构性问题**。
- stall guard 还**没有在一次真实的融化上做过行为验证**。
- 确定性 replay 已完成（`src/replay.ts`，08-12 13:30）；**可拖动的 trajectory
  viewer** 还没做。
- `blit-result.json` 缺失时回退到 `trace.jsonl`（被 agent timeout 杀掉的 trial
  不写 result 文件，于是一次通过的跑会被报成"没有 token 也没有步数"）。
- 全量 suite 为什么只筛出 20 题可跑，结论是"先写进 findings，A/B 后面再说"。
- 上下文长度超参数扫描（64/128/256/512/1M）——可配置性已就位，实验没跑。
- 考虑换 x86 宿主：翻译层在 shell 密集的工作上约 17×，在纯计算上约 1×，
  所以它扭曲的是安装和 grader，不是 agent 自己的工作。

---

## 6. 沉淀下来的设计原则

按"被讨论出来"的顺序，而不是按重要性：

1. **上下文是一维的。** 窗口的尺寸是 token，不是 rows×cols。
2. **成本控制在 render 层，不在交互层。** syscall 和任何 agent 的工具一样直给。
3. **编辑就是保存。**
4. **工具形状要主流。** 不发明新的编辑语义；差异体现在 context 管理，而不是 tool 签名。
5. **中立。** 不靠劣化 `sh` 来赢，靠把 editor 做好用来赢。
6. **一个动作，一个窗口。** 每个命令、每个文件、每次搜索都有自己的窗口，
   窗口保留它被给到的东西。
7. **窗口名字在打开时固定，永不复用。** 会重新编号的屏幕从第一个移动的窗口开始
   就把自己作废了。
8. **永远不要重写已经给过模型的文本。** 折叠了就保持折叠；标题里不放会算术变化的数字；
   易变的东西排到最后。
9. **agent 自己的动作可以付重绘的代价，预算算术不可以。**
10. **locked ≠ pinned。** 不能关，但照样参与重排；`dock` 因此不再需要。
11. **close 带 note**，因为那是最后一个还能把学到的东西写下来的时刻。
12. **看不等于记住。** journal 是唯一的行动记录；从上下文里拿掉的东西，agent 就不记得。
13. **每步成本是唯一诚实的成本指标。** cache hit ratio 会把"白写"和"该付"混在一起。
14. **只对比都跑完了的题**；不能通过减小分母来"修正"。
15. **先量，再改。** 三次被扔掉的测量、两个被量化后否决的方案，都是这条的产物。

---

## 7. 时间线速查

| 日期 | 事件 |
|---|---|
| 08-06 | 构想：window list 而非 message list；files / chat / editor |
| 08-07 | 一维空间洞见；scratch（→notes）；journal 设计 |
| 08-08 22:35 | **"非常死板"**——转向 syscall 直给，成本控制进 render |
| 08-09 03:44 | 评测方法：直接对比 Claude Code，≥10 题 |
| 08-09 | 迁移 Harbor 0.20.0 + terminal-bench@2.0；发现支持 import-path agent |
| 08-09 夜 | 2.0 首批 6 题：blit 6/6，pi 4/6；token 省、成本不省 |
| 08-09 末 | 写下 `HANDOFF.md` |
| 08-10 | editor flexbox 两级水填充；baseline 全量 69×3；notes A/B（notes 全面胜出） |
| 08-11 09:18 | **cache 分支任务书**：不降通过率地降总成本，10 小时自主工作 |
| 08-11 21:57 | cache-prefix 合并：**每步成本砍半，通过率不变**；前缀复用 31%→58% |
| 08-12 04:21 | `docs/cache.md` 定稿 |
| 08-12 04:31 | **改名 blit**（`ced8af64`） |
| 08-12 03:57–05:18 | TUI：ink、常驻输入框、只有 `say` 可见 |
| 08-12 13:01 | **locked 取代 pinned，删除 dock**（`225252a1`） |
| 08-12 14:00 | `session.ts`：主流 session 概念 + resume |
| 08-12 20:12 | 修复后全套件 20 题：**16/20，\$20.80，424 步** |
| 08-12 21:40 | 最后两次提交：推翻计时假设、记录"agent 自己写的 acceptance 值多少" |

---

## 8. 附：本文档的来源

- 四个 session 的 JSONL：`91e571cf`（5.2M / 2122 行）、`b496e3f0`（11M / 4634 行）、
  `aa03e1f8`（24M / 12215 行）、`e234f68c`（12M / 4818 行）。
- `blit/HANDOFF.md`（08-09 夜写、08-12 04:22 更新）。
- `blit/docs/cache.md`、`docs/stall-signals.md`、`docs/verbs.md`。
- `blit/bench/terminal_bench/*.csv` 与 `jobs/`（含 `jobs/aborted/…` 里被作废的跑）。
- `git log`，以及 `src/*.ts` 与产物的 mtime。

所有直接引语都出自上述 session 的用户消息，保留原文（含中英混写）。
