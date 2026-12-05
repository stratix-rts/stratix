# DISTRIBUTION —— Stratix 商业化与分发渠道调研

> 调研日期：2026-12-05
> 输入：[MONETIZATION.md](MONETIZATION.md)（模板市场优先）、[POSITIONING.md](POSITIONING.md)（跑在成熟 Harness 之上）、[USER-RESEARCH.md](USER-RESEARCH.md)（用户重视低配置成本与真实交付）。
> 范围：Steam、GitHub、itch.io、Snapcraft、Flathub、Linux 发行版仓库/AUR、Product Hunt、Hacker News、国内官网与内容平台。
> 证据口径：费用与规则优先引用平台官方文档；**“未验证”表示本轮未找到足够官方证据，不表示该平台一定收费或免费**。平台政策会变化，正式提交前须复核。

## 0. 结论先行

1. **Steam 能上架 Stratix 这类工具，但现在不应作为首发渠道。** Steam 官方有明确的 `Software` 应用类型，非游戏并非障碍；RTS 像素外观也不妨碍以「游戏化工具」展示。但应按真实功能归入 **Software**，不能包装成游戏。当前主要风险不是审核，而是**受众错配与持续运营成本**：Steam 用户首先期待可玩的游戏或成熟桌面软件，而 Stratix 还需要用户理解并配置外部 Harness、模型账号和权限。
2. **首发主组合：官网下载页 + GitHub Releases + GitHub 社区。** 官网负责让非技术访客看懂和可信下载，GitHub 负责源码、版本、安装包、Issue/讨论与贡献者沉淀。二者是「承接页 + 发布事实源」，不是二选一。
3. **首发获客组合：中文内容平台持续引流；英文公开版先 Show HN，产品打磨后再 Product Hunt。** Hacker News 更适合可实际运行、作者能到场回答技术问题的早期版本；Product Hunt 更适合英文文案、截图、演示和新手流程已经打磨好的公开产品。它们都是曝光与反馈渠道，**不是安装包托管的替代品**。
4. **itch.io 是低成本辅助渠道，不取代 GitHub。** 它适合触达独立游戏开发者、game jam 与数字创作者，也适合未来试卖游戏开发队模板/角色包；对通用 agent 工具的自然需求仍未验证。
5. **Linux 渠道按维护成本递进：AUR（可选）→ Snapcraft → 发行版官方仓库；Flathub 暂缓。** Snap 当前官方指南明确把「运行用户指定任意代码、需要访问构建时未知文件和程序的 AI agent/assistant」列为 Classic confinement 的可支持类别，但仍需人工审查。Flathub 则明确提示广范围开发工具和宿主依赖应用通常不适合其沙箱，Stratix 必须先解决外部 CLI、项目目录和权限路径再考虑。
6. **商业化不要被渠道带偏。** 沿用 [MONETIZATION.md](MONETIZATION.md)：核心开源免费，优先验证模板/剧本市场，再验证云托管与企业治理。不要为了 Steam 临时改成付费锁功能，也不要把 Product Hunt 排名、GitHub Star 或视频播放量当收入。

### 建议顺序

```text
P0  官网 + GitHub Releases + 无密钥 Demo + 真实项目演示
        ↓ 安装和首次任务跑通
P1  中文内容持续发布 + Show HN；itch.io / AUR 按需辅助
        ↓ 英文新手流程、案例、支持能力成熟
P2  Product Hunt；试模板付费；申请 Snapcraft（确有 Linux 需求时）
        ↓ 有稳定版本火车和自然用户拉取
P3  发行版仓库/社区维护；Flathub 先做技术可行性验证
        ↓ 有明确 Steam 受众信号、素材和运营预算
P4  Steam 小规模渠道实验，而非押注首发
```

## 1. 渠道总对照表

> 「成本」只列平台直接费用及已知的必要运营投入，不把人力伪装成精确金额。代码签名、公证、域名、CDN、客服和内容制作在任何渠道都可能发生。

