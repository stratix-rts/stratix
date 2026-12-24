/**
 * 文件职责：根端点 `GET /` 的**自描述清单**（discovery manifest）。
 *
 * why 有了它（owner 2026-12-24 20:24 拍板）：服务起来了，别人怎么知道它是什么、能接什么、
 *   要不要鉴权？此前只有 `/health`（探活）与 `/api/**`（业务面），根端点是 404 ⇒
 *   探测者只能靠口口相传。先例：Kubernetes API discovery（`GET /` 列出本集群的 API 组）、
 *   `.well-known` 模式。
 *
 * 口径（三条，逐条都有出处）：
 *   ① **只指路，不重复工具清单** —— 工具清单是 MCP 握手自己的事（tools/list），
 *      根端点重复一份就会漂移（两份清单不一致时没人知道哪份对）。
 *   ② **字段值取运行时真值** —— 版本取本进程 package.json、状态取真实启动相位、
 *      路径取**实际挂载**的常量、鉴权取**实际配置**的结果；不硬编码假值。
 *   ③ **两副面孔，同一份事实** —— 缺省 / `Accept: application/json` ⇒ JSON 清单；
 *      `Accept: text/html` ⇒ 极简静态状态页（内联、几百字节、不引外部资产）。
 *
 * 术语：协议面 = 本进程对外暴露的接入面（MCP / REST / WS）；能力概览 = 面上的粗粒度能力，
 *   不是工具/端点清单（见口径①）。
 */

import { Router } from 'express';

/** 根端点清单的构造参数（由组合根 src/stratix-gateway/index.ts 注入运行时真值）。 */
export interface RootDiscoveryOptions {
  /** 本进程 package.json 的 version 字段（缺失 ⇒ 'unknown'）。 */
  readonly version: () => string;
  /** 是否已完成服务启动（false = 仍在启动相位）。 */
  readonly isBooted: () => boolean;
  /** 运行实例身份：git HEAD（读不到 ⇒ null）与进程启动时刻。 */
  readonly instance: { readonly commit: string | null; readonly startedAt: number };
  /** 进程号（实例标识的一部分）。 */
  readonly pid: number;
  /** 各协议面实际挂载的路径。 */
  readonly protocols: {
    readonly mcp: string;
    readonly mcpCopilot: string;
    readonly health: string;
    readonly healthLive: string;
    readonly restApi: string;
    readonly worldSync: string;
  };
  /** MCP 传输协议名（清单里明示，避免探测者猜 http+sse / http+jsonrpc）。 */
  readonly mcpTransport: string;
  /** MCP 端点是否装了 Bearer token 门（实际配置的结果，不是配置意图）。 */
  readonly mcpAuthRequired: () => boolean;
  /** 能力概览（粗粒度；面级事实由组合根给出）。 */
  readonly capabilities: Readonly<Record<string, boolean>>;
  /** 文档链接（仓库内相对路径 / 规范 URL）。 */
  readonly docs: Readonly<Record<string, string>>;
}

/** 清单里对外的协议面形状。 */
interface DiscoveryManifest {
  readonly service: string;
  readonly version: string;
  readonly instance: { readonly pid: number; readonly commit: string | null; readonly startedAt: number };
  readonly status: string;
  readonly protocols: {
    readonly mcp: { readonly url: string; readonly transport: string; readonly copilot: string };
    readonly rest: { readonly health: string; readonly healthLive: string; readonly api: string };
    readonly ws: { readonly worldSync: string };
  };
  readonly capabilities: Readonly<Record<string, boolean>>;
  readonly auth: {
    readonly mcp: string;
    readonly note: string;
  };
  readonly docs: Readonly<Record<string, string>>;
}

/** HTML 转义（状态页里要塞版本号等运行时值 —— 值来自本进程，但转义是底线纪律）。 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 组装 JSON 清单（纯函数：便于单测直接断言形状，不经 HTTP）。
 *
 * @param options 运行时真值
 * @returns 自描述清单
 */
