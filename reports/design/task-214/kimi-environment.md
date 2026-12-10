# task_214_01 · LPC 环境主设计 · 绘岚 / Kimi 独立翼

- 设计：绘岚（Stratix 游戏开发 / 像素美术主设计）
- 执行：Kimi Code CLI 的 Kimi 多模态助手；本翼指定及审计别名 `kimi-code/k3.1-pro`
- 审计提交：`69c26c3f05ce95d5ed36ec4c09c543392390c4ff`
- 看图时间：2026-12-06T12:03:12+08:00 前完成；文件摘要见下
- 交付性质：环境视觉与最小接入规范，不是已落地的素材包；本单不修改业务代码、测试、配置或许可清单

> 工具回执不暴露服务端内部部署 ID，因此这里只记录可审计的 Kimi 身份与任务别名，不虚构额外型号。本报告没有读取、复制或引用其他候选答案，也不进行自评分。

## 1. 真实视觉证据（硬门）

### 1.1 图像输入方式

两张图都通过当前会话的 `ReadMediaFile` 图像工具实际输入当前 Kimi 视觉模型，参数均为 `full_resolution: true`。工具返回了图像本体、`image/png` MIME、原始像素尺寸及“未降采样”回执；不是读取文件名、EXIF、源码或文字描述后推测。

| 证据 | 原始尺寸 / 文件摘要（SHA-256） | 实际看到的内容 |
|---|---|---|
| `reports/weak-model/task-213-composed-walk-claude-code.png` | 832×256；`8c2013242be6b2a00250f7105e9c3706a4b608d291377172e3ff2f3af0ce025e` | 四行 LPC 行走帧，方向依次为上、左、下、右；每行实际使用左侧 9 帧，右侧 4 个 64px 格留空。角色为栗棕分发、暖橙开衫、米棕裤与深棕鞋；深色外轮廓、少量高光和椭圆脚下影清楚。人物在每格中约占 48px 高，头和脚均留有安全边距。 |
| `reports/ui-ab/2026-12-06/task-239-02-02/A-cross-focus-desktop.png` | 1440×900；`cb9709361651ac33ea0553853303d1c70d5e9f7deedf4a56f01f1fa1ace805a0` | 深蓝黑 RTS 页面，左右为低亮度蓝灰面板、细冷色描边，中间画布接近黑蓝。中央可见“RTS 画布 · 隔离测试 WorldState（非生产数据注入）”；顶栏显示 0 任务、1 单位、0 会话。此帧没有可见的任务建筑，也没有可辨认的 LPC 角色或地面瓦片。 |

尺寸同时由 `file` 核对，摘要由 `sha256sum` 计算。832px 帧宽、64px 单帧、四方向和 walk 九帧另由 `src/world/appearance/constants.ts:26-49`、`src/world/appearance/constants.ts:85-89` 交叉验证；这些源码只用于解释亲眼看到的网格，不代替看图。

### 1.2 看图结论与限制

1. **统一方向**：环境必须承接角色的暖色衣服、深轮廓与明确脚点，同时融入 RTS 截图的蓝黑夜色。不能把地面也做成高饱和橙色，否则会吞掉角色品牌色。
2. **信息优先**：RTS 画布已经很暗，环境细节应低对比、低频率；任务状态使用更亮的语义色和不同轮廓，不能只靠换色。
3. **证据边界**：第二张是空态截图，不能据此声称看过当前建筑的实机效果，也不能证明新设计与建筑实机统一。实施后必须补一张含全部任务状态的真实运行截图再审。
4. 本单没有生成拼接 mockup；下文是可实施的像素规范，不冒充已经完成的美术验收。

## 2. 设计目标与不变量

- **隐喻**：编组任务（Mission）是有围栏的区域，角色任务（CharacterTask）是区域内一栋任务建筑；未归属任务进入现有“未归属任务”区域。
- **角色是前景，建筑是信息，地面是衬托**。地面明度和纹理对比低于建筑，建筑细节低于角色面部、衣服和状态标志。
- **形状 + 图标 + 颜色**三重编码；动画只是增强，不是状态的唯一载体。
- 48px 是角色命中盒与建筑占地边长，不等于 LPC 原图帧边长。不得把 64×64 角色帧误裁成 48×48。
- core 的任务状态是唯一真相。`MapBoard` 只做纯投影，`BuildingLayer` 只画投影，`GroundLayer` 不认识任务。
- 像素素材原生绘制，关闭平滑；不用非整数缩放把 1px 轮廓洗成灰边。

