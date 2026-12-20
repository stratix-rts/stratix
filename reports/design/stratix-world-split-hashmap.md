# 拆仓 hash 对照表（stratix-world 新仓 ← 主仓）

> 生成方式：新仓 `.git/filter-repo/commit-map`（filter-repo 权威产物，旧 SHA → 新 SHA）反查；
> 表体按新仓 `HEAD` 可达提交的时间正序排列。旧仓提交总数 = 被剪掉 + 被改写（映射成功）两段。

- 新仓 master 线提交总数：**634**（其中 filter-repo 改写 632 条 + 新仓脚手架新增 2 条）
- 旧仓 master 线提交总数：**3333**，其中 **2701** 条在按路径过滤后**不再有任何内容落在新仓**（filter-repo 剪除，映射值 `0000000…`）
- 文件级：**blob 逐字节相同**（707/707，见 `reports/design/stratix-world-split.md` §3）⇒ 内容零漂移，只有提交图被重写。

| # | 旧提交（主仓） | 新提交（stratix-world） | 主题 |
| ---: | --- | --- | --- |
| 1 | `a80e52f99660162a4928dbf3a44acb83636a060e` | `7555c39d5086f658276657cdc4c8dd0db8e1064d` | feat: 添加 assets 忽略，更新核心模块与适配器 |
| 2 | `e49877006d218479cb6a82961be013157380317d` | `420fe2b73944b828ff6448f6a28eeb9d20173897` | feat: 集成 Electron 桌面应用支持，新增角色创建器模块 |
| 3 | `cb8fa6b132835da9e8a6f1aa1ced4be62712baaf` | `cf4fba4ca62c53c72ca9848fa53ed2a397ba4ade` | refactor: 设计系统迁移与组件重构 |
| 4 | `59cc23f24dfb126623309c116e2884a698ffd7e1` | `611bee912d2b93630aa04af708ee60a37c1ab7d4` | feat: 添加项目聊天功能 |
| 5 | `e875a3d0f7ccf1c52f2e09391da65ac33f87276a` | `c8315236035be49ba61c464fc812cbae7b499265` | feat: 添加SQLite数据库支持 |
| 6 | `e666d3d87825ad461c2c85cc9e110376a8193406` | `605172d84a68e034bf3c0ff2a834fe5d64eaf5e4` | fix: agent chat message delivery and websocket connection |
| 7 | `24331ea72fb686a1ab9528fe0fa1b6d07b1fd868` | `b93eddb145d7afea606e44f9d7ce53f9390d6c64` | feat: 统一 Provider 配置管理，支持自定义 provider 和 API Key 加密存储 |
| 8 | `4fb12eec6a04696d4fbac3028666c8bc74a00a20` | `b84d1c3e9e9957685b940cfed07e64958b78c8a8` | feat: Agent Platform 重构 - LangChain + LangGraph + SWD 集成 |
| 9 | `bab92fb7c35ae07183c450996c0d3839d33d66ac` | `051aa9772ffb29f1b0324b968fb091c357c8cf1f` | feat: 完善测试基础设施 + Agent Platform 重构 |
| 10 | `f59ceebfaebdb202c8fab977917d2e980c6c8f28` | `3d79114f63514be4473330234e5f0e05520c1a4e` | fix(electron): 完善 Electron IPC 链路 — texture、dialog、openclaw、tailscale |
| 11 | `262893cf007bb047465a78f45277bc76de244016` | `a1b22101e82d0093fccd5a217ace9d205785307c` | fix: 完善 dataStore/electron 配置及 Agent 配置面板逻辑 |
| 12 | `9cf4da1f213be4e483b9a4c9f08e33b82f43931d` | `d67134c7fd00292f03f9188a845ca696bca5a34f` | fix: 修复 OpenClaw 连接凭证及 Electron 构建路径问题 |
| 13 | `f02a9ac7fb477d227ba929b2ba89ad5205dfb341` | `0e5192e9e97e67c0c682aea8ced63d184742e3c8` | fix: 修复角色创建器 OpenClaw 连接测试 API 路径和凭证问题 |
| 14 | `eaf87238cb7d2bc03426cce3c6bdc8d52a25234b` | `bd2a1c3b17e8ce558a035f467590967ff157378b` | style: add import sorting eslint rule with auto-fix |
| 15 | `9e8c9dafa6307bd381fbf2fc3d3fc2222a28e3c9` | `9f56c5b00085f56b31280d5952ffb6857ecbed9f` | review(batch-7): fix Electron API key base64 encoding/decoding corruption |
| 16 | `ff1d4d274b0e8fb64a497eb83e4809e94cd6edaa` | `732638f620f437d92b6606861b0e50c73bcfd459` | review(batch-7): fix texture:upload returning hardcoded fake dimensions |
| 17 | `d1d4178203e9224fc8ac4c69beaf188d21ee9cb1` | `e777e4fd7a61b05915d127a471e5d4a0fb15e0ae` | review(batch-7): fix preload onEvent to use ipcRenderer.off instead of removeListener |
| 18 | `cef83554b078a71acc7c694dea5dff806f40d94a` | `5bfc65f08d5161c5d4d9e6ca012979e05a1acb54` | fix(apikey): correct base64 encoding for encrypted key storage |
| 19 | `a68123e51ba3c3507c87e5bf498d71bea4181aaa` | `60ad8866e0a78332b0235d10a6624f3edaac7b97` | feat(system-zone): add Sandbox executor with git worktree isolation |
| 20 | `f41a39a6745d5a41ceb74958ba1f3bc4cd3e1d27` | `8e03d064bdd5baee4f4ffc9a4f2dac3846049a82` | feat: System Zone 控制台前端 (Phase A-C) |
| 21 | `ca9c3d4e6364a9ece0ebcde94e8b57ec27472334` | `508f38fcb4d5dd8f78712b1b6bcbbfc9207567db` | fix: add systemZone type to ElectronAPI interface |
| 22 | `8656e3245037ce0caa219c46aab441ffe276b6a8` | `c6ef9a94974a1759de0c460f0f79c0f7e9ce889b` | fix(sz): R6 修复测试 — ProjectScanner regex 优先级 + ESLint mock 格式 + 超时优化 |
| 23 | `6f8dba75ddc1994f0a0b14376de85c10b32823cc` | `7d74d5415a7a41a3689d1813d3bd63d1e5cbb121` | feat(e2e): 重构 Playwright 测试基础设施 |
| 24 | `06a3e9f9c1c8b90b10c3dfca2506bd69603dac7e` | `e566e740dc2b7144894ff20bfd371b99379b57b4` | refactor(e2e): 增强 reporter 配置 — JSON 输出 |
| 25 | `853cb50913fcb542279d57ed28dc91f9d81290d1` | `031f03304b9d583f71ba48a1ac490066f17e8256` | fix(rts): 纹理路径改为 public/rts-textures/ 以便打包 |
| 26 | `7d76218b833057999cd0fa64a74e4ee94965870e` | `2b015037376ee7c391ef6c91c59da7e38c804a60` | fix(texture-gen): 使用 PNG.sync.write 替代异步 pipe 确保部署前文件写完 |
| 27 | `ce17d705f841397aff208d81fea835bda55e0db2` | `80b2c53d55f1ade0d1d9faf14234532dbfbba64b` | chore: checkpoint — character-creator v3/v4, systemzone refactor, tooling |
| 28 | `841c69187df405be33a5d10af4b2835d8f4ace03` | `f3aa5b3b85cb017f3af731611d30f51ebc5c1117` | fix(electron): fix P0/P1 issues from review - Remove legacy commented gateway service code |
| 29 | `c7c5af03fa70f820992c79df851c680f57f6ddb9` | `9cce9b360eadd5870af0edd20b7194d0d6ca817c` | fix(scripts): fix P1 issues from review - fix-electron-require.js: add JSDoc types for wal |
| 30 | `b66452e43ac9c341b84984342295c65adf9f0557` | `42b58fb8c392e4316330678e35cf0413bcf159c1` | fix(config): fix P0/P1 issues from review - vite.config.ts: merge duplicate build objects  |
| 31 | `d4e5933a472e670a976efbd52818f71d59ac8f3b` | `c5f5ed6f029dfa820afc6b8c092596e92bf3de98` | fix(electron): fix P0/P1 issues from review |
| 32 | `e542503698e80983d90fce72b4eb2488aedd5609` | `741e90d0cb5d71e6210530571e5fdb0773c69faf` | fix(types): resolve TS errors in electron and SoundService |
| 33 | `b15b127c1c62029b36ab17fead92a4d18c7a7382` | `ff2fd52cc858badf9cacd04247a1910ce8b42f7f` | feat: remove stratix-systemzone module |
| 34 | `fd97330dd890cc2138977ce3f1fb381b8b1146da` | `a5f1a8b57150a756dd15ac0bf2bb0d5e604b0ae4` | fix(build): resolve Electron production build issues |
| 35 | `2087bd88173a2baa180aae18b9b1667c085a5fd2` | `e2aeb42881d2db24474bef518bbc1314bb5f84ce` | perf(frontend): Ralph 第3轮 - Store动态导入、Vite手动拆分markdown-vendor、类型导入优化 |
| 36 | `d5ea254345a6aba8ca70948dc9c0a534af61eaa6` | `e949cb937e8cbbeffdc63dfe8d41c5c1e1c2c7c5` | fix(assets): 将 rts-textures 复制到 assets 目录并更新生成工具路径 |
| 37 | `5f68e61a2fd01cdc13a1513ce7107deccebd2018` | `f8aedb104374d9a5c7732465d6bd7936b42bc9c6` | refactor(agent-platform): code review and optimization |
| 38 | `ca5cbb0a33dae70120bfeba442236dc1c2c69d25` | `26a221425f19ba78583f06bfa827abf4ac1f2862` | fix(vite): correct WS proxy port from 3011 to 7525 to match Gateway StatusSync |
| 39 | `f199e8ff3a497e511870eed7e243d93efe83ee43` | `acbc0d86d9bf113aeaf099dc251d14c59b495178` | fix(electron): initialize DataStoreService on startup and guard backup on quit |
| 40 | `722917586d451fcc083038036884589f0021b93e` | `8c33fef102efa232af5b0c687df30cf0176f048d` | feat(textures): replace code-generated ground textures with pixel_tiles_pack |
| 41 | `55ef1d11ceef969cc87e5b8a6692cf4628907cf6` | `ddd0f33860c62e21038dbc22e1814de4b93ba5c9` | feat(textures): replace grass_tuft, tree, flower with real sprite assets |
| 42 | `8e99b224b8e96e1d1f78a0476e74792cd4b89de8` | `bfb26459ebaa1f64f7a5ca240269675db51fd8a3` | fix(textures): re-split tree sprites with connected component detection |
| 43 | `b873af17ae1ef52527e4ad3c852672d61dc038e0` | `47eed4a61786d0855d2b9656668907f935fe6c7a` | fix(electron): gracefully handle better-sqlite3 native module unavailability |
| 44 | `79feea3a096db87efec95e465ea4590da2e384f1` | `368c81686e9b0e1b9d63720888a0e4be5b15871f` | refactor(database): replace better-sqlite3 with sql.js (WebAssembly) |
| 45 | `aecd4599f418c50cb2bb4b2652495c946b5b512a` | `82064e91a9548d62766a9b69b7a09141e6e0544c` | fix(textures): use public/rts-textures/ as source of truth |
| 46 | `0444896559d4d5203c30d11ae2013193810000d7` | `a28d84744846f12fbcd33bb83231f12ba5f94627` | feat(ground): replace tileSprite with Phaser Tilemap for ground rendering |
| 47 | `001c0a65f88340dbfa041df3166c44116b89e9de` | `7cf1d2a71eec4d3b3930bada5bde2c41d15abb75` | fix(ground): reduce tile density with patch-based placement |
| 48 | `617d37f60d2c5b60bbaf10b431bac96abc1e5cac` | `77d0efc9201bf13a45c19a4191358d79325e21ae` | v3(task_004): world Phaser 战场骨架 |
| 49 | `491cd91aa483053f8fd95f663a8dfe7cd00c6817` | `ff4e775559e919ff91e6b9683fba5c656178d401` | v3(task_005): hud WebComponents 壳 |
| 50 | `773bdd3fec8d3b0d28bace244aac788671f20c29` | `723a1ee662125d63a9a011dadf1a936e313ca489` | v3(task_006): HelloLoop 联调验收通过 |
| 51 | `c4b60611edab699ab1c0388e1c7c121d0c76560a` | `6eddc393ca0f602fd0e0c21548aa60d649a353ee` | v3(task_008): command-panel 命令面板（worker 超时被杀后补提交，typecheck+60 测试全绿） |
| 52 | `d767fe31e92fcb5ed14521d68975a3509966fa8d` | `f8466d5e0095939f72b53fc9eda68dc26dd2a287` | v3(task_009): agent-panel 侧栏 |
| 53 | `3c9ce3e92c9c31e93f7c023353cedc83be8a7fff` | `84fe7164b7be1b5c2c3565ca5ecd0ca040946828` | v3(task_010): mission-confirm 编组指派确认 |
| 54 | `f664188b6f27837733cb2489b8f548f220bcd05d` | `773bbac9df1f09561165635ac14767adb0247212` | v3(task_011): log-drawer 统一日志 |
| 55 | `6e0bd20ed79e57b3d898bb3e926a93c939a9b11b` | `a42ce62c664a4c69b18d1e228b81362668c9f668` | v3(task_012): chat-drawer 聊天抽屉 |
| 56 | `ad6285b986288392a46fce7fcbc16d441b771293` | `dde152f23e2bd45891e3ca1dbaf5e7a769a7aadc` | v3(task_013): settings 设置屏 |
| 57 | `6b635d58193948eba4c61263ef9217c0b864c40c` | `cc5c0aa09e596f122b5258e3839e6cccaaf3e157` | v3(task_014): status-screen 状态屏 |
| 58 | `501d6f1ff5f3e097526f934a54c2c92cde134b14` | `f454421c87225e925c8d1116892043100acaa7cb` | v3(task_015): character-screen 角色屏 |
| 59 | `50e1f4cfff4e45ac8e4333fb386ada6b772531ff` | `0a3ca8b6c58a3e7b15029fa4b48576e7093c383e` | v3(task_019): 屏幕导航与挂载补全（worker 超时被杀后补提交，typecheck+533 测试全绿） |
| 60 | `7f74188f5eed350300a0214cb1e168f3b64935a3` | `3de2c8be1a3e33fb58b73d31374fe77d0b100354` | v3(task_016): Electron 主入口切换 |
| 61 | `a9498aee0f0ec2d1005dec876e7b79c4789a85d4` | `fa4d72a5cc3fede9520c429953b53543202da371` | v3(task_017): legacy 删除与死代码清理 |
| 62 | `96accfbf3b026c7015c9217f5c506a09226e1f1b` | `4cb4817f23c0262aeb70e565103e4dee29d25bfc` | v3(task_018): 全量验收与文档补齐 |
| 63 | `d060178ecd9d89cc670b4bf9d5a2691d5a553f86` | `204fae4a6bde8527e9daa231bafb0c674a362bde` | v3(fix): 空战场可视化——网格参照物 + 空状态提示（0 单位时可见，接入即隐藏） |
| 64 | `a9c338eaaed399d7489afa6d38f4062a84f47cf7` | `20e5b6be0e3f186c1a4f3e260a6043589d6385d8` | v3(task_020): HUD RTS 悬浮布局 |
| 65 | `7679166c202cf58a75441b8ddca1538fe6ddf4ec` | `93b1df5daabcfee0b4dc95c5a33b62211bf77ea0` | v3(fix): 拖拽平移改屏幕空间增量，消除测量反馈环导致的战场抖动 |
| 66 | `4b642799b5e3288195280ab08a673767465212cb` | `19705d4ecaf623876bf299cd4b9f9544b09bd9ec` | v3(task_022): agent 检测器 |
| 67 | `74f3b8d45d0069f533d7c1b6fb505766e86506e0` | `45aaeb8f3baf721013f234cba252c286cc497a7c` | v3(task_024): 皮肤库扩展 |
| 68 | `bd16f815eaf0b2d4f207d645c1eb21994bd282ed` | `57558c6edd8bd69c0cfd0e8baed8a753d1590599` | v3(task_025): 首启向导屏 |
| 69 | `5a978d0880cca8a5ddb72c7adb30f02ebe31a4ce` | `4026a3d88684b919fea31f4dd6922fc3767b9006` | v3(task_026): 首启触发+联调 |
| 70 | `7aa1a18f9e53cf0bf3e67707cf93632f99710863` | `f31b3a841180475ced98da4aa4d5a03f3d3211fb` | v3(task_027): LPC 合成器复活 |
| 71 | `930a4ed2dbd8cde85b3a06fc437c2d95b8bbab14` | `8cf9cc6d24994ee69a186dc4574198182742a9db` | v3(task_028): 向导canvas预览+部件选择 |
| 72 | `929b741061d0afdd0880496cf9860b9c4fcc1dd1` | `80fe33d5e080a39a2e1618643b0b0501a4ba79c5` | v3(task_029): 战场合成形象+验收 |
| 73 | `e6f33da9112cc3cf428b52c16d828053d0e22282` | `7158e4c4c4432e6b0570ab7121ff46c8be2fb847` | v3(task_030): 规则化随机器+itemId精度 |
| 74 | `eee148c9e3c2e59a9654194ba1225afbb224e280` | `dd6b471649d91264e6152ea97674f6a7c92cc939` | v3(task_031): 品牌agent默认形象库 |
| 75 | `1259af990cc178c1774661051ae246cba4227121` | `755b335f0d72b73a1dec6fc0ca0f16f350ddc916` | v3(task_032): 向导每agent独立形象 |
| 76 | `485913a1c4b57968f5bba66cb62173b9f113c02d` | `d4175d26faa68aef98777a0a33a0f0095b60734d` | v3(task_033): 角色档案+站位持久化 |
| 77 | `c0d44a2af8ac34c5a1843ef3fdf39a9a3e32c4fd` | `fc8c007413a21dbae40ea87e1e73b8de951da0d7` | v3(task_034): chat-drawer抽屉UI |
| 78 | `48d0194d199be23057a906e25901bb81115a7fd5` | `bea98cd449bce79a987403e3c2a8abdf6d7ae8a2` | v3(task_035): 对话回路接线 |
| 79 | `b94e03de9947c06b19500de4ade9765bc87370ba` | `ad18d76697164f7b4d505ab89d36e4e742683818` | v3(task_036): 会话历史落库 |
| 80 | `30c80d70f2eba86d61d73333d60036dea6393b73` | `81e9dc673b62f907dcb527b4e6c3432160ca64dd` | v3(task_037): 任务派发命令与队列 |
| 81 | `a41c2860814fc20ea8b34967a38e1b5263dc036b` | `8ed4928b791d3bd7db39660a905c0231360713dc` | v3(task_038): 战场工作表现+派发表单 |
| 82 | `efdca67f6b73f7dd16916fe631d1860fe1e58420` | `2dd2999710e05a8436aa519b3f7223a34efa122e` | v3(task_039): 结果回流+exp事件 |
| 83 | `35db3209759508570cb70cf541a7e46d7653a285` | `bf42e138fdcc8ec6e090f7294ba729bd310132d4` | v3(task_040): 养成曲线 |
| 84 | `bd62234510231c581a6ae3ea547c8e7b9d3103a4` | `71174c0019fdae4360c0f15f1b6dba9834a4a19d` | v3(task_041): 外观解锁接线 |
| 85 | `0139e3d14e5da956ff7988745909fffd5bfada7e` | `77ec97a63422babb7c73b450aa28eb36a427e837` | v3(task_043): 人设生成2.0结构化+预设库 |
| 86 | `a24de4bdc70fd01b33cf10d82728476738ff1194` | `0156de2f221ad34ddecb2bcd7d282718c48b37cf` | v3(task_044): 向导逐个配置化 |
| 87 | `f015a928ebe280f1d151553e168412274f6d85b4` | `8bf4b5af1f880a44923cde705655477f0aa3852b` | v3(task_045): RTS选中圈+右击移动 |
| 88 | `ef8ef94a255ba5891379aaca251f1e5fd06ab76e` | `c0135392bf6f07b0214b7510419c5dc3ad336601` | v3(task_046): 任务实时输出流 |
| 89 | `6e1b26b40bb741954617eb16ca38f14c23fcbff9` | `25bde80e67e2bfc6e1ff698392554eaaf852b923` | v3(task_047): 任务队列管理 |
| 90 | `4a0250afbf6525f9c8e8c9b2c97ef1329753fab3` | `5ffe455ebf4c7c159ea79d4cd36684242936197e` | v3(task_048): 任务成果物解析 |
| 91 | `4d083dff1653c7f50267c921392721a1cde8526f` | `bb58883d9df76cad57cd90386ad591a1d36e6100` | v3(task_049): 任务审批门 |
| 92 | `b772c959ea03732afc1615d37fcd71070f3e601d` | `a0397d4632ec8bd29acbf432c9509e346217c7eb` | v3(task_50): 派发智能推荐 |
| 93 | `6e69c93d7d4becb34b85e44e45741199c3dd9547` | `61442ca6a528e56e983df33bb071b29bbb6bf386` | v3(task_51): 多agent流水线 |
| 94 | `f8beb3beb27a59acfbe9be319a21f9990fcf3dd7` | `a8d0c80d91a0e0a8668a51279866e020167274f0` | v3(task_52): agent互聊 |
| 95 | `f6349592ddb5837cf3bea849a10568edb8a49dd6` | `7a7d6312ab0274a5fd8a259a43d72e80022e7e44` | v3(task_53): 上下文注入中间件 |
| 96 | `e07b6c0377befe2b8060b3b79f6b161192799374` | `dacc7fad3661802ab502bf8793a226409bcedd1b` | v3(task_54): agent健康监测 |
| 97 | `f963e88a9e6624915a49accf361eb10f653e5508` | `f0471e028d6d14cf8deec5c410cffcff75e18695` | v3(task_56): 自定义agent注册 |
| 98 | `3805fa1cccde3b2f6fbff1f6c61ad775fb1fa7f0` | `b4972722f0b651e330bffa3cdb80d9880a94f1d3` | v3(task_57): 小地图 |
| 99 | `7ed6ec2565f2ba156f6447c1c3d395f33580b980` | `195e0957505821c0901cd0b441a8e42872215c43` | v3(task_58): 快捷键系统 |
| 100 | `a9237b8bb907bc3ae2357f4e3a328bbe80d841af` | `540d2635117d047139f96b0e3893ed1cca02ebc6` | v3(task_59): 角色编辑中心 |
| 101 | `70e0bd7d9bf6397daa9811997709990cfbec8351` | `ca878729578bfb5c45e48b94209cb909735d8516` | v3(task_60): 音效反馈系统 |
| 102 | `c7fa6e74f89567206d17efc2545ae83d23d1fcb3` | `a423728dbbfe76d329a570fff0dc862ee0568c63` | v3(task_61): 角色成长看板 |
| 103 | `9494fac960ac6dd290546f7665ef818bb673c847` | `03babe64340841367a4f3b4bab91b038f0194c27` | v3(task_62): 单位表现打磨 |
| 104 | `cb0398d75c6fff94e5dd7d1e96863a22fd1b0060` | `2567a19054992dc0ab850a87a6d1bcd227d850b9` | v3(task_64): 界面视觉打磨 |
| 105 | `6087747e65b569792bb004941c90ca6c90b8ed1a` | `f46036a618074164f04ed12bbcbfd6556bb33410` | v3(task_066): camera.moved 事件接地 |
| 106 | `c82341f1ea5a0ec76bdf308eff2984ba14949479` | `cdfefd7b869dc0b693d95f6afa4c6c7514a87eaf` | v3(task_068): shortcut-help 关闭时释放焦点修复 aria-hidden 告警 |
| 107 | `b36075058f9f8662d938a0a0a01081980ba54fb8` | `3c2082773ad6e4cb76ba6d249a0ad3a62481d99b` | v3(task_069): :host:not 改参数形式修复浮层藏不掉 |
| 108 | `79636e2eb8b273f10c6ff96f740829acd0726e42` | `876ca6eaf6ca1b6685dc6c5663cdbb317e37a534` | v3(task_070): 修复 electron 构建宽松模式收窄断裂 |
| 109 | `e9abe89aa8b73fbc8563af3b4a05169a706e34ae` | `64734d32d5e87bfe82472388dfc36f1776a080f8` | v3(task_071): chatHistoryApi 适配 preload 方法名错配 |
| 110 | `52f0540b8e15cbf4da8d9959409e84e40875c559` | `2ed86cedfd37321404b5dd2ccac4c30e050bdd16` | v3(task_072): 拆除旧聊天抽屉并统一角色聊天入口 |
| 111 | `e963bc5ff83ec37256cd823f39778f741476453b` | `db6ba0060a478d12a41a4f8ca1bf2211090d9e09` | v3(task_073): 失败轮部分输出与错误事件落库 |
| 112 | `dfab5f2777188cca5d4daf6bfcb6e0638380d839` | `27a954d1004488ba31eb79bbb919416be2bc5ac7` | v3(task_074): 聊天历史游标分页与抽屉到顶加载 |
| 113 | `f43b19efdb2ce8bfe1aadf3780f5a0850e3d88b4` | `5ae1893b106c0d5ccf5d761202b7f5d9b456ba84` | v3(task_076): 打通 task 终态回报 mission 闭环 |
| 114 | `2e8301e3caaddef807faa97237db601ce7f4bc33` | `d05091faa220c532f978c94109a9e4ab10e1a90a` | feat(mission): 依赖自动解锁+HUD结构化展示（方案B·2/3） |
| 115 | `7d9af1566824823270433ac3a5986235ca901109` | `c91723fcf97da6c45860a03127bcd3515467acb1` | service-split(a3): 存储归一——SQLite service 独占写+读API |
| 116 | `7bfb9985a68eeba3a29cb1b3c6826c2908c47444` | `244bfd6a66b3cddbff2650ac94bc94fe1db0a09f` | service-split(a4): gateway 接线 service——MCP 同进程见真状态 |
| 117 | `f4d3ac5fe91e2dc2c856c51c359ca8e699abe72a` | `54e3323749bde03cdb178c5110d3c62b3ce6a15d` | service-split(b3): Electron remote store——CoreStore 远程实现 |
| 118 | `f2211e6917c600120f330adf7a0e71cd20350f0e` | `c7d283b225722a2dc379bb91ab6722f76e302693` | service-split(c1): e2e 服务常驻剧本——不开 Electron agent 照常干活 |
| 119 | `0bf8a9d211df3ac1a7c442a1e2b863fa6706ae59` | `e9527bf0f9990f81f984dfe2344663569ebdcf25` | service-split(c2): 拓扑定稿——OpenClaw 式架构文档+旧路径退役标记 |
| 120 | `c80aa1cb87f1f25607d6761e64b3ba88cc538ad5` | `dca121cbda91d0528db1af757a544830bd2b6196` | Merge refactor/game-v3: v3.1——游戏化重构收官 + 前后端分离(service-split) |
| 121 | `062aabae870ab6f990f4d8054f331d4e25a86085` | `209adafefb8b80b37514e0ec88c513a3fdc90b22` | feat(cli-transport): dsh adapter——DeepSeek Harness 第四种 CLI worker |
| 122 | `31b4d9dd98c5377991066720524d4c5ba10cab08` | `db130e965e384468af4df9b817bcf1959d4c26ed` | fix(chat): 互聊超时三连修——CLI 代理注入+超时可配+网络兜底指引 |
| 123 | `015f2d25622853084ae1f17beb88c4d74349211f` | `68a3106f00debab9c70ea403a542be581a50f881` | feat(storage): sessions+session_events 两表+DAO+persister+读 API（v3.2a S2） |
| 124 | `2db46b055c4d0d50af95059180b0b2359f3d4bcc` | `3ce22bd550e08e3815a5d80bfd0c304d132472c6` | feat(service): SessionManager 接线组合根+五 kind LITE 接线（v3.2a S3） |
| 125 | `e81b3280d3ac4c0510bdc2ce6ce2b68ace665fd5` | `83aa60c5a5c89a484588157913e1b5f0b8a4e604` | feat(chat): 互聊接入会话域——轮次/中断落事件（v3.2a S4） |
| 126 | `de97686e019386ae3f65726fb3ba67f4a8c97889` | `102351bbcf48418f4ec898c17bc4b3535547f04a` | feat(hud): 会话面板——列表/筛选/中断/历史抽屉（v3.2a S5） |
| 127 | `a14eed0e4ffcc87ec0dc68f32512e9d1ad1a2d00` | `183ce0bee56b59d22a1f7e192e5d5ebd1e7d2e89` | v3(099): bundle 后追加 electron require 修复遍历 |
| 128 | `c9204009dda587e32513b676491fb0d7d647fe55` | `627930a178ae2ff536b03e08165018fb3f916eec` | v3(105): task_run 全量事件化——task-session-recorder + 生命周期事件 + cap（worker 被 SIGTERM 于 commit 前， |
| 129 | `1377800eb5134866d3e52f80fd06cbabe79a0c5a` | `cd133401e4f445a6f14e0fa0b8b2ea96ef20aa07` | v3(101): resume 全栈——互聊续跑+HUD+MCP |
| 130 | `bcce6fb1fede7b3b314072916ef23e6ad8e6aa48` | `e2eef59456ea3546bcbbe65d9172b6fe2c397a7a` | v3(102): fork 全栈——HUD 分叉入口+MCP session_fork（worker 429 中断于收尾，调度者机械修复 2 处陈旧工具清单断言后代补） |
| 131 | `350568563d2510df0323f45f83cdda1f2d80650f` | `d84b2f09997aed37e9bea8abb0a9c4a4b5a5b121` | v3(104): LLM auto-title——TitleProvider 端口+规则默认+LLM 回退 |
| 132 | `f41e02e22eff5ef40095dd318067b126ce998b13` | `ab182de7e8facc10031eb805849f14abf9bce5f9` | v3(107): @session 引用——解析+注入+留痕 |
| 133 | `173f12a7c53093777457f7bb7271db7d7117c428` | `6cd418ceb1dca49aeec179352c4b084c774302e0` | v3(106): 长会话压缩——阈值折叠+读取路由 |
| 134 | `28a4854a9483b94d4089237fdee0b08335e757b5` | `7975a7900a214022d27727b6e42cf759a2bc8143` | Merge refactor/game-v3: v3.2——会话域全链（2a 域模型+HUD 面板 / 2b resume·fork·事件化·压缩·@引用·auto-title） |
| 135 | `5c92087de6beacc3d1153b961270eb7791ebd4c6` | `aa7b1d0391862a5fd059f88654dce2e0738c2e7c` | v3.3(110): 视觉基建——visual-spec 唯一事实源 + 双端同步 + 演示模式开关骨架 |
| 136 | `08d1388ad7e0d36314cd9da00e4b64657487182b` | `09701d268c0281fd5c68f5793bf05c20a95ce8b3` | v3.3(075): 单位动画八态（待机/工作/卡住/完成/摸鱼/选中/hover/点击）+ dev 逐态验收页 |
| 137 | `e0a9d143336b37ef8e56a19ce65da7ff25c00aad` | `6833f2f1f13c2ecb13815defaa7466e9d62cce78` | v3.3(078): 地图地面与任务建筑——格网/扫描光带/四角刻度/渐晕 + 建筑三态 + 区域点亮 |
| 138 | `05cb8f55a065479d4fdafa4744d49d5ee9768f62` | `5c4480e830b8b7c06f4a8a514f688d0d49ec6895` | v3.3(080): 事件跑马灯+里程碑大字——左下 5 条分级滚动（图标+短句+相对时间）+ 每 10 个完成中央金色大字与镜头小震 |
| 139 | `978bd8f6ba1f3a66d65ce6e68b851988c87e9cdb` | `1777fafcf7c1993c04f9ac54f5b8537dcb22e8c5` | v3.3(077): 点击与指令特效——框选霓虹+松手闪烁+40ms波浪弹环 / 指令流动虚线渐变800ms淡出+目标双重涟漪+「收到」气泡事件 / 任务认领3D翻卡 / 任务完成 |
| 140 | `093cdc2e9530eebfc419ed043d4e50c84b6f0eea` | `dffe6f06b298ef82231e1ed8a32408a534e95faf` | v3.3(076): 气泡说话系统——离线模板句库+圆角黑底气泡（尾巴锚点 Back.Out 250ms 入场/上浮10px淡出 300ms 出场/存活4s）+ 同屏≤3与同单位5 |
| 141 | `4fa18d94ae73a86ec9eb397876a18a1455649ffc` | `e119b428e84739345310208261febefd18d3e83d` | v3.3(079): 摄像机与小地图——拖拽平移+滚轮缩放0.6-1.6x+边界橡皮筋回弹 / 双击单位跟随(再双击解除)+ESC回全景 / 小地图200x120px岛屿轮廓+状态 |
| 142 | `4209506c10031bfe757df121437226eedb8ceed9` | `3b6e038d915d69d3b3f031861c7d0f6b2c92e120` | v3.3(081): 导演模式——hud顶栏🎬导演开关(总线camera.director两段式)/三优先级镜头(报错>完成>开工,同级取最新)600ms缓动到点zoom1.2x |
| 143 | `07994d015ec45fa047ff0452e83235c61f5b4225` | `e56a89989688f35a33c25b15bc9279c0669aacb5` | v3.3(082): 当日回放——底栏时间轴scrubber(热力条=单位密度)拖动重演全天task_run事件(单位出现/干活/插旗/跑马灯重演,气泡频率减半) + ▶60秒看完 |
| 144 | `f6ed379ac216be41a29fbc0f6b02c85dae87cb9e` | `b306432e9bb1d36dcb2d7e34ab9b0d42e98608fe` | v3.3(083): 声音包——WebAudio 代码合成五音(选中880Hz哔80ms/派活240Hz方波60ms/完成C5→E5上行双音/报错180Hz低鸣300ms轻微失谐/ |
| 145 | `3c695ebf39b6f0e87e7b1c6887d5b5de30cdaa2a` | `41cdc14a622263cdd156f8ea3e03545b58b3899b` | v3.3(084): e2e 演示收口——fake 模式全流程剧本(A/B/C 三段 44 条演示断言)+ 修 3 处 e2e 卡点 + 修 1 处产品缺陷(回放时间戳角标被主屏重 |
| 146 | `0b4f1e09dc0cd6ca5570e72875c1cf96538716ed` | `7ca746c0b551ac40124fb0cace3b9b71533d01ab` | v3.3(087): 声音包升级——真实音源替换WebAudio合成(public/sfx/ 五个Freesound CC0 mp3: select/dispatch/comple |
| 147 | `b336ae0c36dc1197c6125968b7c118333a79d48b` | `9b0456b5662e05a467c03eb36d5dafff994414d6` | v3.3(086): 层级修复——扫描光带与报错红光晕从 world 可缩放层迁到 HUD 屏幕空间 |
| 148 | `c2ee5c412bbe323c76e7155e6c64f7b451ed7031` | `b8b591becffbd862c3c6cc55e99b6728bd451815` | v3.4(096): HUD 信息三层级系统——core 契约 + CSS 变量驱动对比度切换 + 演示三档开关 |
| 149 | `2f096500266e49870f2fd1e1aa33726b90382b5c` | `a76902a03a70b02e13413a61d19d79a14da17c30` | v3.4(089): 顶栏瘦身——19 元素降 7（品牌+态势胶囊+徽标+🔊/🎬/▶+⋯）+ 状态文本删除 |
| 150 | `93697a5e020359490ed02f0746bd42e069313762` | `72bf66592ca54c1fcb0b43b12706459907133f72` | v3.4(089): 顶栏瘦身收尾——main-screen import/order 修正（4 处既有顺序错位 + 新增度量导入归位），lint 零错 |
| 151 | `e5acf338a460e0bea29578c8e33f49a92ba5330a` | `d34c400f863b1053fd63333b40d1991363781112` | v3.4(091): Z2 事件轨升级——宽≤260px + 默认2条「展开N条」+ hover详情(不跳布局) + 点击发 focus.unit |
| 152 | `140949e69678a978a5e9921a78d58769c3686a04` | `cc53829bcea9d41034f3b1d058e7cd55e8bce792` | v3.4(090): HUD Z4 控制岛——底栏重构为贴底居中内容自适应浮岛(高60px封顶100px/宽min(56%,屏宽-2×316px))，命令面板 strip 变体 1 |
| 153 | `e42451cb3f245cec4ba4bcceb1a4879e99402e75` | `9cfb5b57c20a88452204b9316a5b11a91b7be16f` | v3.4(092): Z2b 单位联动(world 侧)——被点单位霓虹描边高亮(呼吸,持续到失焦/再次点击) + 事件轨→中屏的屏幕空间引导弧线(800ms 淡入,随镜头实时跟随 |
| 154 | `7e8979913812fceecbffb39c696da00b830f625e` | `60d9d89d1f406fc71b4f89a3ec34104ad79fa07b` | v3.4(093): Z3/Z5 边角件——小地图 hover 提亮+间距规则化 / 回放时间戳角标迁左上 inset 56px 仅回放态（代补 commit：worker 完成后 |
| 155 | `24f18173ab66a513163bbe2b89d2affee3ca5755` | `937a1f2dda64f7176c63a8b5db9c824016174180` | v3.4(094): Z6 沉浸层接线——三类演出自动接管 L3（里程碑大字 / ▶60秒重演 / 导演取景框） |
| 156 | `473b8025f28609f33a499687ae26730a74581bed` | `99b4b56ebbf53b96be685e1b07630590600e2d5a` | v3.4(095): 收口——40 项功能对照逐项断言 + 四角碰撞成对零重叠矩阵 + §4 实施状态列 + DEMO-PLAN §13 |
| 157 | `87e94e3cf6289ec5ce22cee2dd29632bd2529895` | `a2c8ed34425a68a64b4e76effd85d06091776c9f` | v3.4-fix(097): 点击体检逮出主屏重写宿主抹掉覆盖层——「不少按钮没反应」的真因 |
| 158 | `ea29b95d8b025cd4f5763ffb9fd93aeb82bdc969` | `79f835b22f08d2bfd5b16bf201a41001bd9ba275` | v3.5(098): 小地图固定展开——解除一切折叠/收起路径，hover 提亮与 MAP 角标保留、点击跳转不回归 |
| 159 | `ea3c4dc9af62ce33089390879618f5eb85b7197a` | `13c62d49dabfa878f768ba627cfb0570b9c1919d` | v3.5(099): 遮挡规则 R1/R2/R4——全屏弹窗降对比禁点复用 096 L1 通道、ESC+遮罩双关闭，侧滑抽屉只压暗对侧 |
| 160 | `ab725e2117b45f3520a0ea6ddebd59f04e8efd2d` | `8145774ceb76eaa2c8bec694fdb5a1fe07a8cf04` | v3.6(112): 新建任务对话框接通 |
| 161 | `568a90841969b108df3246e9c6b8a9eb21b891e5` | `14608544a0d0e629c9d7fe9b59c1e7fbbc68bed6` | v3.6(114): 网关连接全局横幅+失败文案人话化 |
| 162 | `1db8ad03b3d126f84f0187ed32309bff1244d38d` | `9cac0d91d43f6c62c1e725749ad58c30620abef1` | v3.6(115): 皮肤系统接通 theme.set+双token切换+持久化（代补 commit：worker 超时前已 completed 未提交，theme 相关 49 测 |
| 163 | `c3414df701897ee1f8a44039cb57f84454fe4a7c` | `1e0f44fe4265fdff41f1cfe41608d5b20cde1696` | v3.6(113): 命令行命令注册表五命令+未匹配引导 |
| 164 | `9b0bc3c7f4878d5cef00d49ae2100041bc14e6e8` | `6a1d5e8df6b3578458cf97778e79f8340f3068a6` | v3.6(117): 演示模式/导演镜头状态指示 |
| 165 | `ffad99770696ffc2b0df80a7e107dd20758694f2` | `a573c31af41cd332ca00d43df2ccbc989b5cae21` | v3.6(121): SVG 图标系统替换 emoji+微交互基线 |
| 166 | `5037a9593d1177fe9f07ea3ab29726731fe30b08` | `648c9b93ec3ef8727ece10949fcebb0d98057001` | v3.6(116): 设置页控件修复——偏好开关/音量/重置确认/假按钮 |
| 167 | `d5a298c9b5f6844ae8cace3f18c903d08534c34b` | `96284c5b076a556fd8ab11f27d5db1111556a92f` | v3.6(122): 根路由直达+标题去版本号+术语人话化 |
| 168 | `d906855b3db0ffffd1dbc2e62a6e31f277a0a3fb` | `1eed2b82557583414c0a428d5678231790110a16` | v3.6(122): 补齐渲染层注释里的 task 号清理（DOM 内不留开发注记） |
| 169 | `1d34d16e230ddd0d7bbe1935371095cc0a570cfc` | `df1072526080ee9c0e4604559c76e67d98d4926c` | v3.6(122): 入口页与 electron 控制台文案里的 task 号清理 |
| 170 | `175a1100bd052be7df66150a9df51ae762e7dca3` | `bf599300b4d78fb0d87263f9c00f42a80e6e9bd1` | v3.6(122): 皮肤样式表头注记里的 task 号清理（样式表会注入 DOM） |
| 171 | `6e13dc29a49f1f39d4a4950f367a704fb18db6b7` | `1b8205076a117ef4234dca0ed623907e5704d0d0` | v3.6(122): 设置页与命令用法提示里的架构词改成人话 |
| 172 | `390c1c27d681acd7136eb8cd9e687dc331c8d251` | `61c6de669c85fcc14a5f4fc631fd46cf4f71f8e0` | v3.6(122): dev 页标题去版本号 |
| 173 | `4fb6c3cb76d9a58868285dc6b701670ec3da31e5` | `0b33eab7fea4628ae2716aedccbff5fc0c060e92` | v3.6(122): 根路由直达+标题+术语清理（二试） |
| 174 | `4f3a8a7fcc3d3f98c48c9baf3c534f9ee19597c0` | `ac02b61f88530635f478df80fca0d65c47817480` | v3.6(124): 命令行空格键修复+help反馈 |
| 175 | `50515f6f09f74497a4e924ee7c716d704b80cdce` | `2b61a0c671710bbaa166bf4ef3494af6452809e8` | v3.7(128): 像素皮肤真像素化——字体/硬边/图标变体/步进微交互 |
| 176 | `4dc2cf208801819475f3873ad37f0130c9f2ac19` | `4f1875a5198209454c8346f23127bcdf0f38ffe0` | v3.7(127): 连接状态三级化——在线/降级/离线语义统一 |
| 177 | `85a6ed75d90bde3ff49def5472001ba1125fbdbf` | `e112f7fa2961411784231543a6e54da889ca9add` | v3.7(130): 音效单键收敛+契约死字段处置 |
| 178 | `0b118cb415e32a10ca6fa2909038f0980a2ab181` | `26987047b2f09a7975ff2df02214693b9cbd8986` | v3.8(134): Fusion Pixel 商免字体内嵌+像素皮肤真实命中 |
| 179 | `9f904e8554304a2c045e858379d92bd863dfd3a7` | `46ecef2c5b23173b5ec7506d891275ea66b8df0e` | v3.8(135): 图标真像素路径+组件像素细节 |
| 180 | `996a600397d4dd60acf7f3f999004e9b9dd918a1` | `a9a453ab13986ab6c0c5cc98bd3a9a3340329a87` | v3.8(137): 字阶间距token系统+顶栏减密度 |
| 181 | `f6d1002e8452f202e776422e86c11316ed4b7d8e` | `0df9c39f4736dee5bb615de8aa4b4e19f493ba96` | v3.8(136): 空状态设计——战场待部署仪式感+面板空态统一 |
| 182 | `c8265373e41d0ffcb0a9b8b041060375d8d5d1a7` | `691ce5e8645db53ee85870354eec20840073ffc7` | v3.8(138): 动效token系统+签名瞬间 |
| 183 | `c419ac0f2baf3d120d2d6c405ef3beb67953f571` | `aa459825246c60c30ca26847eeca84493c8009ab` | v3.8(138): 像素皮动效走 steps() 重帧感（皮肤语言差异） |
| 184 | `ddb2f03f33998dc26929d86d4733af5e92b0f0e5` | `5e9cf9b0846436a3e12a3a1be54ad2024e706f67` | v3.8(138): 动效 import 顺序修正（lint import/order） |
| 185 | `fc58498a1af55bad5de75fb510ca20b5381a02cd` | `8b265ef156ddb35b5cdc4d9ac5f4c0322ee509f0` | v3.8(139): onboarding三步引导+声音图标回归+开发者口径清零 |
| 186 | `5dfd3c86aabe926c2cf0f46e78d57f3f96e19b01` | `50d8702bd20c9405a21002ffa1d745375baa6e7e` | v3.8(140): 角色上场——形象合成+入场走位 |
| 187 | `e3fd5d782003400b3549e645d99ca5fae66ce009` | `8349f308387466d2c0a5552b07435ebad16bf465` | v3.8(141): 任务生命周期驱动八态动画 |
| 188 | `d5c7a6c0cf42225c7a10b45678a772678f4beac8` | `fbad3854899b27adbc579afdb0e75b813497d242` | v3.9(144): 输入面重造——多行composer+IME安全+历史导航 |
| 189 | `a0c635565e618b4378d1ca2e1c10c8630c3e2717` | `54f733e6488f619dc1fd2c62b71cd4c5fa146c2f` | v3.9(145): markdown管线——GFM渲染+消毒+内容字号体系 |
| 190 | `903b82ffef5ac0b58273eb0b14386f115b997489` | `cf28227ef71286f720330bda914f81a9f8cd1c52` | v3.9(146): 浮层堆叠登记制度+重叠根治 |
| 191 | `b8c42e34aa92dbc59eefc8c8dcfe4230dfbcd05a` | `5a6fa2efc06011cdb9a22f6c172d247d7e684dd7` | v3.9(147): motion token全量收编+假adapter类型债清偿 |
| 192 | `95ea7229579affb6dc66234a496809e48cbeda32` | `f967eccceed3df2ad45e77706a5e41245d3c37ce` | v3.9(148): 派发最后一公里——死按钮治理+阅读面亮灯 |
| 193 | `4c3ddbbfd2678311376544108a06a05562a91b69` | `d13c01a26b503cf72e2703b277f128abe0c6126e` | v3.9(149): 阅读列重构——消息分野/时间线/滚动记忆 |
| 194 | `4ef237bde6dd0b209574b4ecada8d207a2910f2f` | `cbbfdd6875291309360e1e19aacece40b7a1a262` | v3.9(150): ⌘K命令面板——全应用键盘可达（代补commit：worker记账后超时阵亡，staged工作已验证tsc+jest 18/18绿） |
| 195 | `a98a2e91e3ad3dfcc83f798c9b4ac1e71b21fa9b` | `16aefc39f0b897a69188574de6f5d707c3b0963a` | v3.9(151): pipeline.start断流回归修复——归因是孤儿未提交改动，夹具与产品各补一刀 |
| 196 | `27f85109f1d10c5e1123c4ec1d9da4e63858931d` | `8df52f182118c02992fa784acb3b35b2aaca1cf7` | v3.9(152): onboarding浮层退场修复 |
| 197 | `0112d705c16f29220750052a930626b795ddf07b` | `58060c13a85cd0787d803430d78f088c14b33162` | v3.10(153): world-sync默认连本地网关+断连降级（代补commit：worker记账后超时阵亡，已验证tsc零错+1559/1559绿） |
| 198 | `89336c8849459bf502366550a060418197fd1711` | `9ce5ef852b6e2272047a49df7c99048f5befbdfe` | v3.10(154): 添加agent一级入口+底部双框合一 |
| 199 | `0672c846aabeeddd007a085ee4201123a76dabde` | `30cf8cb78b71c7b585c56c03109b47c4932e2c6a` | v3.3(155): 输入语义定稿——提示词默认+/命令+标题后置生成 |
| 200 | `dc922a9cfa4316e449d87a07b10c4c3490ec9d7e` | `3aee7f095aeb51f2069c521ac62946b24bfd6201` | v3.3(156): 远程模式世界事件转发通道——修复画布交互全哑 |
| 201 | `fd7f8c29a1a383df148b09e69f782e595211ecdd` | `333e54ad017350ff55301447d476c8d63917a6ae` | v3.3(161): pixelfx一期——sheet管线+首批FX触点 |
| 202 | `25bee44cc8925f11bc40055aff7a6e289fcf93e9` | `9c04af8b41bfa2347c8f558eb25af722756c8ed1` | v3.3(162): pixelfx二期评审——代码路由PoC |
| 203 | `f15fbf0574f7448f0b3a5e85c7610a3f374963d6` | `259c0d65ee803c3d9c666c2a27cfc1ea305d1845` | v3.3(177/M1-03): project.enter纯裁决——失败拒绝状态不变 |
| 204 | `8d3063f7c77c91253ef9aec1ef2689b10eb929b6` | `3f59ffe3df53007ec534098482a99acf7e6d1c4f` | v3.3(178/M1-04): project.exit——先归档后卸载 |
| 205 | `d81e43f69b9c23275af24848ebee7f20aedc4c0b` | `91d96647a860288b90e143fc26338c20576a21fe` | v3.3(182/M1-08): MapBoard.reset——表现态板对称析构 |
| 206 | `d383972dc08fdffcf2e0429ea37942cf49c6b730` | `06fa1b5d46a472919c95121774612ef2a61baf5d` | v3.3(183/M1-09): 场景四板显式清理——跨副本零残留 |
| 207 | `0f9a9928805a61e3d6b98d1399ecf5c4bc1d21af` | `d96bc6485b255f6d2ec69c199681308963071c8e` | v3.3(184/M1-10): bridge按instanceId过滤 |
| 208 | `0cf2127265138484e53d690ec28b59c8b843b1f5` | `19fb7a8d636d52f3eb5a6ca44c605f95b43a88b0` | v3.3(185/M1-11): 站位种子键分区+一次性迁移 |
| 209 | `56705898752e4fd7fe3572fbdfabdbe53f8b734d` | `edb6ba1405fcc06d8b9938bd2ce1878ac92e1a14` | v3.3(186/M1-12): LobbyScene+场景表——互斥常驻分明 |
| 210 | `74e710084e556fbe8b779f117b4a15f1969c4821` | `85870b3f5d19ec3f5ba4b2dcac439187612b282a` | v3.3(187/M1-13): 进副本仪式两拍可跳过 |
| 211 | `3066e8dbee2370afc2980ee32097b425f9275120` | `1fa493baa09ecc71269f649f02047864ca9844e1` | v3.3(188/M1-14): HUD大厅——卡片网格+沙盒卡+空态出口 |
| 212 | `f64559b8fcd047ea855774ee7c460fc839c4da40` | `d6275ef1808b665da0552f32a0f61b4f90fda3e4` | v3.3(189/M1-15): world-sync不动+回归验证 |
| 213 | `a7dd8d82c5a9ba895b438188d8e17daf0b3bedb4` | `756022e2bc2d58d7bf23aec9c91169fdada3da0f` | v3.3(190/M1-16): M1端到端验收——切副本零残留 |
| 214 | `19d424cc2c039111a794a5fafa546431ba8fc17b` | `a57ca73e7402d484f48336dfd117d7e836a3936d` | v3.3(191/AP-01): pixelfx vendor进仓 |
| 215 | `22cabfac90a0dc7bb56f207df60acd4414765bae` | `7ebae1668a35628b02bcc8207ad4b61cf9e161fc` | v3.3(192/AP-02): 发布期烘焙钩子——皮肤变体+确定性 |
| 216 | `d4dd92f10cbe81b869b7f9fffc6ce0892a3091b0` | `c3f3ef80733213ed80018cf710907233c5af6836` | v3.3(193/AP-03): 双路由像素一致性测试 |
| 217 | `84c357f58284804352c4e7bc39b3ee542a2df29e` | `928b3da3adeb35dbef37986598cde0dd5949ca84` | v3.3(194/AP-04): CodeFxLayer生产接线——静默回落+护栏 |
| 218 | `64de09e004029c6768630c2d9015698cfa1aedbf` | `465ecc60078e5cb5ac181a87b02588472578605f` | v3.3(195/CP-01): 角色烘焙管线——导入换肤触发+版本缓存键 |
| 219 | `d4558de49b363ef5540e800d54b436a13baeda95` | `78eeec5ffc2a9b0437e1eae9af968cabe975cacc` | v3.3(196/CP-02): 静默降级——失败回落直合成+内部日志 |
| 220 | `142b8d31800cbb2484c7f5f2df0c814a89c1e3cc` | `72aacab61fa67bddb69a6a3d46c871f7b03476e2` | v3.3(197/CP-03): 角色烘焙夹具回归+修眼睛层模板bug |
| 221 | `25eef04a9d598790017f9f393b6f7738f966c995` | `b755257d4bebd3b003842ec77ca6e02cab7bdc58` | v3.3(198/M2-01): 六表加instance_id列+沙盒COALESCE语义 |
| 222 | `630b786cab1b6ca8103097c867b040c9f7ad91d7` | `22a1bef09972c94989d1a6bc11f6003413890cdf` | v3.3(199/M2-02): role_id列+复合唯一索引+映射表 |
| 223 | `96f13fefedc0938a33335e9e3c8be7c27d8d1994` | `d02d38d3c8f9edbb844e81eed880c2eae3d73d50` | v3.3(200/M2-03): session_external_refs联合键表 |
| 224 | `b0b40f068e2f5fdb09ac7183db0a96fcf6dc9898` | `609c42097575662a04f89f915059ae1dfeba9df5` | v3.3(209/CP-04): 烘焙缺件分级——合法缺失不阻断 |
| 225 | `ef7d53b6025452874a323fdf72e92b254dad2f28` | `96501aec2640b5a9b3c3c4538056e745741b2114` | v3.3(204/M2-07): managers按instance过滤+依赖判定隔离 |
| 226 | `8bf2c61ab6278c5cc809db9e3b147bb714b92b63` | `2e01683fae944bb0ce24130f55dc40d277d060b1` | v3.3(205/M2-08): 容量上限三池+滚动归档 |
| 227 | `202e0319719ca63017e4baced97364c639b44d74` | `556f87af922eb38eb8d3e3a38220a8a85b0fcc1a` | v3.3(206/M2-09): orchestration统一instance维度 |
| 228 | `134066f6277b5014aec507e222046a2fc40c1752` | `23821bf8ad0805ac6a25d5f6f7aaf0d7e849d568` | v3.3(210/M2-11): unit_positions写侧补instance_id |
| 229 | `de27df5ebd76c31ec900b423b9a0ce690a29bc63` | `255132e698bf22207828c4a4c1e77a9d90f79462` | v3.3(213/M2-12): 大厅空卡根因修复+回归 |
| 230 | `e32d2d6e53df2a049c93eff9a607e9fd976648f9` | `2299ec7dcdf6129192719bba490eba86337de417` | v3.3(211/AP-05): dev态fx清单接通 |
| 231 | `de7fef067fa97c1f63357a9520bbb198b5e4ccc4` | `62645abec53113c4b547194b01bddc7b0c3e4338` | v3.3(216/IX-02): world-sync下行事件通道——右键移动闭环 |
| 232 | `625f6a4cef476254011ce585d0f44fc9bef3c7ff` | `bf9fe424ff7f3ee014e96b8d44ceb0420a7a8d24` | v3.3(214/IX-03): 单击选中双击聊天框 |
| 233 | `7188945657fc87b80f3d6b71e4296d11ffb382a6` | `ee69032ebcd6ea038fca93dbe6db608aa37befab` | v3.3(217/IX-04): ESC收权+焦点让路 |
| 234 | `79c817ea5bccd0978e6866a95d21edce84d97d1d` | `a209bd68dd1cd88fdb95d0871df0a5ef85644ab6` | v3.3(218/IX-05): unit.focus死命令清理 |
| 235 | `1d513b473ce5f973402936d4a7484bb1ebab43a6` | `645efb9ad88ef51e3683f719e937fb7eb994137c` | v3.3(219/IX-06): 气泡话术层——事件随机池+状态气泡 |
| 236 | `c90a09860bd176c703a2df6682954a65e4289601` | `5dfda5e57d82f00ca313696811f1ef82b62f9bfa` | v3.3(220/IX-07): 交互矩阵回归套件收口 |
| 237 | `617385106b33d6ae876c89cb844606ea12a74ac6` | `26c06f2042b7c0bfb9e0f391834f5517bd5ec431` | v3.3(223/QA-03): lint分诊清零（import/order 机械修复批） |
| 238 | `5a083c27b00ea5d6fd928f88975ed97f0d426508` | `880f81b09c7aca76e6b839965285c09c2d3bcc53` | v3.3(223/QA-03): 死代码整治+lint豁免账本 |
| 239 | `3ea56e241d775919c9635e9c3935f9980744aea1` | `a64ed0062050498872c8dbe4b4a50eae083d89d8` | v3.3(224/QA-04): 契约注释完备+docs同步+目录归整 |
| 240 | `728907f917a858a12e3946690779499215039e19` | `e1942d8392144d48c1c4a08748035ad60c06e0e4` | v3.3(225/QA-05): 命名整治落地——roleId契约+语义统一+口径改名 |
| 241 | `f3ef853dd5e712d5a1dd5a458f0cfda4cee963ab` | `4486c04f21d8e03b02e9842446f241c2ba627b27` | v3.3(226/CC-01): 新建角色入口统一+角色中心CTA |
| 242 | `3f848798bb9211560dc8b06f72f61d41e5681de3` | `0f0215727e0e5d702ed1d003b57d406bcc05521c` | v3.3(227/CC-02): 向导状态机——人设禁用带原因+默认模板+扫描空态三动作+归属条 |
| 243 | `efd6a7e198d37201b8e7b3f7b6293c9fdcb9c8a1` | `4d6093c380cd060311adf73f245b3355837e3235` | v3.3(228/CC-03): 新建角色V1-V12回归套件 |
| 244 | `717c314c99ab7f9f6e736f38445e7f12049030d3` | `1b34d1b60bca964beec2856a740da7c960f1fbee` | feat: improve open-source startup experience |
| 245 | `5a47abb09e6deead8f62145281249e7e431c4f40` | `de76f23c4860e523d325049f0b4a779abd520cac` | feat(A4收尾/task_158): service 侧 chat 落库接线——写归 service，读回同一真相源 |
| 246 | `3958b9b2373bf031151e18def5dfc54e6469efe8` | `c990b97397a4eca2670c41072e40fc4ae5cd03b5` | feat(B轨收尾/task_159_01): exp/task 读侧切 service API——写归 service、读也归 service |
| 247 | `645a0cb4c30b037d02b3cd5050921f0fa2cc9516` | `28620eeaefc0534e7507bce2f72bf5c7fde6c59d` | fix(B轨收尾/task_160): 流水线站任务标记(pipeline_id)写口改指 service 写 API |
| 248 | `4017d67dcd965a5c67d38705d341cfbc1a8185fb` | `a31b9ce55fad2ecf3314ca6cd2b77aa8f7fde6a1` | Merge pull request #5 from stratix-rts/feat/task-instance-id-service-write |
| 249 | `bdacaed314dc932d61890f9827169f7ac6a8569c` | `c947587f0f5327af4e6a2fad06439fac002d1917` | feat(hud): 按渐进式披露重设计角色档案屏 |
| 250 | `7546f617bb54dc48142c22c92fe3600878d55c42` | `cfc3a7448bba2e89ca56da108a0d852cbd2b2890` | feat(hud): progressively disclose main-screen panels |
| 251 | `7a977a1056ad0423a1d9184778f84adabd3d8c5e` | `65fa4a918b8a171518759a5ef21701215ac973c6` | Merge branch 'feat/character-screen-pd' into merge/ui-pd |
| 252 | `a30fddcbd32bca475071326fe3df48b015787351` | `f25aa5b3dbe5b3b31db8915e0c9f83b254ac600f` | feat(hud): 主屏会话面板默认展开（owner 评审意见） |
| 253 | `6f886150cfb1049a3bfcec63881c99a700118703` | `47bb3fd8ecda7fb731e585ba17df3d4b2311368f` | Merge branch 'feat/main-screen-pd' into merge/ui-pd |
| 254 | `92f316827f6fa3bb67a25084f7fdf6ce233da030` | `a5b8753e04b25c0ee03fc5d7a355a9848fa51040` | feat: add Atlas global map V0 |
| 255 | `7ca99ce42f6385ba15810d506bafcab63f2f8e49` | `99c62188c9111fc4b580929fa2f749aea795988b` | merge: UI 渐进式披露 + Atlas 全局地图（解 main-screen 冲突，保留面板收敛并接入返回全局） |
| 256 | `45e06aab64a0ac9a1e4a053e27210dea76698b28` | `32d7011e71bd996b8aa2fa1a3103f14921164ecf` | feat(hud): enforce Atlas render budget |
| 257 | `fd86506f99e3b615e3795f60b9a1599645aa3366` | `ae4cb6851f8497e12f52007c89e8de50256083be` | feat(atlas): support agent project moves |
| 258 | `7a79dc6842ebb3969f6a0d824617884079b2d8bc` | `bb6c1f0109211fdc490a10d979ec933ffba5f15a` | feat(atlas): add global copilot routing and summaries |
| 259 | `17a2f4cb33a5192ab4730750ba5681250d74a9fe` | `3531c2f5cac69571c48bc086ddd50abf198243b5` | Merge pull request #18 from stratix-rts/feat/atlas-copilot |
| 260 | `9e4a73b29786799ea6f7a0338b4ea418a30c8b63` | `5211dcef77fa13344a93bdb881a2e65ea62c8af8` | Merge pull request #17 from stratix-rts/feat/atlas-scene |
| 261 | `cfddc61c0ce74a8748c2df52904cc01a3f463601` | `8d2208b165717322d97de06af73687eea7feb7a2` | Merge pull request #16 from stratix-rts/feat/integration-pipeline |
| 262 | `3bb5983329536a47664dd20d535289205ab007fe` | `30eadc11b9b2380771c690a3aebb6d240a4e7e18` | Merge branch 'merge/atlas-preview' into feat/ui-progressive-disclosure |
| 263 | `eb279752bea499993809ad895e92dc46deb2f0ac` | `c007d8ced887d06415e7f10ea645b0175e4b5c4e` | feat(hud): 主屏与角色屏渐进式披露 + 会话默认展开，同步过期断言 |
| 264 | `c9c390da1aea5eea015f36bb6014456e631cfd49` | `0a8c26b99bcfa95852fd5830e2761c588e4d893d` | Merge pull request #20 from stratix-rts/feat/ui-progressive-disclosure |
| 265 | `f004e097891b8f7819ba88338cb9634ad8e0cea5` | `bc0d6cf4c8dae343b78b35b8a0f2f44de11c5ad2` | test: remove environment-dependent fixed failures |
| 266 | `0e5ba9e453455fbba134feaea4f803e2aee88a9f` | `fedcba662325b290b88351cd7f861e058550ff11` | Merge pull request #21 from stratix-rts/feat/test-hygiene |
| 267 | `87328a0d975c73d335b008ef558e4fbe40bc15aa` | `a4252fed51c0a4cebeecc4ae946f03798be0c0cb` | refactor(hud): extract main screen style and layout |
| 268 | `06b3427ce150b791ac1e9edca9c775115b5ea336` | `7c69aa3e229d4e06195e5ccf13a5f5cc21cb3777` | refactor(hud): isolate main screen panel mounting |
| 269 | `41ca03fe3f6673c85e1be5a0a0dca7dcf6148bc4` | `60c60335f7614003984ab6edf7f8100cb55eb52a` | refactor(hud): extract main screen event bridge |
| 270 | `418214234f4b98326af451d4683a8f170f8c0cb3` | `4400ff0416e67b19e25e10f669c42dfc946505f9` | refactor(hud): extract character screen chrome |
| 271 | `6ab555574f271af3c80d16e3f89296573d9a8fde` | `ef0776a0a9a62a7beab5d3ef3ddbe1adfd5677e8` | refactor(hud): extract character screen templates |
| 272 | `c12516cef2937c659882a1d3cb9fff0b0c993545` | `4c033b2d7e44daba79a1d07900f1ce8ac2ec1b7d` | refactor(hud): isolate character experience observer |
| 273 | `de99a3e0d4eda2c5ddbf82ec29f8f803297089c8` | `6e0ba728d5e42e41076205bdcd7d1a718d349802` | refactor(hud): extract character event routing |
| 274 | `1a5c559603a72291bda5f4a76e6e075d30450dcf` | `675b6f2c4641b171805186c6a4a766c58001912e` | refactor(hud): isolate character growth data state |
| 275 | `74dc391d8b40a0531dc404f9a91ebc40c1044dab` | `5fb45bf653423403911283964f462c52a87fa980` | refactor(hud): keep settings navigation at screen entry |
| 276 | `3d96d43bab75467baddfe331829f26b4100124f1` | `6abfb0e3e3a22d949e2a3aaa512191c1290b69cc` | Merge pull request #22 from stratix-rts/feat/hud-file-split |
| 277 | `a7948c26ee7771cfdb966e0dd562f721fdccbf30` | `e2985d232aa9fecea0600f7c85177713ed7d432e` | feat: run Atlas copilot in persistent MCP session |
| 278 | `b1e2f9baeba7a3c90e21220a56d685bda06ea12f` | `8e870b18c7b28cae324fb2f398d773743deacc28` | Merge pull request #23 from stratix-rts/feat/copilot-session |
| 279 | `db3c1fe059865ffd0acd33455adb195925912fc5` | `a358f8c0048fb29a94294905812510891261ede4` | feat: 首启与设置支持选择默认副驾 |
| 280 | `79619de63a9d14609c9df671a1157c152d728abf` | `7aa8a57b5995eb4f0267dddb9f4e5e7f9ad947bb` | Merge pull request #24 from stratix-rts/feat/copilot-agent-choice |
| 281 | `56603b45ab4606f8662c25d3c9bd3c20bb62d048` | `b6c94514b643f9a114f40bf34e427388df35fd4e` | feat: 偏好与模型配置统一落后端 |
| 282 | `bf878bfa7ec8693efb6cffe71a54571f72f551a9` | `f8a6712a9738cc49b908cffaa7d1d04d59c83cdd` | Merge pull request #25 from stratix-rts/feat/backend-prefs |
| 283 | `1d1ef4a6cde8f4465e021db281a7a553501f6324` | `25149208199c86559ac0dee4d5022bab096cfc7a` | feat: serialize Atlas MCP task dependencies |
| 284 | `ab344e9f66d3cfc30c0f3cde45870b232854d3b0` | `d13f63eee9b53afac43d782a6bf0b23f741170b7` | Merge pull request #26 from stratix-rts/feat/task-dependencies |
| 285 | `7b54fd5eb7bf17b130312e1d3bc6453e5d50fead` | `4672f57eb98b1940645edf7f1647c380e065f2f2` | feat(demo): add real task replay mode M0 |
| 286 | `537d38cf49e1ac8f0c4198bbec0211aa437ec738` | `60049c06c9fae879a88b7631ae773dc7c150afbe` | Merge pull request #28 from stratix-rts/feat/demo-mode |
| 287 | `3407dbb7541c77a592e78e532e9d9101e90b9c7c` | `73ad7afa6af97ac6ca54c6ff39d046c005207dd4` | feat(tasks): enforce per-project driver ownership |
| 288 | `9d93d7c1827da356a9e46ac3625272090bbbde58` | `45e0b4e1ff4779a4a96c9fb5d9f2ba7115694780` | test: 演示夹具补齐结果信封 driver 字段 |
| 289 | `f1a5cc7a1d6e75174319ad66941a0bc074e65d82` | `f52fcd7083fc2f0cfc709e24e35c4e1fd5ccaf65` | Merge pull request #29 from stratix-rts/feat/driver-model |
| 290 | `40021c033623bb6f49efe8f308ec04159efe6602` | `fb2e1f728bad33c8ddd24ae5f6ee61996e4de05d` | feat(hud): add result-envelope task board |
| 291 | `87a948aead57b09407f7d135142fca97cb36ea33` | `e457abb8fda6d182c9828c67b0f3abe24a2eb76b` | Merge pull request #30 from stratix-rts/feat/task-board |
| 292 | `eddcaf46d6bde23d1d85a1c5c341bb092e01f299` | `7ca777339fa9b48179193de00c73baed8cbcf439` | feat(tasks): add guarded evaluator optimizer loop |
| 293 | `95bc648e90a7b24a5725e1fecc43173c16429848` | `3451ce38687f7a4a5fb141d35a4d022c9d2a42ce` | Merge pull request #31 from stratix-rts/feat/eval-optimize-loop |
| 294 | `16fa869a3b3b55f3a72c50dfe3548b8da985c36d` | `7f8150013b74834bb5f2bccdae75378525e4e1a3` | feat(tasks): confirm eval loops through active driver |
| 295 | `0e7205f28cf59043282f099b0a54121a529f0eee` | `e5e9c24671eab3c35efd630294c96668f250b28a` | Merge pull request #32 from stratix-rts/feat/driver-confirmation |
| 296 | `829c94877fe8abc2029bdcd08fc2da9a8016493f` | `06256d97ef6202fad8c060235f32befff2210287` | chore(stratix): WIP task_1796387722584_4 |
| 297 | `c084cacd54bd51037dfc8d070d238317fd0c72aa` | `45ca6116ff2195b09fcb8d610f4fd2a0f60f5a4e` | Merge pull request #35 from stratix-rts/autopilot/task-159-btrack-closeout |
| 298 | `1927a68589aec95e8b3e408129c8f5edcf76efdb` | `661d8f18fe0e9ff88817347511f14a3c2d25ae77` | feat(app): scope task reads to active instance |
| 299 | `c62ea89de6a8ea3a4a1cfa11ea6eb24803acabc1` | `942c8c000b8e0e7b0c8b93d37e9950d820d0c8a7` | Merge pull request #45 from stratix-rts/autopilot/task-199-client-read-instance |
| 300 | `4edac6f3642f2e53280b1ffa5705485adc620f04` | `bd76a29cc0ca9994851ffc3e2fb01a46223a4819` | feat(world): fix failed-flag redraw defect and add shared smoke timer (task_210_01) |
| 301 | `8dca1755b343e35f63d65461a671939363648ee3` | `2bb0a4a1de8ed7bc9e138a331ea9cc0346415c75` | Merge pull request #53 from stratix-rts/autopilot/task-210-01-building-smoke |
| 302 | `40ceea024728000954787534c646aa4833057d45` | `f53aa9f5875b5707ef7507a4fd16a31ec3a3bf5f` | feat(world): add dependency relay flow layer for M1 demo (task_210_02) |
| 303 | `564250610b32be6041636366160d9340a3fd3971` | `16c659d44795accc87516480b0af3ce40d02f0d2` | fix(world): direction arrowheads on segment.to + state-driven depth reset (task_210_02 R2) |
| 304 | `49eea79f6b2f0514d3cb008165b34942a2faf4cf` | `66f87c1f589054a3becd01a13dde727208ed0ba3` | Merge pull request #56 from stratix-rts/autopilot/task-210-02-dependency-flow-r2 |
| 305 | `a7a5d017662c4e4607311a7597c4ac5dc21a7693` | `da90f8fb3123ff701da862ccdc00f4a2e8cb4ede` | chore(stratix): WIP task_1796474343049_43 |
| 306 | `eb8bc9d83a234ae6402ce35b2c5a79da229ab714` | `c9298ba4f258888c2db5a0c88e116d16f00886c5` | chore(stratix): WIP task_1796475590778_49 |
| 307 | `dea8714e40f7e15eec4b64f5d98c1e30f893e1f4` | `611057ff228c46b212b70b31f11d1be096b2e052` | fix(app): task_210_06 R4 replay cancel 真正撤销 scheduler 定时器 + 交付验证 |
| 308 | `275bb38af524d7877dbd699671c760628a008e3c` | `84d3fc6f6a9cb9c4f7e4228a25ad5f19eb171bc0` | fix(world): task_210_06 R6 首屏相机采用 overviewPose 全景位姿 + 回归测试 |
| 309 | `8bba151cf145ea02a5e8c52cb20f51e040acc3ad` | `4632428c705cb234f58dfa62499f77cb6d5c2a4a` | fix(world): task_210_06 R7 首个非空任务区域一次性取景 + 回归测试 |
| 310 | `9842cc2d6ce5093a35984946375881d9d046355a` | `ba237d7f61b276bd7dacbf2b75a88435c8f75c81` | feat(stratix): task_217_02_02 · Kimi stream-json 升级与 MiniMax mcode 受控执行 |
| 311 | `9e3a831f55afe60471667b0f5759d51be3075be0` | `06d681b814f210340846248436ba862def4976c7` | fix(stratix): task_217_02_02 R2 · minimax 改用既有中性形象兜底 + 写范围返修 |
| 312 | `cbc5e91ce3d6e4341dc257f8193af3377302fb93` | `c4ed783a98afbef849f696f04fde538e90f635f6` | fix(world): task_210_06 R8 场景装配后主动重放当前 WorldState |
| 313 | `1a46bb3f8899e89af4c27bf331f77be3e9a32ef1` | `865cb0fcb247508d37f5d3a9a4308035ccd9db77` | Merge pull request #63 from stratix-rts/autopilot/task-217-02-02-kimi-minimax-r3 |
| 314 | `cc6c730e620ed0303da2e330ff13a4d452c6849b` | `b6a8cb7911f68efa9240087a84056ba28de2cec7` | Merge remote-tracking branch 'origin/master' into autopilot/task-210-06-restart-recovery-r |
| 315 | `90c99fba9bacf374dceef3b66750364493da735c` | `e34971cb3b0a93ae2a3445d6ff8aec0bc77d92ad` | Merge pull request #64 from stratix-rts/autopilot/task-210-06-restart-recovery-r8 |
| 316 | `a34a3e13735bd554233ac2ca9a5e222045f3675b` | `1866adfefb7d61c4935d6e7589b0c9cd03b2e052` | feat(electron): chat:run 的内置与自定义 Agent 路径显式接入 PID namespace |
| 317 | `2d82b060e0299436a558a192a876947bdd43451c` | `c6ecb00ba8585c8de13a7297e664ed3e7ecbf8c2` | Merge pull request #71 from stratix-rts/autopilot/task-244-03-electron-pid-ns |
| 318 | `bd12c8f930ac2b71ef30fe3115da1f4d97e6f6bb` | `a87992eb70a6b13651dabfef7ac4b8060f7a81e3` | fix(hud): 顶栏当前任务改读角色任务投影，与看板「进行中」同源（task_236） |
| 319 | `3cf74c68326560fdc5da1dc087db99a2215a40bd` | `556ea1d11db090c252b40d0d4205d6d520bc28c3` | Merge pull request #72 from stratix-rts/autopilot/task-236-current-task-projection-r2 |
| 320 | `3f587e4ec6b5e6528cc269cd96411778328b0701` | `f9360fcac85189cf4b30158971478cc662f0d1ee` | feat(assets): LPC 真实素材供应链 —— 安装脚本 / 元数据链 / 许可署名 / 真合成回归 |
| 321 | `616f52e95d3dcfbae33c0ad92f895268cb0c86de` | `be5e1ac4ca296ee49656fad7807bc96d6c3eb516` | fix(assets): LPC 素材链 R2 —— 缓存目录闸门 / 画布替身对齐浏览器 / 脚本进类型门禁 |
| 322 | `40c2fbb2f74d80f2e368a17543cbf6d384858782` | `2b36469a67e8f9f10a7353635daa377199412fd9` | fix(assets): LPC 素材链 R3 —— Vite watcher 排除大素材/上游缓存 |
| 323 | `873e268640e57ced8975c3a4bc526de5faa7297e` | `fba529d2154200bc43f4ddee3fd05081825aa0f5` | Merge pull request #73 from stratix-rts/autopilot/task-213-lpc-assets-r3 |
| 324 | `bd07009fbe7fa18529cabdfca23ca89b32ac95fa` | `43ac87d2b44988c8f2c437d76bbcdcc52ab24d14` | chore(stratix): WIP task_1796499657212_7 |
| 325 | `b1e0967ff366874d4130d47d4c5864a2a17925ca` | `f1384b19e7b1b3706770b1209bb49b45f36ec5df` | Merge pull request #74 from stratix-rts/autopilot/task-217-03-02-capabilities-r2 |
| 326 | `e8e1dbb5d4e74091d9eea80924b2b84747d63158` | `6bf24c81b8c64882e3284a359f6d8c5f23f8d4ee` | fix(world-sync): 刷新后恢复真实 RTS 世界并明示断线状态 (#75) |
| 327 | `8a841953034ac3f13963f3dadfdc98185329c26b` | `d69bbf352c3929830d41a30c855a79a3c9e95ca5` | feat(world): return to RTS overview without exiting project |
| 328 | `6eb24e1548ebafe94b8add42da5ec0eae6c724be` | `fe73ba3e8c83d570578ad819e54b65424c57ce7a` | fix(app): restore first-frame replay ordering |
| 329 | `1e95ce15c9b47823cec68471ea43ad55fa19ccfe` | `11213b306b43dfbd67702ccd44c39a66c3cb5075` | feat(world): add project overview markers |
| 330 | `11f2f88fac13c392c7b3ea682c596c0a06efcd91` | `fb99a12df3b8fa0990f5eb1c4af1d8f904d73f88` | fix(world): describe project click events |
| 331 | `84acc3edb32e6df97f9f3b665f59dc2f1ffe4fae` | `c578da89fb881ad38f44e2a83d9b5997e31d8339` | fix(world): handle unassembled project overview layer |
| 332 | `01c0732a287f3ce26645a85e9151a983b81d7b3e` | `1732308dab8712d959a6ca24fa03c81e5902d0c1` | fix(hud): prioritize narrow project overview |
| 333 | `21a94389bcc72c1cac1d796731b5a85974aa273b` | `4000585a6a3983865815cb92b097ce8414c447d5` | chore(stratix): WIP task_1796511759841_4 |
| 334 | `58c38031baf64427996a9181df8b07b7e08b8bdf` | `567369cd9ece61415f6a5b68b4b08a3f98b5bcbb` | fix(focus): preserve demo result envelope replay |
| 335 | `bfe27bc2be6397d047e39569119fed4401f3f2e9` | `febedd7c392e699b2bfd510b63556912dd897c58` | Merge pull request #81 from stratix-rts/autopilot/task-239-02-02-focus-r3 |
| 336 | `cbeab448e57fd34d227ee239f80edba2ca718446` | `a4a7952f890ec9392bb0d3ca9fcbaa4d0cf8b510` | feat(onboarding): add TeamPlan preview for task_211_02_01 |
| 337 | `12af955293f50ba4192b2c684a3f616e54f4a650` | `f3cbf0d7913591cb61c8cc6379d7d9cb274dc4a7` | Merge pull request #84 from stratix-rts/autopilot/task-211-02-01-ab-evidence |
| 338 | `f28bdaa151f55df453fb72588a2562cb1b844d0e` | `fcf6c164a0a01efb19cc3a004e7824e4f77d9fb0` | feat(task_210_04): unify demo playback controls and animation budget (#94) |
| 339 | `eb6890d7325af6459c85c0a2790841286ad0e423` | `faa604f485f64d8e2747ba63c884877b90ca7bd9` | feat(task_211): add TeamPlan confirmed execution UI (#95) |
| 340 | `7f0722e98a248c5459505e78348198233a144df2` | `e1069f4e921c7ea9d304606457885f91e4ccf6c7` | feat(task_210_03_01): add personality catchphrase and gesture logic layer |
| 341 | `e817a5a836096c5ef0acace8972766399c95d1ea` | `7582b56c35f860c36d112f44a7b9dd3c33135471` | Merge pull request #96 from stratix-rts/autopilot/task-210-03-01-final |
| 342 | `620b777f9345317cc23b43aaa9edbd8a1a7ce595` | `4fd6fa410e3e77f76f3ab4abe3dcb295ddf89610` | feat(task_210_03_02): wire personality catchphrase and gesture cues into the battlefield |
| 343 | `6185ca8cb161316ab9b85201b47628e0fc31a0f8` | `0e6bdf5a49aaf2da3f6f7f5f765162dba1a80000` | fix(task_210_03_02): 补齐快照路的口头禅与个性动作（远程模式正式形态） |
| 344 | `191ed2b81da799d09518bed0643536fa7fb82905` | `f7a359c96e32b9e72cd46774150b9bd4418d40db` | merge(task_210_03_02): integrate personality wiring R2 (remote snapshot path) onto master  |
| 345 | `86d36cab6795aa8ab2c2adde9dd9ec328c138139` | `ea267f1dce8d409247e1effefc7b67bd7680fd80` | Merge pull request #97 from stratix-rts/autopilot/task-210-03-02-final-r2 |
| 346 | `a859c3a04eba28116681beaefe9a6efbd89bc050` | `464f43b749ca31ea74e0b2e68a4d6b85041fbfed` | feat(task_210_03_04): 单位精灵带带 idle 行，静止的单位不原地踏步 |
| 347 | `15a2605613102e2fb02f9e55afb6b1fcf0b46298` | `d9555e19a10e055f1c4f161148b11eb127f0681f` | Merge pull request #101 from stratix-rts/autopilot/task-210-03-04-idle-final |
| 348 | `df84cbc7223db60ba585b0d62b8ae9320ae58f7e` | `1b6ffc4d44bb8474c711ff38664293117158655c` | feat(task_231): 任务看板渐进披露 —— 正面短标题、已完成列紧凑行、详情补事实/标识/需求全文 |
| 349 | `c556c7d64ed62d96c17c16503b37b9d110175d2b` | `b51a7ae81393195237f0f596c1fa41283652c626` | fix(task_231): R2 返修 —— 看板收缩链写死、紧凑行改两行式、短标题剥机器标记 |
| 350 | `77ee16f3b9790465299789b390c0f604727e3423` | `b1e9a8abf454801eb02f75ec0b4c21673337be70` | fix(task_231): R3 返修 —— 状态胶囊独占一行、紧凑行上限 8em、Diff 行数不拆行 |
| 351 | `98636d88259f556bafd684a1787002075228da4c` | `cde89975842a88e526e483594fb8e09a2401cb06` | Merge pull request #104 from stratix-rts/autopilot/task-231-board-progressive-disclosure-f |
| 352 | `6746c9353d9a2a797bb28f83dc748407343f270f` | `5000f68624daa81fe04315d04c942dde39a60267` | feat(task_267_01): 标题推导收进包 + 结果信封带目标标题与起止时间 |
| 353 | `8eab4a34016e8a445c6bee683716805370ef6193` | `75ade21bd187196b9204ff51ecee992913e9d73b` | Merge pull request #105 from stratix-rts/autopilot/task-267-01-envelope-goal-title-final |
| 354 | `2af22bbeb7d0c0bc4c98ec81cde9726328238a43` | `93885f3a0fbfb498c983535ae746e9b6c0c2480d` | chore(task_205): ESLint 基线清零 —— import/order、未使用导入与变量、默认导入同名告警逐文件修，行为不变（npm run lint 0 pro |
| 355 | `b5ff5b7a6e0c903824d1bfd4e9614db6fa38c32f` | `e6f359a649926d662ed7b80c9fc7c90fc7e79450` | Merge pull request #108 from stratix-rts/autopilot/task-205-eslint-baseline-final |
| 356 | `c2ee441982af5f8610e17abcd72eb913eadaa5b7` | `1095c63682c9f604c971cd65604223641d280ff2` | feat(task_271): 派单带 title 的连带面 —— 会话起名/跑马灯改用目标标题推导；标题上限单一来源；门与 handler 同一把尺子；MCP-SPEC §2.2 |
| 357 | `756addc6244adc656bfd571e5f25f2f664c9c6e8` | `c959182d8388d6afa22b6eea4b633aa28a5bbc0a` | Merge pull request #112 from stratix-rts/autopilot/task-271-title-fallout-final |
| 358 | `02b930a53b27c3518549ce86389bd63ad20e27c8` | `526bb07661726da946acf1bb9367a4b9cf8296ba` | feat(task_212_01): 后端偏好新增轻引导 onboarding.tourDone 切片 |
| 359 | `39d6557385424a3b082914926109330c8cbada4f` | `79836e9d8b0fa6dce8648c6d990a178d9fb8d128` | Merge pull request #113 from stratix-rts/autopilot/task-212-01-onboarding-preference-backe |
| 360 | `c8f8e8690042aa252834213173a69fd3798b6530` | `e6e07507018dea2e4d832f59d2d580e5e6073c7a` | feat(task_254_01): 角色级模型绑定①——档案增 model（core 契约 + MCP 建档/改档 + 能力屏只读行） |
| 361 | `e3100883cf474566ed013bdf17ef377d8be4fbdb` | `4082c1d1a20a4dd810e0c31e4a7b79d0c4d989af` | feat(task_254_01): 角色级模型绑定① R2——协议白名单键 + 能力屏传参 + 演示只读清单 |
| 362 | `5594e2a6529ccc768a967226afee7bdeb2b57bc8` | `c0f28c730dba56db8184542f5a436948fec8a446` | feat(task_254_01): 角色级模型绑定① R4——能力屏「模型：」行对超长模型名折行不硬切 |
| 363 | `b1d73bf7a9a7eefdf4c577c86d488c00b4e5191a` | `1817263259067ac8dfbc7fff194a3cd622fc3f3e` | Merge pull request #116 from stratix-rts/autopilot/task-254-01-character-model-final |
| 364 | `90ae5366ebae910bf6018fb647d5685cf1251ac5` | `59b5c792164481f832507d6e4008b9cf50129fbf` | feat(task_212_02): 轻引导落后端② R2c——组件以后端为真相源、一次性迁移、老用户不自动弹、设置屏可重看 |
| 365 | `667d9c85f0196688a5ccafd985da29b040823122` | `25ae5c044c1c24b9bdc5dc92da113b9398562ae8` | fix(task_212_02): 轻引导「重看」先回主屏再重走三步（R3 差异返修） |
| 366 | `424adeb7e31fd4ca9f3db7add10d2026ddc26eed` | `ac0eb9d71491af3223825ea98d54568bea7f6993` | Merge pull request #119 from stratix-rts/autopilot/task-212-02-onboarding-tour-backend-tru |
| 367 | `82793bea46a6c21b5c9b9c20ddf6e51e7c319ea9` | `4e925860d4ce44d35f0ac45cbcbd30c7546cc3e1` | fix(task_276): Atlas 协作派单长度按码点判，与 core / MCP 同一把尺子 |
| 368 | `186b7fed424eaea5e8fb116a45e8e0deaa7b660e` | `f97942d1ef5ad77efabefacb72dfb8b6dce5a812` | Merge pull request #120 from stratix-rts/autopilot/task-276-atlas-prompt-codepoints-final |
| 369 | `78be6bb4a3abcbb6f22b144e4dbd2017c5533fea` | `8edf75509cded1bb383e52d615bc9b4b14b77568` | feat(task_254_02): 角色级模型绑定②——派单时把角色档案的 model 透传给 CLI adapter |
| 370 | `db7b0e8521911d5b7aefd0a572bda35371d53d45` | `bbb081ad3f532182d3b847987ddde4cb2bb48365` | Merge pull request #121 from stratix-rts/autopilot/task-254-02-model-passthrough-final |
| 371 | `e28f1ba3f720443c8ccd128b258fb7aac8c507b8` | `3ed9d921be4930fad8ce191c172af7d5f479ae22` | feat(task_222): 副驾工具栏 R1——主画布底栏成为副驾入口（收件人徽标 + driver 徽标 + 回执浮层） |
| 372 | `75ca0a5d5d8b81d0030768e14cb6dbfa2eb042ba` | `758771ea9494fe563b8bfb4e09e3cd428b386130` | feat(task-222): 副驾工具栏 R2——行 1 与既有 label 等高 + 状态行常驻 + 窄屏发送按钮靠左 |
| 373 | `e7f1de3a3d5b57f0164a0fb6240201e7daad2a20` | `f621313fe88a6fbab575ed9d94875d3ac3b38cdf` | refactor(task_222): R3 Atlas 下掉全局副驾大面板，头部工具条补紧凑「设置」按钮 |
| 374 | `3652564bac1f15507ba752fcdffde26d6cd8d40d` | `ab0d563599224f4661b72fdef7bab998bf10c195` | feat(task_222): R4 窄屏下状态行动作 chip 挪到徽标右边，不被小地图盖住 |
| 375 | `f40f36773003971ad17c29a8cccac3231ec97370` | `119c567cf7bd3973a6c9a1745b365048b85c7829` | fix(task_222): R5 副驾状态行补回任务条那套不透明底（padding / background / border / border-radius 逐字照 .task |
| 376 | `f10216ab2b82d9e63c50472799c47aed67e4e245` | `8bf826ce46ba99530c5b638d95439e995d263ce0` | feat(task_223): S3 Atlas 投影扩字段——待办数（项目 / 单位级）与单位五型计数，带到 RTS 画布项目总览项 |
| 377 | `34a3fdd14041015f4f99986270e3f987ed56624b` | `5bd4ff88c6c40b06a565a13cb93c14734431e939` | feat(task_224): S1 启动回落链——没有上次项目就进默认沙盒（上次项目 → 默认沙盒 → 不进；isEnterable 两步共用；启动仍只裁决一次；合同 8 条用例 |
| 378 | `ac2e0d133e4f0299e0adbd1b381e992a46f3b1ec` | `a2f263e288da024ad8768a88dd4900b68f26b8d9` | feat(task_223): S4a 总览项 DTO 补全 + 项目标记 2.0 数据模型（纯函数、不画图） |
| 379 | `1431c859e69c1714b088455eb4ddd0a810cb4253` | `908141f28f08d14c70c6941611aef83f0e7b5fe1` | feat(task_224): S2a 相机视图态成为世界层事实 + camera.exit-overview 命令通路（ESC 变开关；camera.viewmode 翻转才广播 |
| 380 | `fbdcc4cce507550ff9049c0a2e8560f7ae8baa17` | `0f30f1a8bb82b5f13d966e1b44f2ed9332e241bd` | test(task_224): S2a R2 返修 — wiring 六条接线断言改认唯一写口 setProjectOverviewVisible + 3 处白名单注释补 came |
| 381 | `0ebe9554165d12ed09ed199e061c8787b9be8777` | `c37e7699d7c98c81910000d8bf452e9238824bc1` | Merge pull request #132 from stratix-rts/autopilot/m4-wave1-final |
| 382 | `08bb8bb49cad9844b2b47e8b2aaaf7936353adfb` | `963ba4d18743356945f5d13566b201e178d9e309` | feat(task_224): S2b 顶栏品牌位双态 + 视图态读屏播报（cameraView 端口经组合根喂入 HUD；四条验收全绿） |
| 383 | `88d067fc5711f581a9dc356af16847ed4d326077` | `0dc14fb1a72d4a9eaf47b7d69e3c2f472a9fce04` | feat(task_223): S5 单位身旁待办徽标 —— 排队数一眼可见（纯裁决 + 显示层对账 + 场景三处接线；验收全绿） |
| 384 | `4ad2b525993cfcbc250b597045a02230960c0700` | `e76601eacc49b916eb385e74173150f55f8841eb` | fix(task_224): S2c 读屏播报配对——冷启动阶段不播「已进入总览 / 已返回战场」（四条验收全绿） |
| 385 | `91d6e94d40d3c5bdfddaf208aadf970394b3eea8` | `b018f67bf1232b120e4eeace0f634feada8341fe` | Merge pull request #133 from stratix-rts/autopilot/m4-wave2-final |
| 386 | `8fa66f167ab4d690dbee65cc94a4b95ce2f40c96` | `d5bbf017e40d383d61b77079b8dc243122e660bc` | feat(task_223): S4b 项目标记 2.0 落到画布——屏幕空间恒定卡片 + 四类指标槽位 + 轻量降级 |
| 387 | `6084c6a4ecea125c0d34a4101178d16d2732ad82` | `4ff8ab1710e4389734b3f5446e7d5f6eb6ce0d7e` | fix(task_223): S5 R3 打磨 —— 待办徽标「9+」改胶囊（22×14、左缘不动）+ 底衬 α0.85 |
| 388 | `c9e5a90423aff89abca0f3b17a83041789f3a79e` | `9c26fcb5c0f2dc9dee17939984b83cfd9d37fbdc` | test(task_223): S4b R3 按父会话裁决更新一条既有断言——旧两行摘要改认项目标记 2.0 槽位 |
| 389 | `ea40c20ad5287aa8e07fcc0a0c139acd3b217dbb` | `551edb3247cc5f9f5c9f563f3d2143b36e0ba61b` | feat(task_223): S8a 顶栏胶囊撤掉「N 任务 / N 单位」—— 只留「N 会话」+ 通知徽标（四条验收全绿） |
| 390 | `337166d774f92f056220bec965b920ac4ee32cda` | `5daddc5eb868a54ca1effc989924e90aa4a117c6` | fix(task_223): S4c 项目标记排版边界改用「世界边界 ∩ 相机视野」——窄屏多项目不再溢出视口、窄屏形态可触发（worker 砌墨 task_17966674918 |
| 391 | `c448fc08424e865cbe1d4a1f8f90b484023df0c4` | `7c11a90d2e8f0fea1482f4ef95a7d6c184a70e8a` | feat(mission_1796649463041_3): K1 任务看板「待办（编组任务）」区视图模型 —— resolveMissionBacklog + missionBa |
| 392 | `6ccaefe012cb3c3abec771b21fef2ba38b1a1199` | `44365c09e53b86835b3f2c0084a7dbd731d4d91c` | feat(mission_1796649463041_3): K2 任务看板画出「待办（编组任务）」区 —— 两行式待办行 + 确认 / 撤掉 / 展开全部（只读复用 K1 视图模 |
| 393 | `934573ec7b5cbb9b4f4a892503e5d5d330b1c6b3` | `4bc4ef61064b09603c8dc163f4932925ffeb0349` | feat(mission_1796649463041_3): K3 待办行限高内滚 +「展开全部」移出滚动盒 —— backlog-rows 限高 240px 内滚，按钮挪到盒下的 |
| 394 | `c39241262536e67c514e80eebcb665f8b4430917` | `6e8844afeb41c185d6d2833e7365f2090c55d4f0` | Merge pull request #134 from stratix-rts/autopilot/m4-wave2b-final |
| 395 | `a8eb73093d300892fe1b062c3bf626e0c3cdcd60` | `88a9040a9b258c52676546624479bdb21809f99c` | Merge remote-tracking branch 'origin/master' into autopilot/mission-board-backlog-final |
| 396 | `e99faf1e3364571e458e6f55c31f1837d4c53454` | `50926e03ef931dead6b9e279d616c28e940c99b3` | feat(mission_1796649463041_3): K4 待办区默认折叠 + 与四列分层 + 被阻断行行级标识 —— details 去掉 open、箭头与说明行进 su |
| 397 | `b6c3d10dba46cf9020fdcb4d40940393e0201209` | `ec7703403edd97350756cfdbabeaab9b4145fab6` | feat(mission_1796649463041_3): K5 四列分组标题单行化 —— 去掉浏览器自带的折叠标记，自绘箭头（aria-hidden）与标题同一行，四个列标题各 |
| 398 | `f83204ae01a522b342052a026365e17f828929b6` | `3bd72fd3f0fdb0864d29fb0fb8ab75bb2e338341` | feat(mission_1796649463041_3): K6 被阻断行「确认」改禁用态 + 空态说明行写「没有待办的编组任务」—— 禁用态如实画出 core 判的「前置未满足 |
| 399 | `82a4c6b7f27a5255ea0d19f9ba45e5c3540eab0d` | `0adea5aebd6e68e548e1ca74a5d7eead0aa5b5ef` | feat(mcp): mission_1796653799586_19 K2 人工关单命令与工具 |
| 400 | `33e4ebac6b4abea0d757bb15f6ede8e282182247` | `3f5a93418a052f3518ad2222179c42ef86c87ab9` | Merge pull request #135 from stratix-rts/autopilot/mission-board-backlog-final |
| 401 | `b101bcfe6b3c8136ff921452d822740aaefe3daf` | `c12a4f07dcf7927d95f7493c5dbf8672fb221902` | Merge pull request #137 from stratix-rts/autopilot/mission-command-parity-k2-final |
| 402 | `5e8fe29ade5d91627a61ed82c65c5c0cce702e9f` | `2cdc0f71cbb5d6fb3b1eec7e413015f3a5586222` | docs(atlas): mission_1796687228840_16 第 0 步 标记废弃 |
| 403 | `8368f739ca0a5d7fc92f0df1e421ca226610b266` | `7f2bd8d9054c717318158a63683060c23cd840ed` | Merge pull request #142 from stratix-rts/autopilot/mission-atlas-s0-final |
| 404 | `a14a6006651e54676540e86856283a5666b2b4c8` | `eb14af8cf798275682f071d3ff9b07f014c06a13` | feat(hud): mission_1796686831242_3 S6-1 项目抽屉组件 strat-project-drawer（视图模型 + 组件 + 单测，不挂载） |
| 405 | `3f85d4b691d022d4071fcf39630ce28b300e7e36` | `b47de43af17110976c4a67aa94a1cca70ca60b53` | Merge branch 'autopilot/mission-atlas-s6-1-drawer' into autopilot/mission-atlas-s6-final |
| 406 | `39aed76ea9363ec643f28d817241b0126ef62b83` | `0150d1121ea21c71583132b7b8177fb5f863cbf2` | feat(hud): 顶栏「项目」按钮与项目抽屉开关端口（mission_1796687228840_16 / S6-2a） |
| 407 | `e74b86d3ac72cc079a8ff181153a309f4503c62f` | `15c83f9b172656c9fd216212b20a3e896c8a8755` | Merge branch 'autopilot/mission-atlas-s6-2a-toggle' into autopilot/mission-atlas-s6-final |
| 408 | `3f6585c7222a35fd900cd06067dc84ddbe330d89` | `9ec3017e26c4f72015ffd811c7f8cba38c4e83c7` | feat(hud): 项目抽屉挂进主屏（mission_1796687228840_16 / S6-2b） |
| 409 | `d6c3ef4d37b040c8fb63ad67de42cdd238534f88` | `e1ba9c7a469aea8c8f6155078415006f77811e07` | refactor(atlas): 删除 Atlas 页与死引用，端口类型 / 视图模型 / 镜头推进事件迁到新家（mission_1796687228840_16 / S7） |
| 410 | `82c3587d65624d8fb769631d49d9964a8282ce60` | `e09574552899471df8df5b2e2fc2a6774555fcaa` | fix(hud): 项目抽屉 Esc 在抽屉外也能关 + 打开即聚焦 + 焦点还给按钮内层（mission_1796687228840_16 / S9-1） |
| 411 | `203a4e73198b187717b58c734c989d7f990d5ef5` | `11fdda5e041c914f3921a8e8d90c2365a3edba1d` | fix(hud): S10 返修 —— 禁用态主按钮退回面板底 + 顶栏展开态可见样式（mission_1796687228840_16 / S10） |
| 412 | `98d87737cfb6e926556a61253d9ec4c980b23193` | `e89e936cd63d3cee3749a2c81d96ee6a0e4bd39f` | Merge pull request #144 from stratix-rts/autopilot/mission-atlas-s6-final |
| 413 | `6115a1069d924f3d65b72cff57e976b8fa0358e3` | `d70fe5bb819d42f81be6b90b1e491fed46a76a7f` | feat(hud): 小地图忠实投影当前画布状态与视口（mission_1796617749371_31） |
| 414 | `39c893217107f961ff9c4b6b0d71555fb3c5eca1` | `09ba7720be6066b5648396652be2c7090769390c` | fix(hud): Agent 面板读数诚实化 —— 战力下掉 / 能力未评估写原因 / 取消选择统一（mission_1796731602908_4 S1 R2） |
| 415 | `d47069185f14564a147f8d2117bdc30616076e70` | `bc5a4ba5e240c767518069f935d271cecff45130` | Merge pull request #155 from stratix-rts/autopilot/mission-34-r2-s1-panel-readouts |
| 416 | `5cb23e44a40c0b3ed0b70e4b2b4663eec5ca612f` | `2b97f4864139947e0ce18c0d1ee469cbe4b731cc` | fix(hud): 会话面板下掉示例会话并修横向溢出（mission_1796617749381_40 / R2 mission_1796731602900_1） |
| 417 | `47658ab899d81957db9227c7ca6333fef8c011d1` | `09b9ce3d3f710c8d4fd69f1c8f79bf3977a9c8fa` | Merge pull request #156 from stratix-rts/autopilot/mission-40-r2-session-panel |
| 418 | `e25ea75332a312aefde0bedeb9e2739371a91c64` | `4180cbd03c782efa583ffce6f7513d548078efa5` | feat(hud): Agent 面板派任务改合同式三栏 + 上下文开关说明行 + 编组行取消选择悬停说明（mission_34 S2，task_1796739400801_15） |
| 419 | `3c3950260c5afbc834e415a8a2654ad017db11d6` | `e069f931b12624f783670510a250adb233ad562a` | Merge pull request #163 from stratix-rts/autopilot/mission-34-s2-contract-form |
| 420 | `7fc1bc7c2db0a49b22de189f4ed6279a2cb9b133` | `36b8b202350d2f7c7b0e9bf14e4eadee8c174eab` | fix(world-sync): 四条 core 转发的视图指令进下行白名单，远程模式 Agent 面板「聚焦」恢复（task_1796739545866_18） |
| 421 | `a722a291312a90dacc93fe8c9f3d067bdc921b21` | `4e2ce9be7d3f87de0d46718bf8efa6f9a1dd7957` | Merge pull request #164 from stratix-rts/autopilot/mission-34-s3-unit-focus-downlink |
| 422 | `a8620f92971593a159fbecaab35f6ef537c9a0e9` | `902d9a0ab8c5ed4d6b258f604570df6e1685000f` | fix(hud): Agent 面板队列摘要先剥首行 ATX 标题记号再截断（truncateTaskSummary，task_1796745892322_7） |
| 423 | `714de9cf20735e4962f8b27ae98248ea4fe76df1` | `79de1d475d9f6bcdfe214ea7ed3b8f01c4e3656b` | Merge pull request #165 from stratix-rts/autopilot/mission-queue-summary-heading |
| 424 | `635bc279756ad3683c64af5a0b00503283e10d15` | `2e33ba36824e935d3d65c1e0917d6bb5c701a3f8` | feat(persistence): characters 增 model 列（schema v18），角色级模型绑定落库（mission_1796737326195_6） |
| 425 | `b62a408258118c67a5288638f42d80dd4a88d4d4` | `85bc27d0d79f1ae0de731853ef569c4ac2e5ff21` | fix(hud): 会话面板展开历史抽屉后把抽屉送进可视区 |
| 426 | `635f325c0468eb7eb50c0066ffdb4afe6222be9c` | `019314721c7a73ebe50785129687853a80a897d6` | Merge pull request #167 from stratix-rts/autopilot/mission-session-drawer-visibility |
| 427 | `2eabc70d4ca8ed8aacac5a8175a8159a519f12b4` | `fedfdd36a197ce687f66bc1920974c69de011fcc` | Merge branch 'autopilot/mission-character-model-persist-s2' into autopilot/mission-charact |
| 428 | `23cbfa00fbd933c0ecf16478764ea63582c5f5b2` | `12dff72b8522f9425db7c5ee837503b78d50cfe6` | Merge pull request #168 from stratix-rts/autopilot/mission-character-model-persist-final |
| 429 | `5636611c4d2a0bc73256146696ab85313ef8ab87` | `23c6b50a67a75b59c7e1fc1cc7a67225925f4375` | chore(stratix): WIP task_1796751736600_12 |
| 430 | `3a8e0720951160110bb81e20fac81bebc9be4141` | `31f9ecd187fd42fd6ec940dd53e639d6ee1a6ab0` | fix(hud): 派任务表单候选人列表限高内滚 + 按钮条吸底（mission_1796740696927_17 · R2） |
| 431 | `185d51d3a502bda5e17d73801a946cc84cdf367d` | `6e2d502cafbc4fedcdb17eba384943a90de9fb64` | Merge branch 'autopilot/mission-agent-task-form-reveal-r2' into autopilot/mission-agent-ta |
| 432 | `5b02963d343c78aabc3b440209bbeed53bb08b19` | `6bc1996e8245f12e2f989d339ba363a972f5a5ef` | fix(hud): 派任务表单窄屏候选人列表上限压到 210px，640×1200 × 17 角色不再被小地图盖住（mission_1796740696927_17 · R3） |
| 433 | `99d0bf1036d6e1a12036ad4ee753da958d7fbcd7` | `71f17c614b1d2c02fe3846aef876a6ff3bd7752c` | fix(hud): 流水线模式下派任务表单的候选人列表真收起，640×1200 × 17 角色预设流水线的派发按钮回到小地图上方（mission_1796740696927_17  |
| 434 | `edd940d41e08af5e99b63d7d53f3f5eb1146c53c` | `acf07a682f2db69777add78bb38f4b8806fd6dae` | Merge branch 'autopilot/mission-agent-task-form-reveal-r4' into autopilot/mission-agent-ta |
| 435 | `5e929c0d0015cc66102b2123e9aa4644cfb64b96` | `0956e41b9ac40a53466c4afc3893001c635e26f9` | fix(hud): revealTaskForm 不再给 this 起别名（eslint no-this-alias；task_1796777253386_16） |
| 436 | `fc6c55232da36329d46d5ef1a3def5b6395bd20b` | `03ae719dc526e3cfb1645260a76e386b1faa8af2` | fix(hud): 派任务表单吸底条叠两层同色背景，运行时真遮得住（task_1796778961208_1） |
| 437 | `9e78b7304d13fae17860712f9a398ad879b13d5e` | `845c8fd7d91e0f4815e07b939eb4432773d8849c` | Merge pull request #171 from stratix-rts/autopilot/mission-agent-task-form-reveal-final |
| 438 | `a21e0647b081637bc4c266a6dd18db46db09aaa7` | `7abb9675e8c4529b4497b1ea5fd8c7640dd53916` | feat(hud): 「需要你」收件箱只读组件本体：视图模型 + 芯片 + 面板（本单不挂载） |
| 439 | `d2fd5ff35d8b1a267b220dd70135fd77adf476b2` | `70dd11ee1a40a762d7bdab4fa47acae2dcc3c153` | Merge remote-tracking branch 'origin/master' into autopilot/needs-you-inbox-s3b1-hud-compo |
| 440 | `3e6ee3422ac8e9d9cadbaca69ee431326ff14d96` | `81dc7eb08968448f5caeb473671474009f8b3327` | feat(hud): 「需要你」收件箱挂进主屏：右栏披露条入口 + 槽位 + HTTP 读口接线（task_1796782912289_3） |
| 441 | `aa9d1968d0226079012ac51a377709a7e0cb610e` | `198b2a0d68c628c31473b5f93543375c377d9351` | fix(hud): 「需要你」收件箱几何返修 —— 徽标行盒、右栏让位、面板小地图封顶（task_1796786282032_10） |
| 442 | `17fc353a2814d3ce32ecc801c23fe09b0065c57d` | `518331378ff302bb5ce37e65abcfd6bfeb480792` | fix(hud): 「需要你」收件箱 S3b-4 视觉收口 —— 标签同形 / 芯片同族 / 窄面板两行排 + 槽位 border-box（task_1796789930666_1 |
| 443 | `7705d70d69a36dc63d1c3aa103f4256954306395` | `594060d23cd584bf4914fa8a5096031c856a78d7` | fix(hud): 「需要你」收件箱 S3b-5：窗口截断提示上移到列表上方（task_1796792231988_16） |
| 444 | `df4eff5d17421af26f70551642cf91ae63bdd4a3` | `511922e4dddbcd28a8f319bcda546d6fde343a85` | Merge pull request #192 from stratix-rts/autopilot/needs-you-inbox-s3b-final2 |
| 445 | `fd3594f1f587d5907c3dcc04ca85f9524172a62e` | `34c73f263e6b08c6f9f00b9905f8fe0fc0333bb0` | feat(sac): a1 任务字段落盘 —— character_tasks 增 source / priority / task_meta 三列（schema v19） |
| 446 | `eb5690ece0a995bfb055c8c36331fec062bf07d1` | `771a876e2f365548da80e0a94301938cde9f15e4` | feat(sac): a1 core 写入面 —— task.assign 入队分支 + claimTask 原子认领 + 租约续租/过期 |
| 447 | `a9a5928542215b37680adf64044c682b99b5b069` | `aefc0bf170e22fda9bb26aab95742872059323d7` | feat(sac): B04 needs-you 新类别 task_question —— 阻塞提问挂起的在办 pull 任务进「需要你」 |
| 448 | `14eeb0a9164acd9dac8a66786b98702a199e9d96` | `05ed7f695827cc74ec21b8782cd5365731b78533` | Merge branch 'sac/b4-worker-protocol' into sac/wave-a |
| 449 | `04194546e6d7e43819b0bba2f2bd8988ce752375` | `2942db16ebd8d1d6ccaae2033242b73f427f5cef` | feat(sac): E15 goal 爬山循环 —— schema v20、打分与状态机、CLI/MCP 三工具、泵钩子、D11 衔接 |
| 450 | `1761f4796af9dd7e62f39233eeb4a3313fdf4310` | `8c79d3c8df333476538f638a4b054d3f0da3bec6` | Merge branch 'sac/wave-a' —— SAC wave-a + wave-b：调度域全切片（A–E 域 + 七轮收修 + E14 缓存派单 + E15 goal |
| 451 | `48d63630258782ef50d7e909e2a2ee155a182f01` | `74abb07030de72ca80cb5e93ec8ec896ac6c26fd` | feat(sac): E16 工作链会话衔接 —— Link 模型落地（判定器/落账/adapter 接线/RETAINED 池/文档） |
| 452 | `21d11f1f650e1ec9478d16742ca141b1d023d3a7` | `b97da82816082baf54a92b5f0a9c5fe09c4ba393` | Merge branch 'sac/e16-session-links' —— E16 工作链会话衔接：Link 模型（CONTINUE/REAPPROACH/FRESH）+ RE |
| 453 | `0c634fff957b2834f6b24cd227eb36661704cbcf` | `acd54f7ba452d4d4df6e816b548c7944e09b1418` | Merge branch 'sac/e16-session-links' —— E16 工作链会话衔接：Link 模型（CONTINUE/REAPPROACH/FRESH）+ RE |
| 454 | `e321588695dd2530f2e2cd5c1b1a9eb4a9ef249d` | `ecfa303cfe9110eecf6fb7bad719f5a9c9df128c` | Merge branch 'sac/wave-a' —— wave-c 收官：E16 链模型（已单独合）后 L2 usage 事件 + L3 冲突合同表，全量 10431 测试 0 |
| 455 | `ebe9f0ddfa1c26431acd12de466f9c0204cb895c` | `bda82b61e6aeb0259ee859d67fefcd270a5a0401` | feat(sac): schema v22 —— programs 实体 + character_tasks.program_id 增量列 |
| 456 | `4a81c4f0c0431f5ccf060aa315199a4ced364d51` | `b95b116aa63e875cef27aa39a702b04e37210b51` | Merge branch 'sac/w4-program-goals' —— W4 program 级 goal 编组：schema v21 + program-climb 状态机 |
| 457 | `342378d5906bea2caee8535016e9548ed09d72dd` | `d4fc51b882facda1a0c3e774cf4c235161d27fc2` | chore(stratix): WIP task_1797009318241_10 |
| 458 | `faf0cf12893f655d66a22383dccaa85aff5aaec3` | `215b6a2f51fca24519a1512f60e9e8d8737e5f06` | feat(task): stratix_task_steer MCP 工具 + HUD task.steer + 错误码 task_not_steerable + MCP-SPEC |
| 459 | `252cf9fd5c436ac23be8b91404fa4a7bf8475a93` | `5d4f59b53d1641179e8f77f8cab31b984f9f4ece` | Merge branch 'stratix/task_1797013238200_27' —— steer S3：stratix_task_steer MCP 工具 + HUD t |
| 460 | `d8d71da9ecb8c17d6e0862094638ce396ba8fbcf` | `40b1584677696cdd6a20dbdf27db749e4c8cebc5` | Merge branch 'stratix/task_1797014500491_34' —— 编组任务相位 awaiting_review（拾薪 R1+R2）：completed |
| 461 | `b1a6d0a0b4c9ade42e40148fdd35f1521182a445` | `a64f6c75ef31ebd90e75960eed027f10c1d19007` | chore(deprecate): 标记 Agent 面板「编组形态」废弃 —— 逐控件取证判定「半截」+ 废弃文档 + 源码声明注释（mission_37 R3 · task_1 |
| 462 | `81452cfefcaf15b71442f3cc9a76da16dbf8ae01` | `287e66069682a0a19af356ad39ece6952c34c73c` | Merge branch 'autopilot/mission37-group-panel-r3' —— 框选多 Agent「编组形态」面板取证判定半截（core 编组语义 sel |
| 463 | `17a6368652110d82c28d6beb7fb4aa41ad1de947` | `15946a7146ad1ee0251c844eb9369a207609f132` | feat(world): 昼夜随系统 token 切换 —— 昼/夜两套调色 token + 时间驱动 + 窗光四态 + A/B 证据（mission_1796651148230_ |
| 464 | `13d543ea2017fb52fb751481e950682595a3ec6a` | `05737c46c614792d87f78d4885aba90b72327ef1` | feat(core): 契约增补六条 —— kind / 时间戳 / task_timeline / failed-cancelled 拆分 / artifacts / Sound |
| 465 | `dedb01f4438dde4ce0c298776429970fb2c262b3` | `7addab8f926299f56620fd9aed5d7476c8bbbe26` | Merge branch 'autopilot/mission-core-contract-six' —— core 契约增补六条：task.kind / approvedAt+c |
| 466 | `35a91a1a4e619904e8026ed8e6273ad50c1bd08b` | `cdb75a1e46081c0f15da271ed22cbd35edcf5f5b` | feat(world): 像素宪法与六相位补全 —— 1 世界像素=1 源像素、六相位落角色与建筑 |
| 467 | `a014f387e99be5524ef27c24b43c8fc2eb1d2a32` | `affd34f0d5b7b28ba65df9e2b4e536e10e300245` | Merge branch 'autopilot/mission-pixel-constitution' —— 像素宪法与六相位补全：1 世界像素=1 源像素、六相位落角色与建筑、静 |
| 468 | `3dabc5dc17336511b40b43f9d771feda1f7c7c76` | `a9aba493d71bf7a794208d7ffd1f1f3f43d06d65` | chore(stratix): WIP task_1797067597906_22 |
| 469 | `5dab4ae62166b9369b33f69dcbf7856a849317d8` | `cb8ea92d5ada92bf1f8ee2d55778d9b573688cb2` | Merge branch 'stratix/task_1797070658152_33' —— 玩法最小集 R2 合规收尾：cherry-pick 8d41693a 逐字一致（战场 |
| 470 | `e3a3e4489b747bf74cb404e281b6fcf7bebd8bc2` | `25c039a09abd9db140e45f252dbf95fd3850d18f` | fix(app): keep delivery gate out of web boot |
| 471 | `3c721e4471a807629d295835f106d943efd0388a` | `876cd148188b3c570ec55c16bff9f160dd716bfd` | fix(world): 项目标记 2.0 R2 四项视觉返修 |
| 472 | `eb22e4d385a0894439d1f2e82793bfe137a8b18d` | `a546292561c67a3223263114300fd999cc74c336` | feat(world): 建筑合成器粗糙版——程序化六层拼设施（R5 实现 + R7 LAW-5 一事实源修复） |
| 473 | `3f0985e7e30c06de708611976b52a20f5389e5e1` | `6d7daab7fb455b9b720bab5e03346e4d97bc9faa` | chore(stratix): WIP task_1797091796106_3 |
| 474 | `cebe2417f44537f2534d47e2d62f3d094ba997af` | `ea42b16ac0b2585bf06f7cd4b40016666b4f55f7` | feat(world): unitPoseAt 投影 + worldAt(t) R2 返修——捡回上轮实现并收编越界合同 |
| 475 | `12412b6ec093512a9752d856dcc74eec436b4ea9` | `1ae0c9f168ca83e05c7c72b77c36f10e969bf1a8` | Merge branch 'stratix/task_1797094263180_17' —— unitPoseAt 投影 + worldAt(t)：位置纯投影（不落库）与回放 w |
| 476 | `fa168453773b9bc833cc39492f60e416b6c718fb` | `58626bf4d6da19da6d2bdcca807006030e3d966c` | chore(stratix): WIP task_1797104160370_10 |
| 477 | `36870ef4f79b20e7b515e863e20617731d34623c` | `ba43a77cf084e6a43942eecf769bb4099b8453e0` | chore(stratix): WIP task_1797109632166_35 |
| 478 | `3e570cfdb10221e34dc1d744bc9839f55fb4287c` | `8f87df8f29320bd88a393c6a49a80c79d5fc6484` | chore(stratix): WIP task_1797114674177_65 |
| 479 | `f432b4f755a57bc5db320fff40269ac569e5cbf0` | `4ad5513b7482deeaa47187d6c5c0757edc3edf18` | chore(stratix): WIP task_1797116562194_77 |
| 480 | `6f4829b7a8814039c10f0b9f83f51ba09d00c970` | `d14e3c32bfd7dfd0a4378ddefeadd78e188ca73c` | Merge branch 'stratix/task_1796646958234_2' —— 底栏在办任务口径修正：currentMission 只认非终态且已开工（confirm |
| 481 | `5b11135ff02d29a53cdd42ce661815cb97a865f2` | `eff5a0ffaf20d6def201c7bd75928eb97d667acc` | chore(stratix): WIP task_1797153002718_14 |
| 482 | `1685d089748d102b7d19af1488ba6d066aab44b9` | `816135dfcaa0c17f51f616311968915f9ad45c35` | chore(stratix): A 侧渲染清理 R2 续作——四条缺陷验真 + 修好上轮红测（task_1797154994290_23） |
| 483 | `4378e38ce0c7a597b4928f3ef2ce21e68a9e123b` | `3d137d58e6302a0533d16b51786183de9cf9db97` | chore(stratix): WIP task_1797158869514_18 |
| 484 | `88f14b5f14cf562b20216bd67a22383d64042dfd` | `4036ab0cc54879e67d5e27626d9e24c823b1f11e` | fix(stratix): 接通小地图共享 MapBoard 读口 |
| 485 | `ea1f20400f2f4407736583816723fa05da99db70` | `865d846b99792f351a55f918193b9a07feec10cc` | docs(stratix): 留存共享 MapBoard 三档 AB 取证 |
| 486 | `6e08b773febf6a13430941821d769affaa7a679a` | `58664a40296bd4e4cacf8c63a659eb27416a1e36` | fix: seed session polling failure handling (task_1797165754807_6) |
| 487 | `588eadef3346869018b2be0d712fc946beee5e82` | `82427a57401a4db4c64a79826e96c41eee549a9b` | Merge stratix/task_1797168148552_12: P0 会话轮询 404 风暴修复——404/连续失败 8 次即停并标 unavailable、指数退避 1 |
| 488 | `60feb5c659b90aa9d92e9184a2190ce853717d88` | `8af123688f7437358c6a6d6f9d7d4bf31e7e9a51` | chore(stratix): WIP task_1797172338641_3 |
| 489 | `ff410f3267bcead8422c69ec7cadadfc5d259bb8` | `313d84334256c29ba3ffa4a0511a22f83d11663a` | chore(stratix): WIP task_1797175679268_3 |
| 490 | `5815fbb19d25b244ede7f581ace5fad2e2c3df64` | `c3751b049d389f1fe8ef7e5158cb5f29e0c6f08d` | fix(stratix): done 单 status not_found 收尾——剥离 src/node_modules gitlink + 修名册下标断言（task_17971 |
| 491 | `3f4e8fcd7552f9394071d5b3100b53a7cdc2ddc3` | `dbe4e89be9baf9906092071e605bf4a39b926ba6` | Merge stratix/task_1797183428459_44: done-status R2 收尾——mission_status done 单 not_found 根因 |
| 492 | `8d4980f004bb223fb9640a1ad336f021d8bed0ca` | `e1e48ff51d6f2a222b1c11e88285ccc8b22cf6c9` | test(task-board): 消费方断言同步 owner 拍板口径 A——## 标题行逐字保留方括号大写标签（task_1797199111114_3 集成补齐，无逻辑改动； |
| 493 | `0120a59e9f2c0e812b2a47217872ea49518436e5` | `5ab7f1f4eb4f12db79d5835b2c5a46ac0f339faf` | Merge branch 'stratix/task_1797199111114_3' —— deriveGoalTitle 增 Markdown 标题逐字分支：只剥行首 # 不截 |
| 494 | `a4f7b55e4c76a5a004b3cfd472ad6c7988320cd6` | `2b221ffd34a1b0bf14883965fcba735840cf1432` | chore(stratix): WIP task_1797200489517_9 |
| 495 | `c2a91e7d2bb1d26a6a42b9e8fffd56d8bd4024e6` | `2614d635f0bb61d434ae665ea0d76f33d917b16b` | fix(onboarding-tour): 窄屏聚光几何三口径（目标不可达先滚进视口 / 遮罩按视口裁剪 / 气泡夹回视口内） |
| 496 | `9a5ad0a011b229aa20fda3e75e96dff76e48b9f9` | `6aaaa1d969061bfde1ace44416afeb725f8bb3d4` | Merge branch 'stratix/task_1797203120291_23' —— 新手引导640px窄屏聚光几何修复：目标不可达先滚进视口/滚不动退跳步口径，遮罩按视 |
| 497 | `9bd2270ce682dd0c13944285d070b13589149b30` | `ecfd909455551d87543d0a71f62699bdcb665f7c` | feat(world): MapBoard 布局溢出收敛（usedRows 越界 → 单页扩展/分页）—— task_1797208212809_39 |
| 498 | `50a6be760344a3632c036ea8fc0d09338205de08` | `ea6c5de4a52aab22674a6177e01ab2829da26ebd` | Merge branch 'stratix/task_1797205767669_33' —— unmerged判据方向修正落地：merge-base 对照当前基线 origin/ |
| 499 | `307613c60b34cf32cbe92c3bf49fb87b3e547bd4` | `1cc8970c4322420b9f4080796f3a36d7b9e01cdf` | Merge branch 'stratix/task_1797208212809_39' —— MapBoard usedRows 越界收敛三档口径：首屏逐位复刻、单页扩列/扩行（ |
| 500 | `2ad652d4333603a3d8d9ba3d0e8bd23acdc097c6` | `3e9097e9a3c5c79e1924124a664d3d577e6f85e1` | feat(world): 远程模式补任务事件气泡——快照路与事件路共用同一份判断（mission_1796617749529_82） |
| 501 | `f873e1c42162a4d91b273117ed665a8831359ddc` | `2cade88250d0673bd8d5f3c43d2d495bff68a2fd` | Merge branch 'stratix/task_1797209582192_45' —— 远程模式补任务事件气泡：快照路与事件路共用同一份判断（speech-trigger  |
| 502 | `6b41e786c4efd67120c2a189bb93f916b0cada41` | `c6ddb95f8619f937d256ccbd9d59aff2bc1ee9f5` | feat(hud): 项目抽屉打磨——「项目」按钮归位品牌位右侧 + 残字/投影/读屏三修（task_1797214550031_62） |
| 503 | `129173b1170405e071eb54334bcdd176a91ef319` | `3eaba13d9be0068e4faa50dc31fab81776b0de64` | Merge mission_1797213817812_65: 项目抽屉打磨——「项目」按钮归位品牌位右侧+残字遮罩/投影/读屏三修（task_1797214550031_62） |
| 504 | `53d71e0840b7b23cc738a32c1c73dac2c6f922dc` | `905d349e3456bc147c20562cc6abdfab48b8a0fe` | feat(hud): 会话面板历史抽屉接入阅读列 —— 历史消息获得真实 markdown 渲染（task_1797217288789_5） |
| 505 | `f3eff78185a1665bb58165fa5eb37c61580f7b21` | `fe306621b6fb29cea6585f4a1fbc7f5b487117a1` | test(hud): 历史抽屉接入阅读列的接线用例（markdown / 合组 / 时间线 / 动作 / 窗口化 / 滚动记忆） |
| 506 | `695ba75ada2005caff3f020557579f3b5ac0f414` | `267bd76fd061320d820cc4ee4f9b0c3fc26c7eb3` | fix(hud): 任务看板面板补不透明底——区段缝隙不再透出战场画布（R2 mission_1797217185263_4） |
| 507 | `6eaa825b372e939e23375888cdb2c456340b9aab` | `337fb6778ee70c180f2d4b087daf3128ef4fa714` | test(hud)+docs(reports): 看板缝隙透底 R2 —— 样式合同回归 + A/B 证据与报告 |
| 508 | `682295076b580fbbce21bf1118293d1e5159ffe6` | `a8b97f8673b7c8a1be13cc7edb147299630043f0` | chore(stratix): WIP task_1797221265946_12 |
| 509 | `51ba732c02d21b0fcd2cd2181a5a2adfe355da4d` | `28a7f02a8cca835107699ba63b4c8ca37b9b54c9` | Merge mission_1797225416745_18: （R2）窄屏左栏高度约束——clientHeight 1214/1284→1020 收进视口、栏内可滚、派发可达（捡 |
| 510 | `088adb73555b38e0e9c2c050c0585b30276dfe85` | `a1fb5ee0a440a9c1db91cb6ed7fca0313890d9b9` | chore(stratix): WIP task_1797229384787_24 |
| 511 | `6b0026f8fef992482007f892a84e88133ac62e92` | `4c6890b4a3919f76245fc5dc13fa09cd8b592870` | feat(hud): 640px 窄屏下看板/会话面板折叠成一行 + 战场最小可见区（mission_1796617749565_88） |
| 512 | `1142230c61e05e604a74d7d9dcc78dfa80d89735` | `ec336b7f170d867bcc4d989098a0542118fa4c98` | feat(hud): 窄屏战场预留带改公式（视口中点 + 单位精灵半高），盖住跟随单位本体（R2，mission_1797235389754_46） |
| 513 | `ec62ec93896729ae7a1c43a803b466fa4263b4d4` | `65af5dca172a2c821705df444c3cceb7a98b5bea` | chore(stratix): WIP task_1797244944220_6 |
| 514 | `12a9b446b75a3d563ef03c6651a03057f8418de4` | `f394d16ea1b2e9e533d8dccd092921c690111435` | chore(stratix): WIP task_1797248226109_22 |
| 515 | `05c6b260e6016b1a3384136d3ef79406210d3733` | `17a75edd72b4d3911b879d0f3dc1f2f470f41749` | feat(task-214): 落地契约⑦⑧与小镇回放闭环 |
| 516 | `c2dabe0c95a4a9926823c21a15166d30fd63e892` | `1812d69d8c9d603cbb9f1e79ca40a21cd5f867d1` | Merge stratix/task_1797255319629_41: 前置门 R3 收尾——契约⑦rejected状态机+契约⑧dependsOn投影+小镇回放闭环（衡镜/ki |
| 517 | `a25b957f92efcbd765f6e2a53a935a86a2f61a2d` | `6cbd4d1d31c485743da5ee82b409142a5a25bb87` | chore(stratix): WIP task_1797248631889_28 |
| 518 | `a0b7c273970c1402f5a218d1939a3fd22fee87b4` | `738ecbde3acddfbbb4485c606c3df03d4e2a6aac` | Merge remote-tracking branch 'origin/master' into stratix/task_1797257811653_48 |
| 519 | `6d13224381e1ac7cb3380f37c5ae6e378bbcfc88` | `1a24ac48e5f52628022c4703480e1a59afdf8ccb` | Merge stratix/task_1797257811653_48: i18n settings.locale 入册三件补齐+捡回 task_28 locale 域 WIP（试 |
| 520 | `d8faa57ee97b5098d7ebcec5f404076fbb076ede` | `a9f52573efa78a1166e9f062c5f01b1e5786c8c7` | feat(task-214): 集火加一轮补「角色自身冷却」闸门（§九-⑤） |
| 521 | `e28eb8b0a05162e21fd0104d0786e13477a475bb` | `cc9815603d27d4842e48979c5a78d517ac9fe7b5` | feat(world): 像素宪法 world 侧常量门面 —— 网格规范引用 core 同一份、窗光昼/夜两套、零色值字面量（task_1797262065908_56 第二块） |
| 522 | `7be7f93b2522f29d24d286cef78cf3ba0f2b46a0` | `c9a15e1dd3dd17df72256da1e973cf11abffca7b` | test(world): 像素宪法守卫测试 10/10 —— 缩放档合法性/窗光昼夜两套/四态键齐全/色值引用同一性 + import顺序修正（task_1797262065908 |
| 523 | `f77760fe9f74b465db09b9dc88d6772cc2e53cd8` | `c769690e9c1ecf66494e1ca364a177c734fd7a44` | Merge stratix/task_1797262069402_58: 集火接真实加码补「角色自身冷却」闸门（验潮自报 MiniMax-M3.1-Flash，mission_17 |
| 524 | `d7ed605b7ef54f7b5b8e3a238a38b6dd17a2bb9b` | `47b79f9ea49c79f5ebe2866e16469b9d1195d62e` | Merge remote-tracking branch 'origin/master' into stratix/task_1797262065908_56 |
| 525 | `6d0a92a4d298153316404a0a2e8c98c0bd4a307e` | `b51b4ac442724852a5604892b6627a834fcceb5d` | feat(stratix): centralize facility station vocabulary task_1797263227873_61 |
| 526 | `472cbaca9750512ed5db94596f8f2b57dfcd2477` | `a76dc3279b58c6b3a6d0db9784ee9ae851af96ce` | Merge stratix/task_1797262065908_56: 像素宪法 docs+world 门面落仓（负暄/qwen4-35b-a3b，mission_1797259 |
| 527 | `6c42a472e0cb59668dd8288c4f86a8ed0d126b6d` | `25fbb3da09ebb80a89ddfff25bdc8131fa0960fd` | Merge remote-tracking branch 'origin/master' into stratix/task_1797263227873_61 |
| 528 | `e1f1ed466c586e8b578d7f31072aab5925b2116e` | `9ece4c28dc3dbcdb12424373c4d9fad856ace526` | Merge stratix/task_1797263227873_61: 设施语义词表——设施×kind→工位语义落 src/core（衡镜/kimi，mission_179725 |
| 529 | `f865de1205c378707f844389693fea9b2ccbff10` | `d54bc617edeebe04d71aeb177a4932bdbd379cd1` | feat(hud): 战场审批门常驻入口 + e2e 用例搬进 hud 域（task_1797267488127_85 · mission_150R2） |
| 530 | `35340d42d7391f86d3c45f8c9f422b2447a51b58` | `5a2d15f253191c60f2521f098cf932f612fd4a83` | feat(building): 配方 schema + 版本字段 + 纯函数校验器（D5/D6「配方=数据文件」） |
| 531 | `389de61ebde7b5d91cc789dcd5b82fcf62f66c68` | `1c43ffa08db01860fe14a4ed86c727e4551037ef` | feat(mission): 崩溃改判的接线面（task-service / main-entry / mission-report / stratix-service） |
| 532 | `d9910ed715132c918f6234b33f7e252478d1a5b5` | `108f00c1793ac3958d81df516c37f8bb57b745f3` | Merge stratix/task_1797267447128_81: 建筑合成器配方 schema+版本字段——src/world/appearance/building-re |
| 533 | `13614981a0cd737bac47f59406b16bd8afcf705d` | `7947f8b16dcd5c70d9e6c2957d4160066b0422ea` | Merge stratix/task_1797267488127_85: 战场HUD审批门常驻入口 R2 归位——awaiting_approval 清单+批准/驳回入口落 src |
| 534 | `d55cfea573c2a7f05f3e6b600929ebe40a241d32` | `0d9b1e09a8d8e38f74c0741186a09d499ad8edcb` | feat(building): 程序化渲染管线（配方→部件→像素→PNG，D8） |
| 535 | `90db55fb2357f7cd46ecd4e905dd8da076f4bacf` | `cf2a5e993d0a0cd08a3cadc0f45b410c97d561c8` | test(building): 渲染管线守卫测试（确定性/版本键/坏配方拒收/像素宪法） |
| 536 | `b250aaa1a0ab26853c82eab60b285d481c4e3361` | `c2b7d74529ea7bd42f26d1d418afe2ef66e83b1d` | Merge remote-tracking branch 'origin/master' into stratix/task_1797268131392_88 |
| 537 | `af032525ea8f00434d2db87440ae093b41b88786` | `902fb1e5baa8708983fbe1754955c3a3ce5042b5` | Merge stratix/task_1797268131392_88: 崩溃类failed覆盖绿postMortem应落awaiting_review——引擎判据 cli_cra |
| 538 | `51e226ac666ae9e1e3a4789fdb2f1449089b0950` | `b75350378093416b6747adaefffe3bc5ffaa0003` | Merge remote-tracking branch 'origin/master' into stratix/task_1797269887015_99 |
| 539 | `375af566ddd89ea2d66fc4bda3f79eb7350fd11f` | `d5858aede913b8ef4dc1da7e762d478b08347ba8` | feat(stratix): project running units to facility stations task_1797270741536_107 |
| 540 | `3f656858591e13811f6cf5746e8ee6191eda3c1f` | `2c77eb8b0a94801355899c5a87c4a6e514b18060` | test(stratix): pin station projection and awaiting position task_1797270741536_107 |
| 541 | `653a767abbc3a17a85e386f66d7053639d458a78` | `0a30783ef5dc1cac6ec7fc501589091ee8451f7b` | Merge stratix/task_1797269887015_99: 建筑合成器程序化渲染管线（D8）——building-render-pipeline（配方schema校验 |
| 542 | `419acde899db01c2dad5557395fce3e04e04717d` | `9149e94c23f53bab6b99395f502c8c73953a918b` | Merge remote-tracking branch 'origin/master' into stratix/task_1797270741536_107 |
| 543 | `2c02677e12277465fb3bb683ee577cfae04edcab` | `b808730d510600f5d871ed67fd05375c37df27a8` | Merge stratix/task_1797270741536_107: 位置投影·设施内工位定位（D2 R2）——pose-projection 增设施工位投影：running |
| 544 | `ff37c4813aaf92998af7dcf192bbfa96526bcde5` | `0ebaa131955e21f62cb26265446b40526de86eba` | test(world): pin idle placement without roaming task_1797271711630_115 |
| 545 | `d4a78c40355d35cf2051c96762f37f70d8881af9` | `5bc0bd18fab042164bd04510d5cbf63a6e430fb9` | feat(world): reuse pose projection for live idle placement task_1797271711630_115 |
| 546 | `713fbafe97a377171bcf1c52eb12cf4225e4608b` | `770969eefdd58acf22c6bea340257e3fc373c2ed` | feat(回放读取口): worldAt(t) 输入补全——task_timeline 全量读取口 + 手动摆位 pinned 落库读回（mission_102） |
| 547 | `a5a495f60d1be6332c268deafd3bfc3ed2ea8ad6` | `577092cbd75ca57ba75ef87ad7909088a74c6cff` | Merge stratix/task_1797271711630_115: 空闲视觉语言·禁随机漫游（§十一）——删除空闲随机漫游路径，idle 落位复用 pose-project |
| 548 | `69ccc43ea9e4ee728800dfc0d56e209f36cfdf40` | `67628280aa0d41b47dff6c955943f4a7fa062904` | Merge remote-tracking branch 'origin/master' into stratix/task_1797272497602_119 |
| 549 | `3cd345e5da30b419cd748e0162051366e7e289ec` | `db441f1a2f79544e87303b31276feb3ccede0b80` | Merge stratix/task_1797272497602_119: worldAt(t)·读取口——task_timeline DAO 全量读取口（上限/截断沿既有纪律）+ |
| 550 | `80c0818d67434b7d70d371434924dc6c2bcc5118` | `3eb2e6a452acf6c02bf8d0d60ff2b14c74f5b38d` | chore(stratix): WIP task_1797287014854_12 |
| 551 | `b412138f34df99123898b1deb93dffbebc836e71` | `95c969c626b0db7ddde943d8113e24223948569e` | chore(stratix): WIP task_1797290279638_3 |
| 552 | `e5b76dbafb77d94809759d937fd2f3e5662e7d47` | `0ee6c9a2e0a86c07e39e874c59ebc766cc802f41` | Merge stratix/task_1797290279638_3: 状态视图只渲染当前+新投影回放一致性（§十/§十一收口）——主屏→单位卡装配边界过滤终态任务（main-sc |
| 553 | `dd0aa2d7a19451e259bd9760d780d9b86aa275f7` | `d8ae991d2207c8ede6ee846b48af7a876e30f3bc` | chore(stratix): WIP task_1797297457670_6 |
| 554 | `6ce8f393750398ed31c628f77f16326af13fce43` | `ff9484369f60ee97106390fcb4c460ae9c3b2e76` | Merge stratix/task_1797297457670_6: macOS 平台兼容 R2——套用 R1 存证 diff（负暄/qwen4-35b-a3b，mission_ |
| 555 | `f9991db21faa5743e027123135e7d4876c3d5841` | `6be700d8e97402f712fa2f6e3f15829b5f01466a` | chore(stratix): WIP task_1797294485098_1 |
| 556 | `bcbb0a39562d6c4162b3767a0fd7e1c4b9be4004` | `c7b4210955a70624ab96b394e2d87f58bc95772c` | chore(stratix): WIP task_1797298183459_10 |
| 557 | `2fb22b716d4d4c3f866843c5c290b90fe78f0373` | `16ef5f6a1314dc7cf2bd13fc79a53a7cf8ac4c82` | Merge stratix/task_1797298183459_10: worldAt(t)纯函数回放+快照兜底优先级 §六-② R3WIP续作+R4 收官（试锋/dsh glm |
| 558 | `bb5a3ac0ec9000dafd16414d5a0b4985df6efa91` | `0dfe02d4736e5576c359ba2d697dcff83802f853` | chore(stratix): WIP task_1797318461179_25 |
| 559 | `a2ff7fbfa4d7b5b21c3a8698853945ab0f64f4f0` | `873f3e1d231ba7ba32db8167d777c2cde43def34` | chore(stratix): WIP task_1797322398086_4 |
| 560 | `eeae069530bc04fefb764c01db2cc3dd5b8b31eb` | `36c8dc593e641cb85d4561dada8f83ede0007617` | refactor: decouple static facilities from task phases |
| 561 | `2ae169f09d96c8f034553bef0e2e6db6a35da29a` | `39d28c56b45679c0a6972ba25751b92983bc6de1` | test: restore D1 cases with static facility assertions |
| 562 | `da52a32fe1820888733e7e7354c27ca328ebe0c5` | `c07f54d92d41394764909cb93d0c4a1588c97528` | fix: refresh building composer cache version |
| 563 | `b3161bb4cb0f9bf86ead4610974784d0f08ed8f1` | `476907e0e15bca6b72e1bfae9fbabfd3c373cdde` | chore(stratix): WIP task_1797349532932_39 |
| 564 | `c25a5cdaffcb84f00ce3a2624378ec41b4c07f36` | `c380143f9ae94f2204868787511d7f6f479995fb` | chore(stratix): WIP task_1797370444751_1 |
| 565 | `08ce7b0777a80276a4264c71227f36733317f95b` | `3f2808529100b5ea5416af70c6c714de07adeedc` | Merge stratix/task_1797370444751_1: 编组任务确认撤回 confirmed→pending（mission_1797317009199_101，试 |
| 566 | `03ce8813a5d9f00aeaf0d7353be4fea99f474812` | `f190aa519ee52f3e7425d8c3ca99a0438d901b7a` | feat(world): failed 单位固定待命位采用 hurt 姿态 |
| 567 | `68c969d23442f6db776c3e1f1069b54f9428a4f5` | `2807c18e24be3398e05a9c1a2691adeba644d43f` | Merge branch 'stratix/task_1797401552356_26' into HEAD |
| 568 | `fc3d772a86e6b4611d8b2552e4ca128f9e938052` | `3f17458006991944d2767826ea04a5551b2d8a87` | chore(stratix): WIP task_1797423991219_21 |
| 569 | `844bdcb3a8f09fa427db411aa2ddcc00ef603eff` | `7e4c2a9a006352586e7463f5fa4efe678c3350a9` | chore(stratix): WIP task_1797429771733_1 |
| 570 | `dd5db420611256644826086469971a8f1ff3d119` | `11c39a8f8ffdfe4d87654486bd65695179dd92e0` | chore(stratix): WIP task_1797429806506_3 |
| 571 | `ee247d7c5d3ecd14fd5716939b399461afcdda12` | `93dbf6045758bfbea523cf2ca2460711c00231ef` | chore(stratix): WIP task_1797434528762_10 |
| 572 | `63c35d23ea39bc5a751f2e0a50154bac8dd6e7e0` | `085c39edb03655af981f1bc868fc9f3ba1725ed1` | chore(stratix): WIP task_1797434559915_12 |
| 573 | `f95047cf47c27209efca0180d4560f5027e87d68` | `e1bff91101ed3e515886431ad99bfcf4315dc40a` | Merge feat: 演示模式 M0 第二刀——修通真机链路+一键演示+A/B 取证（mission_1797434495801_25 R2，观澜/CC，39 分钟，R1 tas |
| 574 | `282ac09a17c226f03122c6717eb66cb6f5e6edaa` | `e82074a94aee38eab2e7911afce444ede94176fe` | Merge feat: 任务卡片+泳道编排视图第一刀（mission_1797429711317_16，织云/CC，55 分钟，idle_timeout 精确收口=R2 看门狗活证 |
| 575 | `99353273d5538504c57754a809f678d866d692d4` | `ffbaee0d8cde268c1a280affbaf013486bb90fff` | chore(stratix): WIP task_1797438716676_3 |
| 576 | `150b8a796e627ea5ceb37aa110be6f70eaf00600` | `e899a9bb28081c7b77dde64891df3fbff116e811` | Merge feat: 泳道编排第二刀——时序轴+依赖箭头+图例+面板拉宽（mission_1797438645535_1，织云，14 分钟）：swimlane-timeline. |
| 577 | `17326ec451b6368cb5b58d28ea2ae76c1f76b7c5` | `3b12ffa7209a81c5f5dfc214da83063b79d7bae8` | chore(stratix): WIP task_1797438685619_1 |
| 578 | `93815362cfb2290ef99bdf750e11ce12ae8a17bd` | `743e2c2c4e53edafcaf8493e940e41418121d1d8` | Merge feat: 演示面板可读性打磨 P2 债（mission_1797438645541_4，观澜/CC，32 分钟）：辅助文字对比度 2.81:1→6.70:1（--sr |
| 579 | `0d3d2adafe31bf24ee12ea24f0e5b6fb43152b1f` | `47b8e202be22e57b36b7930343cba40dbfc9122c` | chore(stratix): WIP task_1797441293405_14 |
| 580 | `04be2ee3376398d79a38561b3e7c48e9edc04bfd` | `66fba657682c7a876edbf69befaad05a4c50da51` | chore(stratix): WIP task_1797442490915_3 |
| 581 | `ac499e0a2ef32230282581fa9284f8dfa5a26297` | `a507c3291f7d3936463537ef51ae0fa4199e3041` | Merge feat: 泳道三刀——列头段名+返修入口（mission_1797440648643_17，织云，10.8 分钟）：swimlane-timeline.ts reso |
| 582 | `5c46b9447ab1816542196774bed13333d192bb0f` | `cd27937e4264cdb8d06c64ac044ebc554e2dd7f0` | chore(stratix): WIP task_1797442487666_1 |
| 583 | `e82b2e885a8f4cef45d626174924f122dd1b922f` | `5077fcc3beb3205302eb81db3200c18a2c68122e` | Merge feat: 一句话建队最小闭环（mission_1797440650507_23，试锋，28.4 分钟）：team-intent-matcher.ts 意图匹配器（§2 |
| 584 | `81c07710db20ed118aed7da009d87a2a15d15f82` | `3cd0006734eb5edc58b24b9f8c9e48f4dd1ac9ab` | chore(stratix): WIP task_1797444857203_15 |
| 585 | `95d03e6d602f032b7d85906baddeb56331d232da` | `bb64d7eaa3d70c083767725ca67b6cf2809cd1d5` | chore(stratix): WIP task_1797448002675_3 |
| 586 | `df1069a93f967207d75d3c0b9c387400a22c2b9e` | `8167338d297112fc86975dc3bee2dca5911efd24` | Merge feat: 任务看板筛选 chips（mission_1797447938133_7，织云，13 分钟）：看板头栏下新增筛选条——项目/Agent/状态三维 chips |
| 587 | `68ccaa96a128a517a5dddf859ee8166bfa66988a` | `15ed9e26bdad2644497337fe246fc9a271294c7c` | chore(stratix): WIP task_1797450530609_11 |
| 588 | `978a28da2b071e17eaf411c757f9ba7e7c1b1b59` | `ddae678abdcbd419cefda7d13b66c23f44080e72` | chore(stratix): WIP task_1797452793724_17 |
| 589 | `a88e2ac1cc3f2953c6d7293284023f953311ccd0` | `7ba7f7ac6ceeceb2203cbe180fcce79dbdca9d22` | Merge feat: Agent 兼容 P0 收口：HUD accepted 审计合规落盘（mission_1797452716150_25 R2，按合同收割 WIP） |
| 590 | `094494145d181e9f76b25496a0da8e21712d3e72` | `594a81e32446bd52115ac4e4e851417df3717573` | chore(stratix): WIP task_1797464840163_27 |
| 591 | `c9de035d77fa51a0da74e51367e84c3e950773e4` | `a34f57f18297844c67d3daf1f785f7dda8c84fdf` | chore(stratix): WIP task_1797472595468_44 |
| 592 | `cb555155fe67aea0e13d4e2c6a39aca38f04c588` | `cdc5e037c815d9a63ca728a351d9a6ad61b88938` | Merge task_1797472595468_44: 像素宪法重立 R2——GBA 画风纪律五条+开源调研（mission_1797472572423_141，试墨/minim |
| 593 | `6c9463ca3a4319bfaf618d605837a2255f84f4a1` | `22fcf2805f24817b6d2f21f063795ff885e77d77` | chore(stratix): 通道病真自动改道 R3 收编：接线与测试落位（task_1797475772794_53） |
| 594 | `3265bb61527a4f8500180857c1a1ca31ea520246` | `5db8196cc4a0a0163ce8de60f83f84db5f4fa1cf` | Merge task_1797475772794_53: 通道病真自动改道 R3 收编——接线与测试落位（mission_1797475749339_153，试墨/minimax） |
| 595 | `e8058cce824f6a68069ecb8ab693e6c46ea1355c` | `11f9ea81bb808b953901852170708037c06c4379` | chore(stratix): WIP task_1797500646940_13 |
| 596 | `9385b21c194de8a7513ff9730867ed9c23fdbb5a` | `5766583e92deae412b0cf84b2a42119d24282d48` | chore(stratix): WIP task_1797517271044_95 — 队形/护栏由模板规格生成 + 守卫扩展 |
| 597 | `d549e3aefbd58992a5770859be3c09d83cf19783` | `60449c7d03e4b25a81b5e56ab125f9eb16310357` | chore(stratix): WIP task_1797517045457_91 |
| 598 | `d1080b9555d65a071ba012b326038262230996a5` | `b01b61dec93f65c48e0645b2755bd00e19885f0d` | Merge branch 'stratix/task_1797517271044_95' |
| 599 | `fb1bad54ae961a8266339cc4983d11682a58f266` | `48e3ddc3e0da0f6dcc565cf3e77089a2b947b567` | chore(stratix): WIP task_1797518886998_112 |
| 600 | `3cea82acacac2ba964d1072b3c622cc9aeb3aac3` | `8dfffe6268dcee0de8f8ff98842264db528c4ac2` | Merge branch 'stratix/task_1797518886998_112' |
| 601 | `f9086e718b08afef8654c161795b0a058751b39d` | `011049a9bfec5862319689019a1223df93d6124a` | chore(stratix): WIP task_1797523673479_7 |
| 602 | `9a24b7369c2b9fceb56725ac3229919b615d5f9d` | `c252542ff9b730cb156176ed2068c88d2e8dc041` | chore(stratix): WIP task_1797523673479_7 |
| 603 | `f447b7527267d49773ee96cbc0effbc9e631f40f` | `475a39674f469cd242a56c5ca94ea95334787f4f` | Merge branch 'stratix/task_1797523673479_7' |
| 604 | `d2fc305e94dbfccb524d7d428da3a02821990eb4` | `317a8b150a20da1ed7b1d109accc58ca7a67e8e4` | chore(stratix): WIP task_1797528781993_4 |
| 605 | `7560e7da0d4e7f12f793935be65532a844b604cc` | `74e757235fea3ee60ead08d838e2a5f516be4266` | chore(stratix): WIP task_1797530690518_1 |
| 606 | `7b707cac5ea7394f6d265cdb12532032c5099d25` | `3e26c8a37bba68db12ab5ff6e335dc9610538935` | Merge branch 'stratix/task_1797530690518_1' |
| 607 | `f66fc924301387dee8ca71ce95da6a8b0e219f39` | `9a776c2bd3d8b81ce9e6d3d21e0db3a87f4c90c7` | feat(stratix): P1-4 custom dialect 全链接线 R4 —— stdin/watchdog 真接线 + 三字段持久化 + schema 能力纠偏（ta |
| 608 | `4bb0844da7b82ea026ca2c6f30687ca2cdd32ef8` | `d0cc10ac6296d3c2af53563fb1c9356d25dc809c` | chore(stratix): WIP task_1797544120890_43 |
| 609 | `b724cffa320f650885a1ade3253fade621497d84` | `56d700e0d466b7f9d015d65241229c9f27122764` | Merge pull request #204 from stratix-rts/stratix/custom-dialect-r6 |
| 610 | `49250165cfbd5efdb8429735d6f514a73ee28b4e` | `abb2d7a8adb8365dedf78d0ecbdca426b6ee70c5` | fix(boot-probe): 登记 @stratix/contracts 仓内包别名，boot 探针与类型门禁转绿 task_1797564032057_29 |
| 611 | `5d6bc0a9b4e8083604faf09d21258c2e36156de8` | `33ada0158fbc34a88e20f66b2b0a2024391961d0` | chore(stratix): WIP task_1797579121501_1 |
| 612 | `77f8ab7c2a8ca0eb9695705463c27a0297f5f1a8` | `fcc99f63caf0bcac7c60b8a32fdb12fb31ac755e` | chore(stratix): WIP task_1797584415990_20 |
| 613 | `02ab613421cfa51ffc495da706fe1d3934eb721d` | `aa231c1674c23ce62cb4ac24b2d85a2652ad20e0` | Merge branch 'stratix/task_1797590182143_4': build 双红收口 R1-R4→R5 全链落地（继承 a57c1e86 构建修复：tsc |
| 614 | `753156061399d13e34433dc1ada754afea33dacb` | `3d6970cd49b9eb2ec57862dd1be81f333856362c` | feat(spike): LOD 大地图远景 spike R4 —— 继承 R3 WIP 完成三档 N 实测（task_1797597438772_6） |
| 615 | `c05159df8bfd931e3cb9399e402ecf40bf9e1da7` | `277fc0197d2835c35d69d7a65ced301796f6c021` | fix(spike): lod-recipe BuildingRecipe 重命名 LodBuildingRecipe（架构铁律 LAW-5 契约名第二处独立定义；正身 src/w |
| 616 | `3b9c54f26072a93cb0cae57c82760a164552f8e9` | `80f9d72befa905c35b20dc917b42492ba9fc5f6b` | chore(stratix): WIP task_1797628041597_1 |
| 617 | `ada680070084018440713f468952e4c725ca20e4` | `e0f7292a32ad6a47fc57a8a9016f08c7099aa477` | chore(stratix): WIP task_1797628041597_1 |
| 618 | `f084310befac0abe5d7f6263082fa8def324197d` | `bf4bf1c9baa02b28054077273bd44de3270b76bc` | chore(stratix): R2 返修 task_1797630827447_16 — LPC 环境③ 浪花真实渲染与报告失实段 |
| 619 | `ed303063398e94ea9c9b9493afc3ff7416b341cc` | `cadf4a826db7493f36cef367eb173a558a3f75db` | Merge branch 'stratix/task_1797628041597_1' (ours)：R1 血统收编。R1=task_1797628041597_1（mission |
| 620 | `250587a80c63944f841a4cd960cf397cac5c1dbb` | `433ba99298f8172e5ea65c96185ef4aa10f75c68` | chore(stratix): WIP task_1797635914111_1 |
| 621 | `478681baf0dabf414534a575223e523977e1e859` | `77e7d2ea5ad0ed0cae734e238befb5706456e43f` | Merge stratix/task_1797635914111_1: 聚合关单门生产接线 R2——组合根注入收尾台账端口+seed 回填（mission_179763589944 |
| 622 | `5782d9661c190e772cd44b33018c26424acb244f` | `106239932fc9ac9cf6523ad5010823feca86eb3a` | chore(stratix): WIP task_1797639092291_1 |
| 623 | `6171e7a2b87e153911efdde48e1d24b0f343c613` | `29f3a99c49287150f22efe9459029852f14983d2` | Merge stratix/task_1797639092291_1: （R3 返修）收尾台账 seed 补种——state 载入后惰性回填+日志诚实化（mission_17976 |
| 624 | `d165847b186841195faf13e92595b784da066a35` | `c975187e2548fbf3c6514e2608e87c968d234a50` | feat(board): 看板/agent list 终态保真 + 孤儿 shell 台账与回收例程（task_1797648174101_24 · R2 合规写域重落地） |
| 625 | `6d3167fd198be005be5523339533137d6c78322b` | `204947455bf2f7ee7a13cf7baf39c8f2d518fad7` | chore(stratix): WIP task_1797667133850_3 |
| 626 | `d1c6854a93a59a3143ab76f6f973ee82df1a3200` | `14ee182da27a15ff6a02ae67fca4c8bc254168c1` | Merge stratix/task-test-infra-r3: 测试/类型检查增量基建（mission_1797673770698_11 / 衡宇；R1 雏形收编+R2 硬超时 |
| 627 | `f1352087a60fbcda6075d9f22ba3b034b18c84df` | `da26f3594d50ce5e900993b616e264e527711b6a` | fix(stratix): spike-scene 类型面随迁上游 .d.ts —— 删 @ts-expect-error 与本地重复声明（task_1797682357633_2 |
| 628 | `9f3e3e89f26624ebc375c97e2b378c8aad257cc2` | `5f937587e2d3bf268952834c733d1a3c7fb790c2` | Merge stratix/spike-ts-split-r2: spike @ts-expect-error 两面分裂治理 A 案（随迁 SpriteStack.d.ts，执矩， |
| 629 | `dd2756b66fc3fed89fd252f3114bbf698a8a0072` | `47ef9e9de2aae6bcbf375f7117ea6f3439a641ba` | feat(stratix): 一句话建队 R4 · 护栏合同落世界态并可读回（task_1797684978433_28 / mission_1797679815521_32） |
| 630 | `ef97118d80574b01fa518928a4f3f0f069efa5ea` | `e345f91a9f824c934730082f9d725ce8d0bd239d` | Merge stratix/one-sentence-team-r4: 一句话建队 R4 · 护栏合同落世界态并可读回（试锋，mission_1797679815521_32 父验 |
| 631 | `aab51c07da7d77ac4ce50adac4422e56c18208f0` | `739c08c23c1eb660e81532881fe710170d32d36a` | chore(stratix): WIP task_1797691693486_44 |
| 632 | `97d16337da4c29ab18ab48a5394a9938c3653695` | `ee84ce832ccfb55ade466c63ef6eb4d8826b8e75` | chore(stratix): WIP task_1797695801906_4 |
| 633 | `（新仓新增提交，无旧仓对应）` | `e47c531a7732aa70ccdd6b3ced2137f29a5dde91` | chore(stratix-world): 新仓脚手架——独立 package.json / README / AGENTS / CI 占位 / dev 回退同步脚本 |
| 634 | `（新仓新增提交，无旧仓对应）` | `2ffd66b7d716a9c1507323816dbb2a3accf1e997` | chore(stratix-world): 不再跟踪 node_modules 软链（独立克隆后自行安装） |