export function buildDiscoveryManifest(options: RootDiscoveryOptions): DiscoveryManifest {
  const authRequired = options.mcpAuthRequired();
  return {
    service: 'stratix',
    version: options.version(),
    instance: {
      pid: options.pid,
      commit: options.instance.commit,
      startedAt: options.instance.startedAt,
    },
    status: options.isBooted() ? 'ok' : 'booting',
    protocols: {
      mcp: {
        url: options.protocols.mcp,
        transport: options.mcpTransport,
        copilot: options.protocols.mcpCopilot,
      },
      rest: {
        health: options.protocols.health,
        healthLive: options.protocols.healthLive,
        api: options.protocols.restApi,
      },
      ws: {
        worldSync: options.protocols.worldSync,
      },
    },
    capabilities: { ...options.capabilities },
    auth: {
      mcp: authRequired ? 'bearer-token' : 'none',
      note: authRequired
        ? 'MCP 端点要求 Bearer token（STRATIX_MCP_TOKEN）；REST 与 WS 端点面向本机，未设门。'
        : 'MCP 端点未配置 Bearer token（未设 STRATIX_MCP_TOKEN）；REST 与 WS 端点面向本机，未设门。',
    },
    docs: { ...options.docs },
  };
}

/**
 * 极简状态页（内联 HTML，无外部资产 —— 不是完整前端，只是「人在浏览器里看到服务是什么」）。
 *
 * @param manifest 清单（字段值与 JSON 面同源）
 * @returns HTML 文本
 */
export function buildStatusPage(manifest: DiscoveryManifest): string {
  const version = escapeHtml(manifest.version);
  const commit = manifest.instance.commit ? escapeHtml(manifest.instance.commit.slice(0, 12)) : 'unknown';
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>Stratix ${version}</title></head>
<body>
<h1>Stratix ${version}</h1>
<p>status: ${escapeHtml(manifest.status)} · pid: ${manifest.instance.pid} · commit: ${commit}</p>
<ul>
<li><a href="${escapeHtml(manifest.protocols.rest.health)}">${escapeHtml(manifest.protocols.rest.health)}</a> — 发布核实健康检查</li>
<li>${escapeHtml(manifest.protocols.rest.healthLive)} — 活体健康检查</li>
<li>${escapeHtml(manifest.protocols.mcp.url)} — MCP（${escapeHtml(manifest.protocols.mcp.transport)}）</li>
<li>${escapeHtml(manifest.protocols.ws.worldSync)} — 世界态同步（WebSocket）</li>
</ul>
<pre>curl -s http://127.0.0.1:7524/</pre>
<pre>curl -s http://127.0.0.1:7524${escapeHtml(manifest.protocols.rest.health)}</pre>
</body></html>
`;
}

/**
 * 根端点路由（`GET /`）。
 *
 * why 单独成模块（组合根 index.ts 是启动序列的大文件，根端点要能被**单测直接断言**）：
 *   路由工厂只吃注入的运行时真值，不 import 任何 service ⇒ 用例不必起真服务。
 *
 * @param options 运行时真值
 * @returns express Router
 */
export function createRootDiscoveryRoutes(options: RootDiscoveryOptions): Router {
  const router = Router();

  router.get('/', (req, res) => {
    const manifest = buildDiscoveryManifest(options);
    // 缺省（含 `Accept: */*`）⇒ JSON；**显式**要 text/html ⇒ 状态页。
    // why 不按浏览器默认（*/* 命中 html）发 HTML：脚本探测（curl / 探针）要的是机器可读清单，
    //   浏览器（Accept 里没有 json）才拿状态页 —— 两者各自默认，互不误伤。
    const wantsHtml = Boolean(req.accepts('html')) && !req.accepts('json');
    if (wantsHtml) {
      res.status(200).type('text/html').send(buildStatusPage(manifest));
      return;
    }
    res.status(200).json(manifest);
  });

  return router;
}