## 3. 尺寸、比例、锚点与像素规则

### 3.1 统一几何

| 对象 | 源图 / 图帧 | 世界占地或可见尺寸 | 锚点与规则 |
|---|---:|---:|---|
| LPC 角色 | 64×64 / 帧 | 48×48 命中盒；可视人物约 48px 高 | 沿用既有角色合成和脚点，不重切、不缩放源帧 |
| 任务建筑 | **64×80 / 态帧** | **48×48 占地**；含屋顶最高 80px | 容器位置仍是 `MapBuilding.(x,y)`，即占地中心 |
| 地基 / 脚手架 | 与建筑共用 64×80 | 地基 48×48；施工体约 40×56 | 所有态共用同一底线和占地，切态不跳位 |
| 地面瓦片 | **32×32** | 32×32 世界 px | 世界坐标 `floor(x/32), floor(y/32)`；64px 格网恰为 2×2 瓦片 |
| 区域九宫格模板 | 96×96，切边 32 | 适配现有区域矩形 | 角不缩放，边和中心平铺；末端裁剪而非压扁 |
| 围栏 | 直段 16×24，转角 16×24，门 32×24 | 沿 16px 围栏线；门净宽 32 | 底边中点分别为 `(8,24)`、`(8,24)`、`(16,24)` |
| 状态徽章 | 16×16 | 建筑右上角，含 1px 深外描边 | 轮廓在无色、灰度和 reduced-motion 下仍可分 |
| 灯光片 | 64×64 | 完工半径 32，施工半径 24 | 底部与建筑光源对齐；四级色带，不用实时模糊 |

建筑帧在既有容器内的放置定为：图片 `setOrigin(0.5, 0.5)`、局部 `setPosition(0, -16)`。因此图帧顶边为 `y-56`、底边为 `y+24`，48px 占地下缘与现有塔身底边一致；状态徽章中心为局部 `(24,-40)`。美术底线的帧内坐标是 `(32,80)`。选中框继续使用现有 `BUILDING_SIZE / 2 + 9`，即 66×66，不随屋顶加高而漂移。

现有 3200×2400 世界、7×5 区域格下，单格约 457.14×480，内缩 24 后区域约 409.14×432；4×3 建筑位次间距约 102.29×144。64×80 建筑帧在此间距内不会相互盖住。位置有小数时，业务坐标不变，仅显示坐标 `Math.round` 到整数世界像素。

### 3.2 像素纪律

- 所有轮廓以 1px 和 2px 为主；1px 用于材质交界，2px 只用于外轮廓、失败叉和焦点。
- 同材质每个面最多 3 阶明暗；不用照片纹理、抗锯齿笔刷或任意旋转像素图。
- 吊臂动画使用预制离散帧，不直接旋转一张 PNG；现有矢量兜底仍可旋转。
- 摄像机非整数 zoom 时启用 nearest；远景走第 10 节的 LOD，而不是把 16px 徽章缩成不可读的两三个像素。

## 4. 色板（hex）

### 4.1 既有语义色：只消费，不改义

| 用途 | hex | 使用约束 |
|---|---|---|
| 背景 `background` | `#0d1126` | 世界底色 |
| 格网 `grid` | `#1a2140` | 低亮度结构线 |
| 我方 / 主体 `unit` | `#4fc3f7` | 完工墙檐、焦点辅线；不大面积铺地 |
| 施工 `progress` | `#f0a020` | 施工灯、等待问号；不用于普通花草 |
| 完成 `success` | `#2ecc71` | 完工勾、窗灯；不用于普通草地高光 |
| 失败 `danger` | `#ff5470` | 失败叉与裂缝；不得装饰化 |
| 区域 `accent` | `#8a6bff` | 区域点亮和焦点；不作为围栏木色 |
| 中性灰 | `#94a3b8` | 地基、取消；已有 world 兜底色 |
| 浮字 | `#e8f1ff` | 区域名，配深底衬 |

事实源是 `src/core/theme/visual-spec.ts:47-55`，world 通过 `src/world/visual-spec.ts:42-58` 消费。上表不是另建运行时色表。

### 4.2 新增环境色：低饱和夜色材质

| 色阶 | 草地 | 土石 | 木材 | 墙 / 屋顶 |
|---|---|---|---|---|
| 阴影 | `#18332f` | `#1b2430` | `#3a2a25` | `#293747` / `#1f3d46` |
| 基色 | `#245044` | `#2b3442` | `#6b4a35` | `#52677a` / `#315e63` |
| 高光 | `#3a6b52` | `#435364` | `#a2764d` | `#8ea2b5` / `#4f8178` |
| 辅色 | — | 石块 `#566274`、石高光 `#8a99a8` | — | — |
| 地表深色 | — | `#111827` | — | — |