| 渠道 | 主要受众与作用 | 直接成本 / 规则证据 | 主要门槛与维护成本 | 适合阶段 | 对 Stratix 的建议 |
|---|---|---|---|---|---|
| **GitHub 仓库 + Releases** | 开源开发者、agent CLI 用户、潜在贡献者；源码、版本、二进制、反馈主阵地 | Free 方案为 **$0**，公开仓库 Actions 分钟免费；Releases 可携带说明与二进制。[定价][github-pricing]、[Releases][github-releases] | 需要版本纪律、Release Notes、安全响应、Issue 维护；不等于普通用户应用商店 | **P0 起，全阶段** | **主阵地，最高优先级** |
| **官网直发** | 所有访问者，尤其是不熟悉 GitHub 的个人/小团队与国内访客；讲清价值、依赖和下载 | 域名、CDN、签名/公证等价格因供应商与主体而异，**未统一核验** | 下载稳定性、签名、更新、隐私政策、统计与支持都要自己负责 | **P0 起，全阶段** | **统一承接页**；下载指回同一版本与校验值 |
| **itch.io** | 独立游戏开发者、game jam 参与者、数字创作者；免费/付费下载与页面展示 | 免费账号即可建项目页；销售分成可由作者在 **0–100%** 间设置，默认示例为 10%，支付处理费另计。[建页][itch-start]、[付款][itch-payments] | 受众偏游戏；页面、版本、购买者与退款/税务模式仍需维护 | **P1 辅助；模板验证期** | 值得做低成本镜像/独立创作者实验，不做源码主仓 |
| **Snapcraft / Snap Store** | Ubuntu 及安装 snapd 的 Linux 用户；商店发现、安装与更新 | 固定上架费本轮**未验证**；Strict 为默认，Classic 发布需人工批准。[隔离][snap-confinement]、[审核][snap-review] | Stratix 很可能需要 Classic 来调用宿主 CLI/访问项目；要证明 Strict 不足并长期维护 | **P2 后，有 Linux 拉取时** | 比 Flathub 更值得优先验证，但先小范围打包，不承诺必过审 |
| **Flathub** | Linux 桌面用户；Flatpak 应用发现、安装与更新 | 固定上架费本轮**未验证**；通过 GitHub PR 提交，志愿者审核时间不确定。[提交][flathub-submit] | 要 manifest、MetaInfo、离线构建与最小权限；官方明确提示广范围开发工具/宿主依赖应用的适配问题。[要求][flathub-requirements] | **P3，技术验证后** | **当前暂缓**；先证明外部 Harness、文件访问和更新体验不受损 |
| **AUR** | Arch/Omarchy 等高技术用户；便于早期 Linux 用户安装 | 官方提交指南未列固定上架费；只发布 PKGBUILD 等，不是官方二进制仓。[说明][aur-about]、[提交][aur-submit] | 需要 PKGBUILD、`.SRCINFO`、持续升级和用户反馈；AUR 包非官方且未经完整审查 | **P1 可选** | 若团队愿意长期维护可做；否则等待社区维护，不铺多发行版 |
| **Debian/Fedora 等官方仓库** | 重视系统集成、稳定与发行版信任的 Linux 用户 | 各发行版政策不同，统一上架费**未验证**；进入官方仓库通常有维护者、打包与审核流程。[Debian 示例][debian-join] | 打包规范、依赖审查、发布节奏和长期维护；不是一次营销发布 | **成熟稳定期** | 不作为冷启动渠道；优先支持社区打包者 |
| **Product Hunt** | 全球 early adopters、makers、产品/创业者/投资人；集中曝光、反馈与社会证明 | 官方明确：**发布、评论和获得 Product of the Day 均免费**；首页 featured 是编辑选择，不保证。[机制][ph-how]、[入选][ph-featured] | 英文定位、视觉素材、个人账号、上线当天响应；严禁求 upvote、买票和刷屏。[推广规则][ph-promote] | **P2，公开版打磨后** | 适合作为一次发布事件，不是持续分发渠道 |
| **Hacker News / Show HN** | 全球开发者、技术早期用户；高质量技术反馈 | 官方指南未列发布费；要求本人制作、用户能实际试、作者到场讨论。[Show HN 规则][hn-show] | 不能只有落地页/注册墙/筹款页；不能找朋友刷票；反馈可能尖锐 | **P1，有可运行版本后** | 比 Product Hunt 更早；用真实 Demo 和技术取舍说话 |
| **公众号 / 小红书 / 抖音** | 中文目标用户；分别适合长文沉淀、图文案例/搜索、短视频演示与评论需求挖掘 | 账号认证、广告投流等费用随主体与产品变化，本轮**未验证**，不使用传闻数字 | 持续内容生产与评论维护；流量不等于下载，更不等于成功任务 | **P0–P2 持续** | 全部导向官网同一下载页；只展示真实项目与可复现结果 |
| **Steam** | 玩家、独立游戏创作者及部分桌面软件用户；安装更新、愿望单、社区、付费 | **每 App 100 美元**，不可退；产品 Steam 商店/内购调整后总收入达 1,000 美元后的下一笔付款可返还，相关税费另计。[费用][steam-fee] | 商店素材、预告、构建/审核、AI 披露、社区评价与客服；受众匹配和转化未验证 | **P4，有明确信号后** | **现在不首发；中后期作为可停止的渠道实验** |

