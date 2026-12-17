import 'reflect-metadata';
import {
  Controller,
  Module,
  Get,
  Post,
  Body,
  Headers,
  Header,
  HttpCode,
  UnauthorizedException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PGlite } from '@electric-sql/pglite';
import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const sample = z
  .object({
    at: z
      .number()
      .int()
      .min(Date.UTC(2020, 0))
      .refine((t) => t <= Date.now() + 30000),
    oil: z.number().min(-48).max(200).optional(),
    coolant: z.number().min(-48).max(200).optional(),
    fuel: z.number().min(0).max(120).optional(),
    range: z.number().min(0).max(2500).optional(),
    odo: z.number().min(0).max(2999999).optional(),
    pFL: z.number().min(0).max(6).optional(),
    pFR: z.number().min(0).max(6).optional(),
    pRL: z.number().min(0).max(6).optional(),
    pRR: z.number().min(0).max(6).optional(),
    tFL: z.number().min(-40).max(150).optional(),
    tFR: z.number().min(-40).max(150).optional(),
    tRL: z.number().min(-40).max(150).optional(),
    tRR: z.number().min(-40).max(150).optional(),
    rpm: z.number().min(0).max(10000),
    speed: z.number().min(0).max(350),
  })
  .strict();
type Sample = z.infer<typeof sample>;
const batch = z.array(sample).min(1).max(60);
const demo = process.argv.includes('--demo');
import { poll, Pair } from './sync';
const cfg =
  require.main === module && !demo ? require('../setup.cjs').load() : null;
let worker: ReturnType<typeof poll> | undefined;
const write = cfg?.write || process.env.DRIVE_WRITE,
  read = cfg?.read || process.env.DRIVE_READ;
function authorize(auth: string | undefined, token: string | undefined) {
  const a = Buffer.from(auth || ''),
    b = Buffer.from('Bearer ' + token);
  if (!token || a.length !== b.length || !timingSafeEqual(a, b))
    throw new UnauthorizedException();
}
const html = readFileSync(join(__dirname, '../web/index.html'), 'utf8');
let db: PGlite;
async function insert(points: Sample[]) {
  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO samples (at,rpm,speed,extra)
        SELECT (doc->>'at')::bigint, (doc->>'rpm')::real, (doc->>'speed')::real,
               doc - 'at' - 'rpm' - 'speed' FROM jsonb_array_elements($1::jsonb) AS t(doc)
        ON CONFLICT(at) DO NOTHING`,
      [JSON.stringify(points)]
    );
    await tx.query(
      'DELETE FROM samples WHERE at < (SELECT max(at) FROM samples) - 604800000'
    );
  });
}
@Controller()
class Drive {
  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header(
    'Content-Security-Policy',
    "default-src 'none'; img-src blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'"
  )
  page() {
    return html.replace(
      'const MODE="file"',
      'const MODE="' + (demo ? 'demo' : 'car') + '"'
    );
  }
  @Post('v1/samples')
  @HttpCode(200)
  async save(@Body() body: unknown, @Headers('authorization') auth?: string) {
    if (demo) throw new ForbiddenException();
    authorize(auth, write);
    const parsed = batch.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Invalid sample batch');
    await insert(parsed.data);
    return { ok: true };
  }
  @Get('v1/status')
  @Header('Cache-Control', 'no-store')
  async status(@Headers('authorization') auth?: string) {
    if (!demo) authorize(auth, read);
    const { rows } = await db.query<Sample & { extra: Partial<Sample> }>(
      'SELECT at::float8 AS at,rpm,speed,extra FROM samples ORDER BY at DESC LIMIT 241'
    );
    return {
      demo,
      sync: worker?.status || null,
      now: Date.now(),
      samples: rows
        .reverse()
        .map(({ extra, ...base }) => ({ ...extra, ...base })),
    };
  }
}
@Module({ controllers: [Drive] })
class App {}
export async function launch(port: number, folder: string, pair?: Pair) {
  if (
    !demo &&
    (!write ||
      !read ||
      read === write ||
      ![read, write].every((t) => /^[A-Za-z0-9_-]{32,128}$/.test(t)))
  )
    throw Error(
      'Set distinct DRIVE_READ and DRIVE_WRITE tokens, 32-128 URL-safe characters'
    );
  db = new PGlite(demo ? 'memory://' : folder);
  await db.exec(
    'CREATE TABLE IF NOT EXISTS samples (at bigint PRIMARY KEY,rpm real NOT NULL,speed real NOT NULL)'
  );
  await db.exec(
    "ALTER TABLE samples ADD COLUMN IF NOT EXISTS extra jsonb NOT NULL DEFAULT '{}'::jsonb"
  );
  if (demo) await insert(require('../web/synthetic.cjs')());
  const app = await NestFactory.create(App, { logger: false });
  await app.listen(port, '127.0.0.1');
  if (pair && !demo)
    worker = poll(pair, async (data) => {
      const rows = z.array(sample).max(240).parse(data);
      if (rows.length) await insert(rows);
      return Math.max(0, ...rows.map((p) => p.at));
    });
  return {
    url: await app.getUrl(),
    stop: async () => {
      await worker?.stop();
      worker = undefined;
      await app.close();
      await db.close();
    },
  };
}
process.umask(0o077);
if (require.main === module)
  launch(
    Number(process.env.PORT || 3780),
    process.env.DRIVE_DIR || './drive-data',
    cfg
  )
    .then(({ url, stop }) => {
      console.log('Aument Drive ' + (demo ? 'DEMO ' : '') + url);
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    })
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    });