环境高光不得使用四种状态语义色的原值。角色的橙衣、发色和各品牌皮肤保持原样，不做全场夜色染色。

已用现有 `contrastRatio` 同式复算：在较亮的土石阴影 `#1b2430` 上，`unit / progress / success / danger / accent / 中性灰 / 浮字` 对比分别约为 **7.81 / 7.27 / 7.45 / 5.03 / 4.19 / 6.10 / 13.76 : 1**；最低者也超过非文本标志 3:1 的目标。该数值只证明所列纯色的对比，不替代最终像素截图评审；渐晕、透明叠加后仍须复测。

## 5. 任务建筑逐状态规范

| core 状态 | 建筑轮廓与材质 | 常驻可读标志 | 动效 / reduced-motion |
|---|---|---|---|
| `queued` → `foundation` | 48×48 碎石地基，四角 8×8 石墩，中央低矮木桩；内部留空，没有完整墙体 | 中性灰虚线方框 + 空白小牌，轮廓是“四个角”，与完工实心楼明显不同 | 无常驻动画；降级完全相同 |
| `running` → `building` | 40×56 未完工墙体，木脚手架、斜撑、顶部吊臂；一盏琥珀工作灯 | 琥珀三角锤形牌 + 不对称吊臂轮廓 | 吊臂 4 帧、250ms/帧；灯光仅两档、500ms 一切。降级为水平吊臂和常亮灯 |
| `awaiting_approval` → `building` | 保留未完工墙体，但吊臂停止、工作灯不闪，表示等待人而非继续施工 | 右上 16×16 琥珀八边形 **?** 牌，1px 深描边；不能只靠单位头顶问号 | 无循环动作；reduced-motion 外观相同。审批回 running 后只恢复表现动画 |
| `completed` → `done` | 40×56 实心青蓝墙身、完整屋顶、2×3 窗格；即使动画未播也一眼是完整建筑 | 屋顶绿色 **✓** 和常亮绿色窗框；勾不是等六窗亮完才出现 | 首次跳变可沿用六窗逐亮、200ms/窗；初次同步即完工和 reduced-motion 直接全亮 |
| `failed` → `foundation` | 地基一角塌陷，2px 绯红裂缝，残材向内倒；不使用完整楼轮廓 | 绯红 **X** + 断裂边，形状与取消不同 | 至多三团小烟，沿用 150ms tick / 1350ms 周期；reduced-motion 无烟但 X 和裂缝常驻 |
| `cancelled` → `foundation` | 未动工的完整地基石框，材料略降饱和；不画倒塌、不画红叉 | 中性灰圆形 **斜杠 ∅**，与失败 X 明确区分 | 无烟、无闪烁、无吊臂；reduced-motion 外观相同 |

状态优先级为 `failed / cancelled` 终态标记 > `awaiting_approval` 等待标记 > 三态本体 > 一次性演出 > 选中高亮。取消不是失败：现有 `failed: boolean` 把二者合并，仅能维持兼容，不能支撑本设计的分别表现；新增投影字段的理由见第 12 节。

## 6. 区域围栏、地块装饰与地面规则

### 6.1 区域与围栏

1. 区域底色保留现有 5% → 12% 的点亮口径，但色块之下增加低对比土石九宫格。区域是否点亮仍只读 `MapRegion.cleared`。
2. 围栏是区域归属，不代表完成。普通态用木色，点亮后仅门柱和角柱增加 `#8a6bff` 小灯；不把整圈围栏变成绿色。
3. 南边中央留 32px 门洞，门柱不挡角色脚点；门洞前保留 32px 宽无装饰通道。围栏不得穿过建筑 48×48 占地或依赖光路端点。
4. 未归属区域用中性灰矮桩和虚线地界，不使用点亮相框，避免把临时空地误读为正式编组任务。
5. 区域重叠时优先删装饰：先去掉长围栏、保留四角桩；仍重叠则只留区域底色、建筑和状态。不得为美观移动、隐藏或合并角色任务。

### 6.2 装饰

- 可选物：16×16 小草簇、碎石、木箱、短木牌；每区至多 8 个，空地外圈优先。
- 由 `hash(region.id, tileX, tileY)` 确定性选择，禁止每次 `sync` 随机跳动。
- 建筑中心周围 36px、门洞通道、单位脚点、依赖线和区域浮字后方均禁放高对比装饰。
- 装饰不承担任务状态；去掉全部装饰后，所有信息仍完整。