## 2. Steam 深查

### 2.1 上架成本与流程

| 项目 | 官方当前口径 | 对 Stratix 的含义 |
|---|---|---|
| App 费用 | 每个新 App **100 美元或等值货币**，不能用 Steam Wallet 支付；不可退。[Steam Direct Fee][steam-fee] | 免费开源 App 没有销售收入，通常达不到返还门槛，应把 100 美元视为实验成本 |
| 费用返还 | 产品在 Steam 商店或内购达到至少 **1,000 美元 Adjusted Gross Revenue** 后，在其后的付款中返还；不是上架后退款。[Steam Direct Fee][steam-fee] | 不能把它描述成「卖出一份就退押金」；免费版不要指望返还 |
| 主体与结算 | 签数字协议，填写身份、银行、税务信息；个人也可以入驻，但账户姓名须匹配。[Onboarding][steam-onboarding] | owner 可先以合法个人主体评估；税务与收款信息不是纯技术接入 |
| 最短发布时间 | 前几个产品有缴费后 **21 天**发布等待期；新产品公开 Coming Soon 至少 **2 周**。[Onboarding][steam-onboarding] | 不能临时决定下周首发；素材与页面应提前准备 |
| 商店页与构建 | 完成商店页、定价、内容问卷、depot/build 等清单；先审商店页，再审构建，二者通过才能发布。[Release Process][steam-release] | 要维护 SteamPipe 发布链路和每平台 launch option，不只是上传一个压缩包 |
| 审核时间 | 商店页通常 **3–5 个工作日**，官方建议至少提前 7 天提交以留修改时间；其他页面给整体审核约 1–5 天的概述。[Release Process][steam-release]、[Onboarding][steam-onboarding] | 排期留返工缓冲，不承诺固定过审日 |
| 发布后 | 审核通过仍由开发者手动点击发布；之后可自行更新。[Release Process][steam-release] | 可控制发布时间，但持续更新与客服仍是自己的责任 |

**销售抽成：未验证。** 本轮公开官方文档没有核实到可引用的统一抽成比例；实际以签署的 Steam Distribution Agreement 和后台条款为准。本文不拿常见的「30%」传闻做 ROI 计算，也不把税费、退款或支付成本写成零。

### 2.2 非游戏工具与 RTS 外观能否被接受

**政策身份上可行，具体过审不能预先保证。**

- Steam 官方应用类型明确包括 `Software`，示例为 Audio Production、Design & Illustration、Photo Editing。[Applications][steam-applications]
- Steam 也有专门的开源应用分发说明，说明「开源」本身不是上架障碍。[Open Source on Steam][steam-open-source]
- 因而 Stratix 应以 **Software / 多 Agent 指挥与治理工具** 提交。RTS 基地、像素角色、框选编队是交互与视觉语言，不会把产品真实用途变成游戏。
- 商店名、副标题、首屏截图和预告必须立即说明「这是工具，不是 RTS 游戏」；展示真实的任务派发、权限、验收与结果，不用虚构战斗或收益画面诱导游戏玩家。
- 本轮没有找到 Valve 对「游戏化界面工具」的单独保证条款，因此**实际分类、标签和过审结果以 Steamworks 支持及审核为准**。

RTS 外观的真正价值是让复杂协同一眼可懂，适合短视频与商店截图；它不能替代稳定的新手流程。若用户点进来以为能玩一款游戏，外观反而会带来差评与支持成本。

### 2.3 Electron、本地 Harness 与 AI 的特殊门槛

