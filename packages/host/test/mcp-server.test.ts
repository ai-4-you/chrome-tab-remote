import { createConnection } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import type { Grant } from '@ctr/shared';
import { NavigateResultSchema, NAVIGATE_TOOL_TIMEOUT_MS } from '@ctr/shared';
import { ToolCallError } from '../src/bridge.js';
import {
  createToolHandlers,
  startMcpHttpServer,
  resolveMcpPort,
  DEFAULT_MCP_PORT,
  type ToolBridge,
} from '../src/mcp-server.js';
import { resolveDataDir } from '../src/audit-log.js';

const GRANT: Grant = {
  grantId: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  tabId: 3,
  origin: 'https://docs.example.com',
  mode: 'observe',
  allowViewportScreenshot: false,
  allowNavigate: false,
  status: 'active',
  expiresAt: '2026-08-02T12:00:00.000Z',
  createdByGesture: true,
};

function stubBridge(overrides: Partial<ToolBridge> = {}): ToolBridge {
  return {
    callTool: vi.fn(async () => ({ some: 'result' })),
    ...overrides,
  };
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
  return result.content[0]?.text ?? '';
}

describe('createToolHandlers', () => {
  it('list_grants bridges to callTool and renders prose lines, not JSON', async () => {
    const callTool = vi.fn(async () => ({ grants: [GRANT] }));
    // Clock injected 12 min before the fixture's expiresAt for determinism.
    const now = () => Date.parse(GRANT.expiresAt) - 12 * 60 * 1000;
    const handlers = createToolHandlers(stubBridge({ callTool }), now);
    const result = await handlers.listGrants();
    expect(callTool).toHaveBeenCalledWith('list_grants', {});
    expect(result.isError).toBeUndefined();
    const text = textOf(result);
    expect(text).toContain('observe grant for https://docs.example.com — active, expires in ~12 min');
    expect(text).toContain(`grantId ${GRANT.grantId}`);
    expect(() => JSON.parse(text)).toThrow();
  });

  it('list_grants falls back to JSON for unexpected result shapes', async () => {
    const handlers = createToolHandlers(stubBridge({ callTool: vi.fn(async () => ({ weird: 1 })) }));
    const result = await handlers.listGrants();
    expect(JSON.parse(textOf(result))).toEqual({ weird: 1 });
  });

  it('list_grants renders the empty list as the recovery instruction', async () => {
    const handlers = createToolHandlers(stubBridge({ callTool: vi.fn(async () => ({ grants: [] })) }));
    const result = await handlers.listGrants();
    expect(textOf(result)).toContain('request_grant');
    expect(textOf(result)).toContain("click 'Grant observe access'");
  });

  it('list_grants fails closed when the extension is unreachable (no stale cache)', async () => {
    const callTool = vi.fn(async () => {
      throw new ToolCallError('timeout', "toolCall 'list_grants' timed out after 15000 ms");
    });
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.listGrants();
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('timeout:');
  });

  it('tab_snapshot bridges to callTool with the grantId and falls back to JSON for unexpected shapes', async () => {
    const callTool = vi.fn(async () => ({ url: 'https://docs.example.com/', truncated: false }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabSnapshot({ grantId: GRANT.grantId });
    expect(callTool).toHaveBeenCalledWith('tab_snapshot', { grantId: GRANT.grantId });
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(textOf(result))).toEqual({ url: 'https://docs.example.com/', truncated: false });
  });

  it('tab_snapshot renders a valid snapshot as compact indented text, not JSON', async () => {
    const snapshot = {
      url: 'https://docs.example.com/',
      title: 'Docs',
      capturedAt: '2026-08-02T12:00:00.000Z',
      truncated: false,
      filter: 'full',
      tree: {
        ref: 'n0',
        role: 'document',
        name: 'Docs',
        children: [{ ref: 'n1', role: 'link', name: 'Home', href: 'https://docs.example.com/home' }],
      },
    };
    const handlers = createToolHandlers(stubBridge({ callTool: vi.fn(async () => snapshot) }));
    const result = await handlers.tabSnapshot({});
    expect(textOf(result)).toBe(
      [
        'url: https://docs.example.com/',
        'title: Docs',
        '- n0 document "Docs"',
        '  - n1 link "Home" https://docs.example.com/home',
      ].join('\n'),
    );
  });

  it('tab_screenshot_viewport returns prose metadata plus an MCP image block', async () => {
    const callTool = vi.fn(async () => ({
      mimeType: 'image/jpeg',
      data: 'aGVsbG8=',
      url: 'https://docs.example.com/dashboard',
      title: 'Dashboard',
    }));
    const handlers = createToolHandlers(stubBridge({ callTool }));

    const result = await handlers.tabScreenshotViewport({ grantId: GRANT.grantId });

    expect(callTool).toHaveBeenCalledWith('tab_screenshot_viewport', { grantId: GRANT.grantId });
    expect(result.content).toEqual([
      {
        type: 'text',
        text: 'Viewport screenshot: Dashboard — https://docs.example.com/dashboard (JPEG, 5 B)',
      },
      { type: 'image', data: 'aGVsbG8=', mimeType: 'image/jpeg' },
    ]);
  });

  it('tab_snapshot omits grantId when not given and forwards the filter', async () => {
    const callTool = vi.fn(async () => ({}));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    await handlers.tabSnapshot({ filter: 'interactive' });
    expect(callTool).toHaveBeenCalledWith('tab_snapshot', { filter: 'interactive' });
    await handlers.tabSnapshot({});
    expect(callTool).toHaveBeenLastCalledWith('tab_snapshot', {});
  });

  it('tab_read omits grantId when not given', async () => {
    const callTool = vi.fn(async () => ({ text: 'x' }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    await handlers.tabRead({ ref: 'n1' });
    expect(callTool).toHaveBeenCalledWith('tab_read', { ref: 'n1' });
  });

  it('tab_read returns the element text plainly, without a JSON envelope', async () => {
    const callTool = vi.fn(async () => ({ ref: 'n42', text: 'A quote: "hi"\nSecond line.' }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabRead({ grantId: GRANT.grantId, ref: 'n42' });
    expect(callTool).toHaveBeenCalledWith('tab_read', { grantId: GRANT.grantId, ref: 'n42' });
    expect(textOf(result)).toBe('A quote: "hi"\nSecond line.');
  });

  it('tab_read marks an empty element explicitly instead of returning a blank result', async () => {
    const callTool = vi.fn(async () => ({ ref: 'n5', text: '' }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabRead({ ref: 'n5' });
    expect(textOf(result)).toBe('[empty — the element has no text content or value]');
  });

  it('tab_read_many renders labelled blocks in supplied order, including stale refs', async () => {
    const callTool = vi.fn(async () => ({
      results: [
        { ref: 'n9', ok: true, entry: { text: 'second supplied ref' } },
        { ref: 'n2', ok: false, error: { code: 'stale_ref', message: 'Ref n2 is from an older snapshot.' } },
      ],
    }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabReadMany({ grantId: GRANT.grantId, refs: ['n9', 'n2'] });
    expect(callTool).toHaveBeenCalledWith('tab_read_many', { grantId: GRANT.grantId, refs: ['n9', 'n2'] });
    expect(textOf(result)).toBe(
      '### n9\nsecond supplied ref\n\n### n2\nstale_ref: Ref n2 is from an older snapshot.',
    );
  });

  it('tab_read_many labels cap-punched empty text instead of calling the element empty', async () => {
    const callTool = vi.fn(async () => ({
      results: [{ ref: 'n9', ok: true, entry: { text: '', truncated: true } }],
    }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabReadMany({ refs: ['n9'] });
    expect(textOf(result)).toBe('### n9\n[text not returned — aggregate 60,000-character cap already reached]');
    expect(textOf(result)).not.toContain('[empty');
  });

  it('tab_read falls back to JSON for unexpected result shapes', async () => {
    const callTool = vi.fn(async () => ({ unexpected: true }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabRead({ grantId: GRANT.grantId, ref: 'n42' });
    expect(JSON.parse(textOf(result))).toEqual({ unexpected: true });
  });

  it('maps ToolCallError to an MCP tool error with the protocol code AND a recovery instruction', async () => {
    const callTool = vi.fn(async () => {
      throw new ToolCallError('grant_suspended', 'tab navigated to another origin');
    });
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabSnapshot({ grantId: GRANT.grantId });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('grant_suspended: tab navigated to another origin');
    expect(textOf(result)).toContain("Next step: The granted tab navigated to a different website");
  });

  it('maps timeouts to an MCP tool error', async () => {
    const callTool = vi.fn(async () => {
      throw new ToolCallError('timeout', "toolCall 'tab_read' timed out after 15000 ms");
    });
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabRead({ grantId: GRANT.grantId, ref: 'n1' });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('timeout:');
  });

  it('action tools render a dispatch receipt without snapshot content or a stale banner', async () => {
    const callTool = vi.fn(async () => ({
      executed: [{ action: 'click', ref: 'n7', target: 'button "Save"' }],
      pageState: 'settled',
    }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabAction('tab_click', { ref: 'n7' });
    const text = textOf(result);
    expect(callTool).toHaveBeenCalledWith('tab_click', { ref: 'n7' }, 120_000);
    expect(text).toContain('1. Clicked button "Save" (n7)');
    expect(text).toContain('Page settled');
    expect(text).toContain('This is a dispatch receipt');
    expect(text).not.toContain('url:');
    expect(text).not.toContain('stale');
  });

  it('action tools forward text/value and an explicit grantId', async () => {
    const callTool = vi.fn(async () => ({ executed: [], pageState: 'interrupted' }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    await handlers.tabAction('tab_fill', { grantId: GRANT.grantId, ref: 'n5', text: 'apples' });
    expect(callTool).toHaveBeenCalledWith(
      'tab_fill',
      { grantId: GRANT.grantId, ref: 'n5', text: 'apples' },
      120_000,
    );
  });

  it('tab_plan forwards frozen steps under the approval timeout', async () => {
    const callTool = vi.fn(async () => ({
      executed: [
        { action: 'fill', ref: 'n5', target: 'textbox "Name"', text: 'x' },
        { action: 'click', ref: 'n7', target: 'button "Save"' },
      ],
      pageState: 'still-changing',
    }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const steps = [
      { kind: 'fill' as const, ref: 'n5', text: 'x' },
      { kind: 'click' as const, ref: 'n7' },
    ];
    const result = await handlers.tabAction('tab_plan', { steps });
    expect(callTool).toHaveBeenCalledWith('tab_plan', { steps }, 120_000);
    expect(textOf(result)).toContain('2. Clicked button "Save" (n7)');
    expect(textOf(result)).toContain('STILL CHANGING');
  });

  it('tab_scroll forwards direction/pixels/behavior under the approval timeout and renders the metrics', async () => {
    const callTool = vi.fn(async () => ({
      executed: [
        {
          action: 'scroll',
          ref: 'page',
          target: 'div.feed',
          scrollMetrics: { scrollTop: 800, scrollHeight: 5000, clientHeight: 900, atBottom: false },
        },
      ],
      pageState: 'settled',
    }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabAction('tab_scroll', {
      grantId: GRANT.grantId,
      direction: 'down',
      pixels: 800,
      behavior: 'instant',
    });
    expect(callTool).toHaveBeenCalledWith(
      'tab_scroll',
      { grantId: GRANT.grantId, direction: 'down', pixels: 800, behavior: 'instant' },
      120_000,
    );
    const text = textOf(result);
    expect(text).toContain('Scrolled div.feed to scrollTop 800');
    expect(text).toContain('atBottom: no');
    expect(text).toContain('dispatch receipt');
  });

  it('tab_scroll element mode forwards the ref only when the caller gives one', async () => {
    const callTool = vi.fn(async () => ({ executed: [], pageState: 'settled' }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    await handlers.tabAction('tab_scroll', { grantId: GRANT.grantId, ref: 'n42' });
    expect(callTool).toHaveBeenCalledWith('tab_scroll', { grantId: GRANT.grantId, ref: 'n42' }, 120_000);
  });

  it('tab_scroll falls back to raw JSON when the act result breaks its schema', async () => {
    // Same safety net as tab_snapshot/tab_read: a malformed receipt must not be
    // silently rendered as if it were trustworthy prose.
    const callTool = vi.fn(async () => ({
      executed: [
        {
          action: 'scroll',
          ref: 'page',
          target: 'div.feed',
          scrollMetrics: { scrollTop: 800.5, scrollHeight: 5000, clientHeight: 900 }, // fractional + missing atBottom
        },
      ],
      pageState: 'settled',
    }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabAction('tab_scroll', { grantId: GRANT.grantId, direction: 'down' });
    expect(textOf(result)).not.toContain('Scrolled');
    expect(JSON.parse(textOf(result)).executed[0].scrollMetrics.scrollTop).toBe(800.5);
  });

  it('tab_scroll rejections keep the structured code and gain a Next step', async () => {
    // The router's concrete invalid_target message must survive into the model-facing
    // text with the recovery instruction, not collapse into a generic action_failed.
    const handlers = createToolHandlers(stubBridge({
      callTool: vi.fn(async () => {
        throw new ToolCallError(
          'invalid_target',
          'No scrollable region found on the page (no overflow container).',
        );
      }),
    }));
    const result = await handlers.tabAction('tab_scroll', { grantId: GRANT.grantId, direction: 'down' });
    const text = textOf(result);
    expect(text).toContain('invalid_target: No scrollable region found on the page');
    expect(text).toContain('Next step:');
    expect(text).toContain('tab_snapshot');
  });

  it('tab_find renders matches without invalidating snapshot refs', async () => {
    const callTool = vi.fn(async () => ({
      url: 'https://docs.example.com/',
      title: 'Docs',
      total: 1,
      matches: [{ ref: 'n52', role: 'button', name: 'Login' }],
    }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabFind({ query: 'login', role: 'button' });
    expect(callTool).toHaveBeenCalledWith('tab_find', { query: 'login', role: 'button' });
    expect(textOf(result)).toContain('- n52 button "Login"');
    expect(textOf(result)).toContain('does not invalidate them');
  });

  it('request_grant renders the granted result via the grants prose', async () => {
    const callTool = vi.fn(async () => ({ grants: [GRANT] }));
    const now = () => Date.parse(GRANT.expiresAt) - 5 * 60 * 1000;
    const handlers = createToolHandlers(stubBridge({ callTool }), now);
    const result = await handlers.requestGrant({ reason: 'need to read the docs page' });
    expect(callTool).toHaveBeenCalledWith('request_grant', { reason: 'need to read the docs page' }, 120_000);
    expect(textOf(result)).toContain('Granted:');
    expect(textOf(result)).toContain('observe grant for https://docs.example.com');
  });

  it('action denials carry the recovery instruction', async () => {
    const callTool = vi.fn(async () => {
      throw new ToolCallError('approval_denied', 'The user declined: tab_click on button "Save".');
    });
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabAction('tab_click', { ref: 'n7' });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('approval_denied:');
    expect(textOf(result)).toContain('Do not retry the same action');
  });

  it('maps unexpected errors without inventing a protocol code', async () => {
    const callTool = vi.fn(async () => {
      throw new Error('kaboom');
    });
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabSnapshot({ grantId: GRANT.grantId });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe('error: kaboom');
  });
});

describe('resolveMcpPort', () => {
  it('defaults to 8917', () => {
    expect(resolveMcpPort({})).toBe(DEFAULT_MCP_PORT);
    expect(DEFAULT_MCP_PORT).toBe(8917);
  });

  it('honors CTR_MCP_PORT', () => {
    expect(resolveMcpPort({ CTR_MCP_PORT: '9001' })).toBe(9001);
  });

  it('falls back (with warning) on invalid values', () => {
    const warn = vi.fn();
    expect(resolveMcpPort({ CTR_MCP_PORT: 'not-a-port' }, warn)).toBe(DEFAULT_MCP_PORT);
    expect(resolveMcpPort({ CTR_MCP_PORT: '0' }, warn)).toBe(DEFAULT_MCP_PORT);
    expect(resolveMcpPort({ CTR_MCP_PORT: '70000' }, warn)).toBe(DEFAULT_MCP_PORT);
    expect(warn).toHaveBeenCalledTimes(3);
  });
});

describe('resolveDataDir', () => {
  it('honors CTR_DATA_DIR', () => {
    expect(resolveDataDir({ CTR_DATA_DIR: '/somewhere/custom' })).toBe('/somewhere/custom');
  });

  it('defaults to ~/.chrome-tab-remote', () => {
    expect(resolveDataDir({})).toMatch(/\/\.chrome-tab-remote$/);
  });
  it('tab_navigate bridges to callTool with url + NAVIGATE_TOOL_TIMEOUT_MS and renders prose', async () => {
    const callTool = vi.fn(async () => ({
      requestedUrl: 'https://docs.example.com/page',
      finalUrl: 'https://docs.example.com/page2',
      loadState: 'complete',
      grantStatus: 'active',
    }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabNavigate({ grantId: GRANT.grantId, url: 'https://docs.example.com/page' });
    expect(callTool).toHaveBeenCalledWith(
      'tab_navigate',
      { grantId: GRANT.grantId, url: 'https://docs.example.com/page' },
      NAVIGATE_TOOL_TIMEOUT_MS,
    );
    expect(NAVIGATE_TOOL_TIMEOUT_MS).toBe(150_000);
    const text = textOf(result);
    expect(text).toContain('Navigated https://docs.example.com/page → https://docs.example.com/page2 (loaded)');
    expect(text).toContain('Snapshot refs are invalid');
    expect(text).toContain('tab_snapshot');
  });

  it('tab_navigate cross-origin: prose states the suspension + re-confirm', async () => {
    const callTool = vi.fn(async () => ({
      requestedUrl: 'https://a.example/p',
      finalUrl: 'https://b.example/x',
      loadState: 'complete',
      grantStatus: 'suspended',
    }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabNavigate({ url: 'https://a.example/p' });
    const text = textOf(result);
    expect(text).toContain('DIFFERENT origin');
    expect(text).toContain('SUSPENDED');
    expect(text).toContain('re-confirm');
    expect(text).toContain('auto-approve and screenshots are reset');
  });

  it('tab_navigate timeout: prose says page still loading', async () => {
    const callTool = vi.fn(async () => ({
      requestedUrl: 'https://docs.example.com/page',
      finalUrl: 'https://docs.example.com/page',
      loadState: 'timeout',
      grantStatus: 'active',
    }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabNavigate({ url: 'https://docs.example.com/page' });
    const text = textOf(result);
    expect(text).toContain('still loading after the 30 s wait');
    expect(text).toContain('tab_unreachable');
    expect(text).toContain('wait ~5 s');
  });

  it('tab_navigate chrome-error: prose says load failed', async () => {
    const callTool = vi.fn(async () => ({
      requestedUrl: 'https://unresolvable.example/',
      finalUrl: 'chrome-error://chromewebdata/',
      loadState: 'complete',
      grantStatus: 'suspended',
    }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabNavigate({ url: 'https://unresolvable.example/' });
    const text = textOf(result);
    expect(text).toContain('Chrome error page');
    expect(text).toContain('suspended');
  });

  it('tab_navigate conflict: prose says the call did not load the final URL', async () => {
    const callTool = vi.fn(async () => ({
      requestedUrl: 'https://a.example/p',
      finalUrl: 'https://user.example/other',
      loadState: 'conflict',
      grantStatus: 'suspended',
    }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabNavigate({ url: 'https://a.example/p' });
    const text = textOf(result);
    expect(text).toContain('which this call did not load');
    expect(text).toContain('SUSPENDED');
  });

  it('tab_navigate falls back to JSON for unexpected result shapes', async () => {
    const callTool = vi.fn(async () => ({ unexpected: true }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabNavigate({ url: 'https://example.com/' });
    expect(JSON.parse(textOf(result))).toEqual({ unexpected: true });
  });

  it('tab_navigate maps ToolCallError to an MCP tool error with recovery', async () => {
    const callTool = vi.fn(async () => {
      throw new ToolCallError('navigate_not_allowed', 'Navigation is not authorized.');
    });
    const handlers = createToolHandlers(stubBridge({ callTool }));
    const result = await handlers.tabNavigate({ url: 'https://example.com/' });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('navigate_not_allowed:');
    expect(textOf(result)).toContain('Next step:');
  });

  it('tab_navigate timeout-arg assertion: 150 s, not the 120 s act-tool timeout', async () => {
    const callTool = vi.fn(async () => ({
      requestedUrl: 'https://docs.example.com/page',
      finalUrl: 'https://docs.example.com/page',
      loadState: 'complete',
      grantStatus: 'active',
    }));
    const handlers = createToolHandlers(stubBridge({ callTool }));
    await handlers.tabNavigate({ url: 'https://docs.example.com/page' });
    expect(callTool).toHaveBeenCalledWith(
      'tab_navigate',
      { url: 'https://docs.example.com/page' },
      150_000,
    );
  });

  it('NavigateResultSchema accepts all 6 loadState × grantStatus combinations', async () => {
    for (const loadState of ['complete', 'timeout', 'conflict'] as const) {
      for (const grantStatus of ['active', 'suspended'] as const) {
        expect(
          NavigateResultSchema.safeParse({
            requestedUrl: 'https://a.example/p',
            finalUrl: 'https://a.example/p',
            loadState,
            grantStatus,
          }).success,
        ).toBe(true);
      }
    }
  });
});

describe('MCP tool registration (tools/list over the live endpoint)', () => {
  /** The endpoint is loopback-only and Host-checked, so speak to it raw. */
  function listTools(port: number): Promise<{ tools: { name: string; description?: string; inputSchema?: Record<string, unknown> }[] }> {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const request =
      'POST /mcp HTTP/1.1\r\n' +
      `Host: 127.0.0.1:${port}\r\n` +
      'Content-Type: application/json\r\n' +
      'Accept: application/json, text/event-stream\r\n' +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      'Connection: close\r\n' +
      '\r\n' +
      body;
    return new Promise((resolve, reject) => {
      const socket = createConnection({ host: '127.0.0.1', port }, () => socket.write(request));
      socket.setEncoding('utf8');
      let data = '';
      socket.on('data', (chunk: string) => (data += chunk));
      socket.on('end', () => {
        // The frame is a JSON-RPC response possibly preceded by SSE "data: " lines.
        const line = data
          .split(/\r?\n/)
          .find((l) => l.startsWith('{') || l.startsWith('data: '));
        if (!line) throw new Error(`No JSON-RPC frame in response:\n${data}`);
        resolve(JSON.parse(line.replace(/^data: /, '')).result);
      });
      socket.on('error', reject);
    });
  }

  it('advertises tab_scroll with both modes and the page ref in its schema', async () => {
    const handle = await startMcpHttpServer(stubBridge(), { port: 0 });
    try {
      const { tools } = await listTools(handle.port);
      const scroll = tools.find((t) => t.name === 'tab_scroll');
      expect(scroll, 'tab_scroll must be registered for agents to find it').toBeDefined();
      const plan = tools.find((t) => t.name === 'tab_plan');
      // Agents only learn scroll is plan-eligible if the description says so.
      expect(plan!.description).toContain('scroll');
      const props = scroll!.inputSchema!.properties as Record<string, { description?: string }>;
      expect(Object.keys(props).sort()).toEqual(['behavior', 'direction', 'grantId', 'pixels', 'ref']);
      expect(scroll!.description).toContain('PAGE mode');
      expect(scroll!.description).toContain('atBottom');
      expect(props['ref']!.description).toContain('n42');
      expect(props['pixels']!.description).toContain('800');
    } finally {
      await handle.close();
    }
  });

  it('advertises tab_navigate with url param and the two-tier semantics in its description', async () => {
    const handle = await startMcpHttpServer(stubBridge(), { port: 0 });
    try {
      const { tools } = await listTools(handle.port);
      const nav = tools.find((t) => t.name === 'tab_navigate');
      expect(nav, 'tab_navigate must be registered for agents to find it').toBeDefined();
      const props = nav!.inputSchema!.properties as Record<string, { description?: string }>;
      expect(Object.keys(props).sort()).toEqual(['grantId', 'url']);
      expect(nav!.description).toContain('Allow Navigate');
      expect(nav!.description).toContain('CROSS-ORIGIN');
      expect(nav!.description).toContain('re-confirm');
      expect(nav!.description).toContain('snapshot refs are invalid');
    } finally {
      await handle.close();
    }
  });
});