### 6.3 地面瓦片与九宫格

- 基础地表只需草地 4 变体、土石 2 变体、碎石 2 变体；每种都是 32×32，变体只改变少量像素，不做高频噪点。
- 大地表用一个重复 `TileSprite` 或静态缓存，不创建 7,500 个独立瓦片对象。64px 格网叠在瓦片上，透明度建议不超过 0.65。
- 区域模板为 96×96、九格各 32×32：四角原样；上边 / 下边 / 左边 / 右边按 32px 原生重复；中心用 32px 纹理平铺。目标边长不足一个完整瓦片时裁掉末端，禁止把末段缩成 7px 或 19px。
- 渲染矩形可把左上和右下分别对齐到 16px；这只是显示吸附，不回写 `MapRegion` 几何，也不改变建筑坐标。
- MVP 只用一种世界地表加区域覆盖，不引入复杂地形编辑器。后续若加草 / 土过渡，采用 N/E/S/W 四位邻接掩码的 16 块集合；仅当相邻两边同属一种地形时才显示内角，禁止用拉伸一张角块冒充自动接边。

## 7. 地图氛围、光照与可选昼夜

- 默认是“蓝黑夜色中的温暖工地”：地表低饱和，角色与状态保留亮度，施工琥珀灯和完工绿窗成为少量视觉锚点。
- 光源用预绘四阶像素色带，施工半径 24、完工半径 32，叠加透明度上限 0.12；不使用实时 blur、bloom 或逐像素光照 shader。
- 光晕只落在地表和墙面上，不覆盖状态徽章，不给角色整体换色。黑夜也不能把失败 X、等待 ?、取消 ∅ 降到不可读。
- 保留现有 19–24 点格网微暖彩蛋（`src/world/scenes/BattlefieldScene.ts:1617-1624`）。可选昼夜只改变地面 / 围栏材质，建议明度变化不超过 12%，不改变七色语义、角色皮肤、任务相位或镜头。
- 不做连续太阳动画、闪电、雨幕或全屏呼吸。`reduced-motion` 下昼夜直接切换；任何时候都不能用昼夜变化暗示任务进度。
- 现有渐晕位于建筑之上、单位之下。实施时把边缘最大 alpha 从 0.55 作为待评审上限而非必须保留值，验收截图若压暗状态则先降低至 0.35；角色始终在其上方。

## 8. 渲染层级与锚点秩序

| 内容 | depth / 次序 |
|---|---|
| 战场底板 | `-6`（现有） |
| 地面渐变 | `-5.5`（现有） |
| 地面瓦片 / 稀疏地表装饰 | `-5.4`（新增，静态） |
| 格网与四角刻度 | `-5`（现有） |
| 区域土石九宫格 | `-3.2`（新增，由区域渲染侧持有） |
| 区域点亮底色 | `-3`（现有） |
| 围栏与门柱 | `-2.75`（新增，静态几何变化时才重画） |
| 依赖光路线 | `-2.5`（现有） |
| 建筑、状态徽章、焦点框 | `-2`，容器内按本体 → 动画件 → 徽章 → 焦点排序 |
| 缺失审计环 | `-1.5`（现有） |
| 渐晕 | `-1`（现有；须做边缘状态可读性验收） |
| 云 | `-0.5`（现有，不新增穿过战场的环境粒子） |
| 角色 | `0`（现有） |
| 区域名 / 脚下脉冲 | `1`（现有） |
| 翻卡、旗子等世界特效 | `2`；任务浮标 `4~5`（现有） |

地面保持静态且不认识任务；区域九宫格和围栏知道 `MapRegion`，所以归入 `BuildingLayer` 的区域显示节点，而不是把任务数据塞进 `GroundLayer`。

## 9. 空态、长文本、多任务与缩放边界

### 9.1 空态与文本

- 0 Mission 且 0 CharacterTask：只画地表、格网、角标和既有 HUD 空态；**不生成展示用假区域、假建筑**。
- 有未归属任务但没有 Mission：仍使用现有 `FREE_REGION_ID`，以中性矮桩表现，不冒充已点亮街区。
- 区域名只在既有浮字 / 聚焦牌显示。世界内单行最大 144px，按实际字宽截断并加省略号，不按中英文字符数硬猜；完整标题留在 HUD 任务详情。
- 长文本不换行覆盖建筑，不进入瓦片，不创建第二份可编辑任务标题。浮字水平钳制在视口安全区；空标题沿用“未命名区域”。