1. **先让无密钥 Demo 在 Steam 干净安装环境跑通。** Valve 会在干净机器安装并通过 Steam 启动，要求所需启动内容随 Steam 分发，不能靠启动后再打开一个第三方安装器。[Review Process][steam-review] Stratix 已有离线 Demo 方向，应把「不装任何 agent CLI 也能看到真实可操作的演示」作为 Steam 前置条件。
2. **真实 Agent 的外部依赖必须说清楚。** 用户已有 Claude Code、Codex、Kimi Code 等 CLI/账号不是 Stratix 内置模型。商店页和首次运行都要披露需要哪些第三方程序、账号、网络与可能费用；若审核需要非 Steam 账号或在线服务，官方要求提供可用测试说明。[Review Process][steam-review] Valve 对这种核心外部 Harness 依赖的具体接受口径**未验证**，提交前应向 Steamworks 支持确认。
3. **按 Live-Generated AI 的最保守口径准备问卷。** Steam 内容问卷区分预生成与运行时生成内容；运行时生成还需说明防止非法内容的 guardrails。[Content Survey][steam-ai] Stratix 会让 agent 在运行时生成代码、文档、图片等，应预先准备模型/服务商说明、内容举报与处理路径、权限和日志策略。仅用 AI 提升开发效率与把 AI 生成内容交给用户，不要混为一谈。
4. **模型与模板收费先做规则核对。** Steam 的 AI 问卷 FAQ 对「由产品向玩家提供、持续产生成本的 Live-Generated AI 服务」要求用 Steam 支持的支付路径管理收费；构建审核也要求应用内购买支持 Steam Wallet。[Content Survey][steam-ai]、[Review Process][steam-review] 这与未来的模型聚合或 Steam 内模板内购直接相关。**用户自带已有账号/Key 与 Stratix 代售服务不是同一模式，BYOK 的具体审核口径仍未验证。** 首个 Steam 实验不宜同时接入复杂内购。
5. **开源许可证要做依赖与资产审计。** Valve 说明 MIT/BSD/Apache 等 permissive license 通常可与 Steamworks SDK 配合，copyleft 组合则可能有问题。[Open Source on Steam][steam-open-source] 若不使用 Steamworks SDK，不为「看起来像 Steam 游戏」强行接成就/排行榜；若未来接入，再审计代码、第三方 SDK、像素素材、字体、音频和模板授权。
6. **Early Access 不是众筹。** Steam 要求用户购买时得到当前可用的软件，不应靠未来承诺销售。[Early Access][steam-early-access] 若以未完成版本上架，必须如实描述当前能力与限制；这与 Stratix 的诚实演示原则一致。

### 2.4 投入产出比判断

**当前研判：直接现金成本不高，机会成本高；渠道增量未知，暂不划算。** 100 美元不是主要负担，真正投入是：

- 制作符合 Steam 规范的 capsule、英文描述、截图和实机预告；
- 维护 SteamPipe、各平台构建、评审测试账号和发布说明；
- 处理「这是游戏吗」「为什么还要装 CLI」「模型为什么要另外付费」等预期问题；
- 持续经营社区、评价、退款/客服与版本兼容；
- 为 Live-Generated AI、模板交易和外部账号补齐合规说明。

收益一侧可能有安装更新、愿望单、全球支付和独立游戏创作者曝光，但本轮没有 Stratix 的 Steam 浏览→下载→激活→留存数据，**不能编造转化率或收入结论**。投入产出应按以下公式实测：

```text
Steam 增量贡献
= 可归因的付费/模板增量毛利
  - 平台、支付、税费与退款成本
  - 上架素材和工程适配成本
  - 持续社区、客服与版本维护成本
```

对于免费核心版，还要看 Steam 带来的**成功完成首个真实任务的用户数与留存**，而不是只看愿望单。只有增量贡献持续为正，且没有挤压官网/GitHub 的核心迭代，才值得扩大。

## 3. 其他渠道怎么用

### 3.1 GitHub + 官网：首发基础设施，不是可选项

**GitHub 负责可信事实源：**

- 每个公开版本打 tag，Release 附安装包、Release Notes、校验值与源码链接；
- README 首屏同时给「无密钥 Demo」与「真实 Agent 前置条件」，避免只给源码编译路径；
- Issues/Discussions 承接安装问题、模板需求与真实案例；
- 用 Release 下载量、首次任务成功和留存判断渠道质量，不把 Star 当购买意愿。

