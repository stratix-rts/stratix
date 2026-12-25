# Gemini 素体 v1 对照页

任务：`task_1798174781449_6`；日期：2026-12-25。

**交付状态：Gemini 标准 4 帧 + 特写 4 帧完成；hunyuan v2 wave 标准/特写返修完成。** 四次收费生成全部成功，实扣合计 **8 灵感值**，最终同账号余额 **598**。

## Gemini 并排对照

| key | 标准 sheet（640×128） | 特写 sheet（1280×256） | 帧数 | 标准/特写色板指纹（SHA-256 前 16 位） | provenance 摘要 | 状态 |
|---|---|---|---:|---|---|---|
| gemini | `sprites/gemini/v1/sheet.png` · [查看](../gemini/v1/sheet.png) | `sprites/gemini/v1/closeup/sheet.png` · [查看](../gemini/v1/closeup/sheet.png) | 4 + 4 | `206b57e01554d153` / `0d316c874a48250a` | `i2i` 双参考，主参考优先；`fanart-gemini-zipzippipe-1.webp` + `fanart-gemini-zipzippipe-2.webp`；梗鲸站收录（ZipZipPipe 宇宙设定），同人版权归原画师；仅内部使用/风格参考，衍生物不标 CC0。官方相似度中：蓝青紫渐变和小型四芒星发饰呼应 Gemini sparkle，未直接嵌入官方 logo。 | 完成；[meta](../gemini/v1/meta.json) · [provenance](../gemini/v1/provenance.json) |

标准档四帧：

![Gemini 标准档 idle / arms / walk / wave](../gemini/v1/sheet.png)

特写档四帧：

![Gemini 特写档 idle / arms / walk / wave](../gemini/v1/closeup/sheet.png)

## 生产规格

- 帧序固定 `idle / arms / walk / wave`；标准档单帧 160×128、sheet 640×128，特写档单帧 320×256、sheet 1280×256。
- 人物按前景归一化：标准档约 120px 高、特写档约 240px 高；脚底基线 `(80,124)`、`(160,248)`。
- 每档 sheet 降采样并量化到 32 色、无抖动；单帧从量化后的 sheet 切出。
- 参考仓与 sprites 源仓只读；参考图未复制进交付树。视觉自查已实际执行，详见 `provenance.json`。

## 灵感值逐笔清单

| 序号 | 操作 | 角色/档位 | generationId | 预检余额 | 实扣 | 结果 |
|---:|---|---|---|---:|---:|---|
| 1 | `image_to_image` | Gemini／标准档 | `Ab65LPs2xZUbZykftjn3sIhckc5t-ZR2FhSjgB9Vq_z4j13saztAcJVnG3di5wOwHpzXkSVy` | 606 | 2 | COMPLETED；目验通过 |
| 2 | `image_to_image` | Gemini／特写档 | `ASu1x0gXPumAQfDkldtc1zezZe292w7mSBIlBLc2RSijh14yuFSn2X_lVkzHuVf54aAKeyDi` | 604 | 2 | COMPLETED；目验通过 |
| 3 | `image_to_image` | hunyuan／wave 标准 | `AbO49OCsoluw7TXn6na4FqxjKE1ybmfVboxMjEHRPlR5iy7LOnToiVyL6QozVNOY6BONQFGf` | 602 | 2 | COMPLETED；手部完整 |
| 4 | `image_to_image` | hunyuan／wave 特写 | `AUtWt-mt7H_AOKLBpNj8Z8n0QmAgTVBKAEL5I-T0lncU-bOYYfC33y-Z23tGT8_aBHFVx8DN` | 600 | 2 | COMPLETED；手部完整 |

**合计：8 灵感值；Gemini 4，hunyuan 返修 4。最终余额 598。** 首次 Gemini 标准提交在客户端因主参考高 288px 被拦截，未创建生成任务、未扣费；等比放大上传副本后成功。

## hunyuan v2 wave 返修摘要

- 原因：owner 目验原特写 sheet 第 4 帧手部裁断；父会话确认内容 bbox 未触边，判定生成源姿态缺陷。
- 新指纹：标准 `a810296188ea2613`，特写 `fff875caa8e118d9`。
- 两档新 wave 均已实看：五指、手掌、手腕完整。原 idle/arms/walk 单帧哈希不变，sheet 前三帧区域逐像素一致。
- 完整记录：`sprites/hunyuan/v2/provenance.json` 的 `repairs`。