### 9.2 多任务

- 每区 4 列，**12 栋以内**是当前无重叠设计容量；首屏三行继续纵向居中。
- **超过 12 栋不得隐藏、聚合或截断**。最小接入沿用 `MapBoard` 现有向下排布，区域装饰包围盒扩到最后一栋建筑下缘；若与邻区相交，按第 6.1 节删除围栏和装饰，保留全部建筑与状态，HUD 看板仍是完整入口。
- 35 个区域以内沿用中心向外槽位；第 36 个起沿用现有右下 32px 错位，不另造坐标真相。此情形可能发生视觉重叠，列为未决布局风险，不能声称已经解决。
- 大量同时完工时，状态立即全部可见；庆祝演出可排队或省略，不能反过来延迟 done 外观。

### 9.3 缩放 LOD

| zoom | 表现 |
|---|---|
| `>= 0.75` | 完整像素材质、围栏、装饰与动画 |
| `0.45 ~ 0.75` | 关闭地表小装饰和灯光动画，保留建筑轮廓及常驻状态徽章 |
| `< 0.45` | 建筑简化为占地轮廓 + 状态形状；徽章使用屏幕空间 16px 矢量兜底并跟随建筑投影位置，不缩放 16px PNG 到不可读 |

LOD 只由相机 zoom 派生，不写回任务或区域状态。切档时保留相同选中 id 与焦点位置。

## 10. 性能、动画预算与降级

### 10.1 静态与内存预算

- 地面、区域九宫格、围栏只在创建、区域几何变化或昼夜色阶变化时重画；`sync` 中状态不变不得重建。
- 可用一张 3200×2400 静态环境缓存：RGBA 解码为 30,720,000 bytes，约 **29.30MiB**。含环境图集后的新增 GPU 内存目标 **≤ 40MiB**；低内存模式不建全图缓存，退回现有底色 / 格网与简单区域矩形。
- 环境图集最多两张 512×512 和一张 256×256 灯光片，RGBA 解码合计约 **2.25MiB**；禁止把完整 LPC 上游包无选择地塞进环境图集。
- 地表不逐帧重建，不用 7,500 个 Tile Sprite；可见同图集建筑交由 Phaser 批处理。新增常态 draw call 目标 ≤ 12，超出时先削装饰与灯光，不削状态。

### 10.2 动画上限

| 动画 | 预算 |
|---|---|
| 施工吊臂 / 工作灯 | 全层共享一个 250ms 时钟；每栋只选帧，不各开 tween |
| 失败烟雾 | 沿用全层至多一个 150ms 时钟、每栋三团；只动画视口内最近 20 栋，其余显示静态失败帧 |
| 完工六窗 | 只在真实跳变播一次，200ms/窗；批量完工可共用调度时钟，终态立即可读 |
| 区域点亮 | 沿用一次性 1,000ms 过渡；多区域同时点亮不额外加粒子 |
| 焦点呼吸 | 全图仍只保留现有一个；reduced-motion 改静态框 |

离屏建筑不跑施工 / 烟雾动画，回到视口时按当前真实状态直接落帧。场景 `shutdown` 必须销毁共享时钟、一次性延时、缓存纹理和全部显示对象；不得靠场景重建侥幸回收。

### 10.3 reduced-motion 与渲染器降级

- 通过 `readReducedMotion` 每次读取组合根注入的布尔值（`src/world/motion.ts:21-37`），world 不直接访问 DOM。
- 开启后：吊臂静止、灯不闪、烟雾不播、六窗立即全亮、区域直接到 12%、区域名不漂移、焦点不呼吸、昼夜不渐变。
- 状态图标、完整 / 未完整轮廓和文本不随动画一起关闭。
- WebGL 不可用时使用现有 `Graphics` 地基 / 脚手架 / 塔身和新增矢量符号；渐变失效不能产生白带。图集加载失败同样回退矢量，不留透明建筑。

## 11. 可复用素材、许可原文与署名

### 11.1 使用门槛

本 worktree 未安装 `assets/spritesheets/`；只读核对了主检出生成的 `assets/spritesheets/ATTRIBUTION.md` 和上游页面。下表是**候选来源规范**，不是宣称这些环境 PNG 已在本单入包。实施前必须固定下载版本与文件摘要，按实际选用的每个文件复核包内 `CREDITS*.txt`，生成可随游戏发现的署名；若具体文件作者 / 许可与来源页总述不一致，以该文件的真实 credits 为准并停止使用不匹配项。

