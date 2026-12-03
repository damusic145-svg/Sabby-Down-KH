import express from 'express';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import {
  analyzeVideoUrl,
  getDownloadToken,
  safeFetch,
} from './src/server/extractor.ts';
import { getSampleMediaBuffer } from './src/server/sampleMedia.ts';
import { sanitizeDownloadFilename } from './src/utils/videoParser.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.post('/api/analyze', async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
    try {
      const result = await analyzeVideoUrl(rawUrl);
      res.json(result);
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'មានបញ្ហាក្នុងការវិភាគតំណវីដេអូ។ សូមសាកល្បងម្ដងទៀត។';
      res.status(400).json({ error: message });
    }
  });

  app.get('/api/download', async (req, res) => {
    const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    if (!token || !/^[a-f0-9-]{36}$/i.test(token)) {
      res.status(400).json({ error: 'លេខសម្គាល់ការទាញយកមិនត្រឹមត្រូវ ឬផុតកំណត់ហើយ។' });
      return;
    }

    const record = getDownloadToken(token);
    if (!record) {
      res.status(404).json({ error: 'តំណទាញយកបានផុតកំណត់ហើយ។ សូមវិភាគតំណវីដេអូម្ដងទៀត។' });
      return;
    }

    const { asciiFilename, utf8Filename } = sanitizeDownloadFilename(
      record.title,
      record.container
    );

    res.setHeader('Content-Type', record.contentType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodeURIComponent(utf8Filename)}`
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');

    if (record.isSample) {
      try {
        const sampleKind = record.container === 'mp3' ? 'mp3' : 'mp4';
        const buffer = await getSampleMediaBuffer(record.platform, sampleKind);
        res.setHeader('Content-Length', String(buffer.length));
        res.end(buffer);
      } catch {
        res.status(500).json({ error: 'មិនអាចបង្កើតឯកសារគំរូបានទេ។' });
      }
      return;
    }

    if (!record.mediaUrl) {
      res.status(400).json({ error: 'មិនមានតំណឯកសារដើមសម្រាប់ទាញយកទេ។' });
      return;
    }

    try {
      const upstream = await safeFetch(
        record.mediaUrl,
        {
          method: 'GET',
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          },
          signal: AbortSignal.timeout(60000),
        },
        undefined,
        4
      );

      if (!upstream.ok || !upstream.body) {
        res.status(502).json({ error: 'មិនអាចទាញយកឯកសារពីប្រភពដើមបានទេ។' });
        return;
      }

      const contentLength = upstream.headers.get('content-length');
      if (contentLength) {
        const sizeNum = Number(contentLength);
        if (Number.isFinite(sizeNum) && sizeNum > 500 * 1024 * 1024) {
          res.status(413).json({ error: 'ទំហំឯកសារធំលើសកំណត់ (អតិបរមា 500 MB)។' });
          return;
        }
        res.setHeader('Content-Length', contentLength);
      }

      const nodeStream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
      nodeStream.on('error', () => {
        if (!res.headersSent) {
          res.status(502).end();
        } else {
          res.end();
        }
      });
      nodeStream.pipe(res);
    } catch {
      if (!res.headersSent) {
        res.status(502).json({ error: 'ការតភ្ជាប់ទាញយកឯកសារមានបញ្ហា។ សូមសាកល្បងម្ដងទៀត។' });
      }
    }
  });

  if (isProduction) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