GitHub 官方支持 Release 附带二进制；单个 Release 文件上限 2 GiB、单 Release 最多 1,000 个文件，官方称总大小和带宽无限制。[Releases][github-releases] 这些是托管能力，不代表会自然带来普通用户。

**官网负责转化与信任：**一屏讲清「是什么/不是游戏/支持哪些 Harness/是否需模型账号」，提供操作系统选择、签名与校验说明、隐私政策、源码和反馈入口。国内镜像只能分发**同一官方构建**，给出相同版本号和校验值，不让第三方网盘成为唯一事实源。

### 3.2 itch.io：适合视觉展示与游戏创作模板，不宜喧宾夺主

itch.io 官方允许免费账号创建页面，也支持免费 Demo、付费内容、early access 和外部链接。[Getting Started][itch-start] 其 Open Revenue Sharing 允许作者把平台分成调为 0–100%，官方示例默认 10%；支付处理费通常另收，具体随支付方式和账户变化。[Payments][itch-payments]

适合 Stratix 的两个实验：

1. 发布与 GitHub 相同版本的免费桌面构建，用真实 RTS 指挥视频触达 indie/game jam 用户；
2. 在游戏开发队模板确实能交付结果后，试售模板包或支持者包，验证 [MONETIZATION.md](MONETIZATION.md) 的首选收费点。

不要把通用 productivity 用户假设成 itch 的既有大规模受众；此判断本轮**未验证**。

### 3.3 Linux：先维护一条好路径，再扩渠道

- **AUR：可作为早期可选项。** 它适合熟悉 PKGBUILD 的 Arch 用户，但本质是社区 PKGBUILD 仓，不是经过官方完整审查的二进制仓。[AUR][aur-about] 若维护，就持续更新 `pkgver`、`.SRCINFO` 和依赖；若没人维护，宁可不做，避免留下过期包。
- **Snapcraft：优先级高于 Flathub，但需 Classic 审核。** Strict 默认隔离，Classic 接近传统系统权限且需要人工批准。[Snap confinement][snap-confinement] 当前 Classic 指南直接覆盖运行任意用户代码的 AI agent/assistant，这是积极信号；同时官方要求提供 Strict 不可行的证据，Classic 不是绕过打包工作的捷径。[Classic guidelines][snap-classic]
- **Flathub：先做技术 Spike，不先承诺上架。** 官方要求最小权限、离线构建和 MetaInfo；同时把广范围开发工具、依赖宿主组件或复杂安装后配置的应用列为不适配/可能拒收对象。[Requirements][flathub-requirements] Stratix 的外部 CLI、任意项目目录、子进程和本地服务若只能靠放宽权限才能工作，就应保留 GitHub/AppImage 等路径，而不是为了商店牺牲架构。
- **发行版官方仓库：成熟期结果，不是冷启动手段。** 可由社区维护者推动，Stratix 提供稳定 tag、可复现构建、清晰许可证与及时安全修复即可。

### 3.4 Product Hunt 与 Hacker News：分两次发布，不复制同一篇广告

**先 Show HN：**当公开版本无需等待名单即可运行，作者能回答架构、权限、Harness 适配和失败案例时发布。官方明确不要只发 blog、注册页或筹款页，也不要找朋友 upvote。[Show HN][hn-show] 标题与正文聚焦「为什么用 RTS 组织 agent、治理边界是什么、怎样实际试用」，不要夸大收入。

**后 Product Hunt：**当英文新手流程、真实案例、截图/短片和支持排班成熟后，再做集中发布。官方明确发布免费，但 featured 不保证；个人账号发布，邀请别人试用和反馈，不求票、不买票。[How Product Hunt works][ph-how]、[Promotion rules][ph-promote]

两次发布都应回同一个官网版本，使用独立渠道参数记录访问、下载和首次任务成功。排名只作为曝光指标，不作为产品验收。

### 3.5 国内：官网直发为交付中心，内容平台为需求与获客入口