所有环境包均**不是 CC0**。本项目若做裁切、改色、拼合、九宫格切分或状态改造，衍生素材按下文选择的 CC-BY-SA 条款发布，保留全部作者、来源、许可和修改说明，不能改标为 CC0 或单纯 MIT。

### 11.2 环境素材清单

#### A. 地面草、土、石与接边 — `[LPC] Terrains`

- 来源：<https://opengameart.org/content/lpc-terrains>
- 作者原文：bluecarrot16、Lanea Zimmerman (Sharm)、Daniel Eddeland (Daneeklu)、Richard Kettering (Jetrel)、Zachariah Husiar (Zabin)、Hyptosis、Casper Nilsson、Buko Studios、Nushio、ZaPaper、billknye、William Thompson、caeles、Redshrike、Bertram、Rayane Félix (RayaneFLX)。
- 许可原文：来源页列出 `CC-BY-SA 4.0`、`CC-BY-SA 3.0`；署名通知另写明 `See CREDITS-terrain.txt. You MUST credit all authors with the information in this file, and you must link back to this page on OpenGameArt.`
- 本方案衍生选择：仅实际选用的地形按 `CC-BY-SA 3.0` 发布；完整复制包内 credits，并注明 Stratix 的裁切 / 改色 / 拼接。不能只署 bluecarrot16，也不能只链接 OGA 首页。

#### B. 围栏、短木牌、村庄装饰 — `[LPC] Medieval Village Decorations`

- 来源：<https://opengameart.org/content/lpc-medieval-village-decorations>
- 作者原文：bluecarrot16、Lanea Zimmerman (Sharm)、Reemax (Tuomo Untinen)、Xenodora、Johann C、Johannes Sjölund、Casper Nilsson、Daniel Cook、Rayane Félix (RayaneFLX)、Wolthera van Hövell tot Westerflier (TheraHedwig)、Hyptosis、mold、Zachariah Husiar (Zabin)、Clint Bellanger、Jetrel、Nemisys、Guido Bos、Curt、Bertram、Daniel Eddeland (daneeklu)。
- 许可原文：`License: CC-BY-SA 3.0+. See CREDITS-decorations-medieval.txt. All information in this file must be included.`
- 本方案衍生选择：`CC-BY-SA 3.0`；署名中逐项保留上述作者和包内文件信息，标注 “modified for Stratix: cropped, night-palette recolored, assembled into 16px fence segments”。预览图出现的其他素材不因出现在预览中就获得使用权。

#### C. 完工建筑墙体 / 屋顶组合参考 — `LPC Thatched-roof Cottage`

- 来源：<https://opengameart.org/content/lpc-thatched-roof-cottage>
- 作者与上游：bluecarrot16；基于 Lanea Zimmerman (AKA Sharm) 与 Daniel Armstrong (AKA HughSpectrum) 的 `LPC Base Assets`，以及 Casper Nilsson 的 `LPC art entry`。
- 许可原文：`"LPC Thatched-roof Cottage" by bluecarrot16. License: CC-BY-SA 3.0 / GPL 3.0+`；两个上游在原通知中均列 `CC-BY-SA 3.0 / GPL 3.0+`。
- 本方案衍生选择：美术衍生统一走 `CC-BY-SA 3.0`，署名 bluecarrot16、Lanea Zimmerman、Daniel Armstrong、Casper Nilsson，链接本项及两个上游，并注明改色、压缩为 64×80 态帧、添加任务徽章。不得把双重许可误写成“无署名”。

#### D. 可选施工墙件 — `[LPC] Walls`

- 来源：<https://opengameart.org/content/lpc-walls>
- 作者原文：bluecarrot16、Lanea Zimmerman (Sharm)、Daniel Armstrong (HughSpectrum)、William Thompson (William.Thompsonj)、Hyptosis、Zabin、Daniel Cook、Guido Bos、SpiderDave、Cougarmint、Stephen Challener (Redshrike)、Matthew Nash、Wolthera van Hövell tot Westerflier (TheraHedwig)、Reemax、bleutailfly、NaRNeRZz、Sir Spummington、Casper Nilsson、KnoblePersona。
- 许可原文：`CC-BY-SA 3.0. See CREDITS-walls.txt`。
- 本方案衍生选择：只有 C 不足以组成施工态时才选；逐文件复制 credits，衍生继续 `CC-BY-SA 3.0`。示例场景所含的 Floors、Windows & Doors 不自动纳入授权清单。

