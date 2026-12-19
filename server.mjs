// 极简反弹坦克竞技场 —— 零依赖本地 HTTP 服务
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PUBLIC_DIR = path.join(__dirname, 'public');
const BOTS_DIR = path.join(__dirname, 'bots');
const REPORTS_DIR = path.join(__dirname, 'reports');
const PROMPT_FILE = path.join(__dirname, 'PROMPT.md');

const PREFERRED_ORDER = [
  'GPT-6.3Astra.js',
  'Claude-Opus5.5.js',
  'Gemini-4-Carbon.js',
  'DeepSeek-v4.1Flash-1214.js',
  'MiniMax-M4.js',
  'Qwen-4-Max.js',
  'Kimi-K3.1-Pro.js',
  'GLM5.4.js',
  'Step5.js',
  'MiMo-V2.6-Pro.js',
];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.mp3': 'audio/mpeg',
};

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, statusCode, message) {
  sendJson(res, statusCode, { ok: false, error: message });
}

function isSubPath(parentDir, targetPath) {
  const rel = path.relative(parentDir, targetPath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function serveFile(res, filePath, noStore = false) {
  try {
    const content = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': noStore ? 'no-store, no-cache, must-revalidate' : 'no-cache',
    });
    res.end(content);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      sendError(res, 404, '文件不存在');
    } else {
      sendError(res, 500, '读取文件失败');
    }
  }
}

async function listBots(botsDir) {
  const entries = await fs.readdir(botsDir, { withFileTypes: true });
  const jsFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name);

  jsFiles.sort((a, b) => {
    const idxA = PREFERRED_ORDER.indexOf(a);
    const idxB = PREFERRED_ORDER.indexOf(b);
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    return a.localeCompare(b, 'zh-Hans-CN');
  });

  const bots = [];
  for (const file of jsFiles) {
    const stat = await fs.stat(path.join(botsDir, file));
    bots.push({
      file,
      url: `/bots/${encodeURIComponent(file)}`,
      mtimeMs: stat.mtimeMs,
    });
  }
  return bots;
}

async function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error('请求体过大');
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return JSON.parse(text || '{}');
}

export function createArenaServer({ botsDir = BOTS_DIR, reportsDir = REPORTS_DIR, localOnly = false } = {}) {
  return http.createServer(async (req, res) => {
    try {
      if (localOnly) {
        const host = '127.0.0.1:' + req.socket.localPort;
        if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host)) {
          return sendError(res, 403, '仅允许本地应用访问');
        }
      }
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(urlObj.pathname);

      if (req.method === 'GET' && pathname === '/api/bots') {
        const bots = await listBots(botsDir);
        return sendJson(res, 200, { ok: true, bots });
      }

      if (req.method === 'GET' && pathname === '/api/prompt') {
        const content = await fs.readFile(PROMPT_FILE, 'utf8');
        return sendJson(res, 200, { ok: true, content });
      }

      if (req.method === 'POST' && pathname === '/api/save-report') {
        const body = await readJsonBody(req);
        const markdown = typeof body.markdown === 'string' ? body.markdown : '';
        if (!markdown.trim()) {
          return sendError(res, 400, '战报内容不能为空');
        }
        await fs.mkdir(reportsDir, { recursive: true });
        const now = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
        const rawName = typeof body.filename === 'string' ? path.basename(body.filename) : '';
        const safeName = rawName && /^[\w.\-\u4e00-\u9fa5]+\.md$/i.test(rawName)
          ? rawName
          : `report-${stamp}.md`;
        const targetPath = path.join(reportsDir, safeName);
        if (!isSubPath(reportsDir, targetPath)) {
          return sendError(res, 400, '非法文件名');
        }
        await fs.writeFile(targetPath, markdown, 'utf8');
        return sendJson(res, 200, {
          ok: true,
          filename: safeName,
          path: targetPath,
        });
      }

      if (req.method === 'GET' && pathname === '/engine.mjs') {
        return serveFile(res, path.join(__dirname, 'engine.mjs'), true);
      }

      if (req.method === 'GET' && pathname === '/bot-runner.mjs') {
        return serveFile(res, path.join(__dirname, 'bot-runner.mjs'), true);
      }

      if (req.method === 'GET' && pathname.startsWith('/bots/')) {
        const relFile = pathname.slice('/bots/'.length);
        const targetPath = path.resolve(botsDir, relFile);
        if (!isSubPath(botsDir, targetPath) || !targetPath.endsWith('.js')) {
          return sendError(res, 403, '禁止访问的路径');
        }
        return serveFile(res, targetPath, true);
      }

      if (req.method === 'GET') {
        const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '').replace(/^public\//, '');
        const targetPath = path.resolve(PUBLIC_DIR, relPath);
        if (!isSubPath(PUBLIC_DIR, targetPath)) {
          return sendError(res, 403, '禁止访问的路径');
        }
        return serveFile(res, targetPath, false);
      }

      return sendError(res, 405, '不支持的请求方法');
    } catch (err) {
      return sendError(res, 500, err?.message || '服务器内部错误');
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const port = Number(process.env.PORT) || 3456;
  const host = process.env.HOST || '127.0.0.1';
  const server = createArenaServer();
  server.listen(port, host, () => {
    console.log(`==================================================`);
    console.log(`  极简反弹坦克 · 10 强 AI 竞技场已启动！`);
    console.log(`  访问地址: http://${host}:${port}`);
    console.log(`  按 Ctrl+C 可停止服务`);
    console.log(`==================================================`);
  });
}