- **公众号**：发布长篇真实构建记录、模板使用手册、失败复盘和版本公告，承接可搜索文档与社群。
- **小红书**：用真实项目的图文步骤展示「一句话建队 → 派单 → 独立复核 → 交付」，重点覆盖非专业开发者能理解的场景。
- **抖音**：短视频展示 RTS 指挥台的可视化差异和完整交付过程；评论继续作为需求矿，但单条评论不等于普遍需求。
- **官网**：所有内容最终指向官方下载页，标明外部 Harness、模型费用、数据与权限边界；国内下载体验需实测，不能假设 GitHub 对所有用户都同样顺畅。

以上账号认证、企业主体、投流价格本轮均**未验证**，执行时以各平台官方后台为准：[公众号](https://mp.weixin.qq.com/)、[小红书](https://www.xiaohongshu.com/)、[抖音](https://www.douyin.com/)。若使用中国大陆服务器提供网站服务，应在上线前通过[工信部备案系统](https://beian.miit.gov.cn/)核验当期备案要求；本文不替代法律意见。

内容口径沿用现有红线：不承诺「用 AI 几天赚多少」，不伪造收入或 Agent 工作画面，把可复现的真实交付放在收益故事之前。

## 4. 分阶段执行清单

### P0：可发布底座（现在）

- [ ] GitHub Release 提供统一版本、安装包、校验值和 Release Notes；Windows/macOS 的签名、公证成本另行询价，本文不估数字。
- [ ] 官网提供无登录下载、无密钥 Demo、真实 Agent 前置条件、隐私/权限说明和反馈入口。
- [ ] 用至少一个真实项目完整展示「建队—执行—验收—交付」，不只用动画或样例截图。
- [ ] 建立渠道来源、下载、首次启动、首次成功任务的最小漏斗；遥测须告知并取得适用同意，不采集不必要的 prompt、代码或凭据。
- [ ] **不支付 Steam App Fee，不同时维护多个 Linux 商店。**

### P1：早期公开验证

- [ ] 中文公众号/小红书/抖音持续发布同一真实案例的不同素材，导回官网。
- [ ] 版本可直接试用且作者能在线回答时发 Show HN。
- [ ] 若游戏开发模板已有可运行演示，再同步 itch.io；若有可靠维护者，再维护 AUR。
- [ ] 以安装成功、首次真实任务、7 日回访、问题关闭质量评估，而不是播放量/Star 单指标。

### P2：定位与付费验证

- [ ] 英文文案、截图、视频和新手流程稳定后发 Product Hunt，安排当天评论支持，禁止求票。
- [ ] 在官网/itch 等已核验规则的路径试售模板，先证明模板能交付，再扩品类。
- [ ] 有实际 Linux 用户拉取后制作 Snap，先记录 Strict 下真实权限失败，再申请 Classic；不隐瞒高权限原因。

### P3：规模化分发

- [ ] 给发行版社区维护者提供稳定 tag、可复现构建、完整许可证和上游响应。
- [ ] 只有在 Flatpak 能保留外部 Harness、文件与进程能力且体验合格时提交 Flathub。
- [ ] 对比各渠道新增激活、留存、支持工时与模板毛利，关闭只有维护成本没有用户增量的渠道。

### P4：何时重新考虑 Steam

同时满足以下条件再上：

- [ ] 公开核心版已稳定，有无密钥也能完成审核与体验的 Demo；真实 Harness 依赖和费用可清楚披露。
- [ ] 已有可复用的英文商店素材、实机预告、真实案例和持续客服/社区排班。
- [ ] 已有明确的 Steam 受众拉取信号，例如游戏开发模板用户主动询问、独立创作者社群愿意试用，而非团队单纯期待「Steam 自带流量」。
- [ ] 已就 Live-Generated AI、外部账号/CLI、BYOK 与任何模板/算力收费路径核对当期规则；未确认项先问 Steamworks 支持。
- [ ] owner 接受 100 美元及素材/运营投入可能完全没有回收，并将其定义为有停止条件的渠道实验。
- [ ] 首个实验保持与开源定位一致的免费核心/演示，不靠功能锁定制造 Steam 付费版；复杂内购不进入首轮。

若这些条件长期不满足，**不上 Steam 是正确结果，不是未完成事项**。

## 5. 未验证项与复核边界

| 项目 | 本轮状态 |
|---|---|
| Steam 统一销售抽成、具体税务/退款后的净收入 | **未验证**；以实际协议和后台为准，不使用传闻比例 |
| Steam 是否接受 Stratix 具体的外部 Harness + BYOK 路径 | **未验证**；工具/AI 规则已核实，具体构建仍需支持确认与审核 |
| RTS 游戏化外观是否提高 Steam 转化 | **未验证**；只能提升可展示性判断，不能推出销量 |
| Snapcraft、Flathub、AUR、各发行版仓库是否存在所有场景下的固定上架费 | **未逐项找到明确收费声明**；表中不写「确认免费」 |
| 国内平台账号认证、投流和支付接入费用 | **未验证**；随账号、主体和地区复核 |
| 各渠道实际下载、激活、留存与付费转化 | **未验证**；需 Stratix 发布后按同一漏斗实测 |

## 6. 官方来源

### Steam

- [Steam Direct Fee：每 App 100 美元、返还条件与税费][steam-fee]
- [Onboarding：主体/税务、21 天等待、Coming Soon 两周][steam-onboarding]
- [Applications：Game 与 Software 类型][steam-applications]
- [Release Process：商店页/构建审核与发布][steam-release]
- [Review Process：干净机器、预告、外部账号、内购等要求][steam-review]
- [Content Survey：Pre-Generated / Live-Generated AI 与 guardrails][steam-ai]
- [Distributing Open Source Applications on Steam][steam-open-source]
- [Early Access：当前可用、不是众筹][steam-early-access]

### 其他渠道

- GitHub：[定价][github-pricing] · [Releases 能力与限制][github-releases]
- itch.io：[创建项目页][itch-start] · [Open Revenue Sharing、支付与税务模式][itch-payments]
- Snapcraft：[Snap 隔离][snap-confinement] · [Classic 指南][snap-classic] · [商店审核标准][snap-review]
- Flathub：[提交与志愿者审核][flathub-submit] · [宿主依赖、权限、构建与货币化要求][flathub-requirements]
- AUR：[社区仓库定位][aur-about] · [提交与维护规则][aur-submit]
- Debian：[维护者流程示例][debian-join]
- Product Hunt：[机制、受众与免费发布][ph-how] · [featured 选择][ph-featured] · [推广与禁止求票][ph-promote]
- Hacker News：[Show HN 官方指南][hn-show]

[steam-fee]: https://partner.steamgames.com/doc/gettingstarted/appfee?l=english
[steam-onboarding]: https://partner.steamgames.com/doc/gettingstarted/onboarding?l=english
[steam-applications]: https://partner.steamgames.com/doc/store/application?l=english
[steam-release]: https://partner.steamgames.com/doc/store/releasing?l=english
[steam-review]: https://partner.steamgames.com/doc/store/review_process?l=english
[steam-ai]: https://partner.steamgames.com/doc/gettingstarted/contentsurvey?l=english
[steam-open-source]: https://partner.steamgames.com/doc/sdk/uploading/distributing_opensource?l=english
[steam-early-access]: https://partner.steamgames.com/doc/store/earlyaccess?l=english
[github-pricing]: https://github.com/pricing
[github-releases]: https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases
[itch-start]: https://itch.io/docs/creators/getting-started
[itch-payments]: https://itch.io/docs/creators/payments
[snap-confinement]: https://snapcraft.io/docs/explanation/security/snap-confinement/
[snap-classic]: https://snapcraft.io/docs/reference/administration/reviewing-classic-confinement-snaps/
[snap-review]: https://snapcraft.io/docs/reference/administration/process-for-aliases-auto-connections-and-tracks/
[flathub-submit]: https://docs.flathub.org/docs/for-app-authors/submission
[flathub-requirements]: https://docs.flathub.org/docs/for-app-authors/requirements
[aur-about]: https://wiki.archlinux.org/title/Arch_User_Repository
[aur-submit]: https://wiki.archlinux.org/title/AUR_submission_guidelines
[debian-join]: https://www.debian.org/devel/join/newmaint
[ph-how]: https://help.producthunt.com/en/articles/17734306-1-how-product-hunt-works
[ph-featured]: https://help.producthunt.com/en/articles/17734341-2-what-kind-of-products-get-featured
[ph-promote]: https://help.producthunt.com/en/articles/17734384-5-how-to-promote-your-launch-and-what-to-avoid
[hn-show]: https://news.ycombinator.com/showhn.html