#### E. 可选屋顶件 — `[LPC] Roofs`

- 来源：<https://opengameart.org/content/lpc-roofs>
- 作者原文：bluecarrot16、Lanea Zimmerman (Sharm)、Michele Bucelli (Buch)、Casper Nilsson、Xenodora、keith karnage、NaRNeRZz、Talon (Talosaurus)。
- 许可原文：`CC-BY-SA 3.0/GPL v3+. See CREDITS-roofs.txt`。
- 本方案衍生选择：只有 C 不足时选用，美术衍生走 `CC-BY-SA 3.0`，保留包内全部相关信息、来源链接和修改说明。

### 11.3 原创件与既有角色

- 纯新绘的 `? / ✓ / X / ∅` 字形、四角地基和矢量兜底不包含第三方像素时，才可按根 `LICENSE` 的 `MIT License`、`Copyright (c) 2026 Stratix contributors` 处理；实际提交仍须写明真实绘制者。
- 一旦这些图形改自上述 LPC 素材，或与其形成衍生图集，就按相应 CC-BY-SA 义务处理，不能因“只改了几个像素”而转标 MIT / CC0。
- 既有角色继续由合成器逐层产出 credits。证据图中的 shadow 单项确实为 drjamgo@hotmail.com / `CC0`，但 body、hair、clothing 等另有作者和 `OGA-BY 3.0 / CC-BY-SA 3.0 / GPL 3.0` 等许可，所以整张三态角色图绝不能统称 CC0。
- 随包分发完整 `ATTRIBUTION.md` / `credits.json` 与实际环境素材 credits，并在游戏内 Credits 屏或可发现链接展示。建议每条文案采用“素材名 — 全部作者 — 所选许可 — 来源 URL — Stratix 修改说明”；本单不手改生成清单。

## 12. 最小工程接入（不新增第二份任务状态）

以下是后续实施点，本单没有改这些文件。

### 12.1 `MapBoard`：只扩充纯投影

- `src/world/objects/task-building.ts:84-97`：`MapBuilding` 保留 `state` 和兼容字段 `failed`，新增只读派生字段 `awaitingApproval: boolean` 与 `terminal: 'failed' | 'cancelled' | null`。
- `src/world/objects/task-building.ts:111-134`：三态映射保持 core 口径；直接从 `task.status` 计算 `awaitingApproval = task.status === 'awaiting_approval'` 和 `terminal`。不得新增 `WorldState` 字段、渲染侧任务状态机或持久化副本。
- `src/world/objects/task-building.ts:265-296`：继续只记录上次三态用于识别跳变；三态不是业务真相。等待 / 取消标志的变化由本次完整投影交给渲染层对账。
- `src/world/objects/task-building.ts:324-351`：位次仍由创建顺序和既有 4×3 布局计算，不为美观改任务顺序。超出 12 的边界按第 9.2 节处理。

### 12.2 `BuildingLayer`：替换皮，不替换数据流

- `src/world/objects/building-layer.ts:178-189`：唯一输入仍为 `MapSyncResult`；完成和区域点亮仍只消费本次跳变事件。
- `src/world/objects/building-layer.ts:336-370`：重画键除 `state / failed` 外加入 `awaitingApproval / terminal`，否则 running ↔ awaiting 或 failed ↔ cancelled 会漏更新。
- `src/world/objects/building-layer.ts:372-413`：容器与位置逻辑保留；本体可换成同图集 Sprite，动画件和徽章作为子节点。素材失败时沿用 Graphics 兜底。
- `src/world/objects/building-layer.ts:415-477`、`src/world/objects/building-layer.ts:556-605`：现有地基、脚手架、吊臂、塔身和六窗链就是矢量降级实现；不要另写第二套业务分支。awaiting 停吊臂，failed 才登记烟雾，cancelled 不登记。
- `src/world/objects/building-layer.ts:245-275`：区域节点扩展为“九宫格 + 底色 + 围栏”，只读 `MapRegion` 几何 / `cleared`。几何不变不重建静态纹理。
- `src/world/objects/building-layer.ts:204-239`：保留单一焦点；reduced-motion 时只取消呼吸 tween。
- 构造参数增加 `reducedMotion: () => boolean` 与素材源接口即可；不 import hud / app / vue。

### 12.3 `GroundLayer`、场景与主题

- `src/world/objects/ground-layer.ts:104-113`：在既有 surface 后、grid 前创建静态瓦片；`src/world/objects/ground-layer.ts:161-192` 格网仍只在暖度改变时重画。
- `src/world/objects/ground-layer.ts:130-137`：销毁时连同静态缓存、TileSprite 和图集引用一并清理。GroundLayer 不接收 missions / tasks。
- `src/world/scenes/BattlefieldScene.ts:396-466`：仍在原位置各建一个 GroundLayer / BuildingLayer；通过 registry 注入 reduced-motion 读口与素材源。
- `src/world/scenes/BattlefieldScene.ts:621-629`：保持 `mapBoard.sync(missions,tasks)` → `buildingLayer.sync(result)` 的唯一链路；依赖光路继续消费同一结果，不另开任务订阅。
- `src/world/scenes/BattlefieldScene.ts:1672-1691`：把新增资源纳入既有对称析构。
- `src/core/theme/visual-spec.ts:47-55`：七色语义不改。若实施环境色，在同一事实源增加独立环境材质色表，再由 `src/world/visual-spec.ts:42-58` 转数字色；不得在三个渲染文件各抄 hex。

### 12.4 推荐落地顺序

1. 先选定具体文件、固定版本 / 摘要、完成逐文件 credits；未完成不得导入环境 PNG。
2. 加纯投影字段与矢量 `? / ∅`，先补状态可读性，不改地面。
3. 接地面静态缓存和区域九宫格，确认几何不变时零重画。
4. 接建筑图集、共享动画时钟、矢量回退和 reduced-motion。
5. 最后用真实 WorldState 截图审全部状态、边缘渐晕、缩放、昼夜和多任务，不用导入成功或编译通过代替视觉验收。

## 13. 验收场景

1. 同屏放置 queued、running、awaiting、completed、failed、cancelled 各一栋；截掉颜色后仍能凭地基 / 施工体 / 完整楼和 `? / ✓ / X / ∅` 区分。
2. 首次进入即 completed 时直接全亮；只有本次跳变才播六窗，重复 sync 不重播。
3. running ↔ awaiting、failed ↔ cancelled 双向切换，图标、吊臂和烟雾都随真实状态更新。
4. 在地图四边和四角检查渐晕后的状态与角色；任一状态被压暗就先降渐晕，而不是加更刺眼的全屏光。
5. zoom 为 1、0.75、0.45、0.25 检查像素缝隙、徽章和焦点；低缩放下不读颜色也能读形状。
6. 分别验证正常动效、reduced-motion、WebGL、Canvas 回退和图集 404；任何降级都不丢状态。
7. 验证 0 任务、仅未归属任务、64 码点区域名、每区 12 / 13 栋、35 / 36 区域；不生成假数据、不隐藏溢出任务。
8. 连续平移 60 秒并多次切场景，确认无新增常驻时钟、无地面逐帧重建、缓存和纹理可销毁；记录实际 GPU 内存和 draw call 后再调整装饰预算。
9. 打开游戏内 Credits，逐条核对实际文件、全部作者、来源 URL、所选许可、修改说明；确认没有任何 LPC 衍生物被写成 CC0。

## 14. 未决风险

1. **实机视觉缺口**：指定 RTS 图是空态，尚未看到现有建筑与角色同屏。本方案必须经第 13 节真实截图复审，当前不能宣称视觉验收通过。
2. **素材尚未选文件**：来源页和许可已核对，但具体 PNG、包内逐文件 credits、版本摘要尚未落地；这是素材接入的硬阻断项，不可凭本报告直接发布。
3. **状态投影缺口**：现有布尔 `failed` 无法区分 failed / cancelled，现有三态也无法区分 running / awaiting；必须先做第 12.1 节纯投影扩展。
4. **容量风险**：每区超过 12 栋和全图超过 35 区域仍可能重叠。本方案只保证不隐藏、不改写任务并降级装饰，永久解法需要另做布局设计，不能偷偷用分页掩盖。
5. **非整数缩放**：nearest 不能消除所有非整数 zoom 的像素爬行；低 zoom 的屏幕空间徽章需要与焦点、点击命中做同屏测试。
6. **缓存成本**：全图静态缓存约 29.30MiB，实际 Phaser 纹理对齐可能增加占用；若超过 40MiB 预算，启用简单地面回退，而不是牺牲状态清晰度。
7. **许可组合**：不同包的原通知和逐文件 credits 都须保留；若最终混入了与 `CC-BY-SA 3.0` 不兼容的具体文件，应替换该文件并重新做视觉审查，不以工程方便放宽许可判断。
