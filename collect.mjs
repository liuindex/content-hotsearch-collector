import { appendFile, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const HISTORY_DIR = resolve(ROOT, process.env.DATA_DIR ?? 'history');
const WEIBO_URL = 'https://weibo.com/ajax/statuses/hot_band';
const BAIDU_URL = 'https://top.baidu.com/api/board?platform=wise&tab=realtime';
const DOUYIN_URL = 'https://www.douyin.com/aweme/v1/web/hot/search/list/';
const SEARCH_URL = 'https://s.weibo.com/weibo?q=';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TIMEOUT_MS = 15_000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ITEMS = 50;

function log(message, extra) {
  const suffix = extra === undefined ? '' : ` ${JSON.stringify(extra)}`;
  console.log(`[${new Date().toISOString()}] ${message}${suffix}`);
}

function warn(message, extra) {
  const suffix = extra === undefined ? '' : ` ${JSON.stringify(extra)}`;
  console.warn(`[${new Date().toISOString()}] ${message}${suffix}`);
}

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function errorMessage(error) {
  return error instanceof Error && error.message ? error.message : String(error);
}

function positiveInt(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : fallback;
}

function toHeat(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.round(value));
  }

  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return Math.max(0, Math.round(parsed));
    }
  }

  return 0;
}

function toTitle(value) {
  return typeof value === 'string' ? value.trim() : '';
}

async function fetchJson(url, referer) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      accept: 'application/json, text/plain, */*',
      referer,
      'user-agent': USER_AGENT,
    },
  });

  if (!response.ok) {
    throw new Error(`接口返回状态码 ${response.status}`);
  }

  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > MAX_BYTES) {
    throw new Error('返回数据过大');
  }

  return JSON.parse(new TextDecoder('utf-8').decode(buffer));
}

async function withRetry(label, task, attempts) {
  let lastError = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await task();
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        const delay = 1_000 * attempt;
        warn(`${label} 第 ${attempt} 次失败：${errorMessage(error)}，${delay}ms 后重试`);
        await sleep(delay);
      }
    }
  }

  throw lastError ?? new Error(`${label} 失败`);
}

function parseWeiboPayload(payload, limit = MAX_ITEMS) {
  const data = payload?.data;
  const source = Array.isArray(data?.band_list)
    ? data.band_list
    : Array.isArray(data?.realtime)
      ? data.realtime
      : null;

  if (!source) {
    throw new Error('微博热搜返回了无法识别的数据');
  }

  const items = [];
  const seen = new Set();

  for (const candidate of source) {
    if (items.length >= limit) {
      break;
    }

    if (!candidate || typeof candidate !== 'object') {
      continue;
    }

    if (candidate.is_ad === 1 || candidate.is_ad === true) {
      continue;
    }

    const title = toTitle(candidate.word);
    if (!title || seen.has(title)) {
      continue;
    }

    seen.add(title);

    const query = toTitle(candidate.word_scheme) || `#${title}#`;
    const label = toTitle(candidate.label_name) || toTitle(candidate.icon_desc);

    items.push({
      rank: items.length + 1,
      title,
      query,
      url: `${SEARCH_URL}${encodeURIComponent(query)}`,
      heat: toHeat(candidate.num),
      label,
      category: toTitle(candidate.category),
    });
  }

  if (items.length === 0) {
    throw new Error('微博热搜暂时没有返回内容');
  }

  return items;
}

function parseBaiduPayload(payload) {
  const cards = payload?.data?.cards;
  if (!Array.isArray(cards)) {
    throw new Error('百度热榜返回了无法识别的数据');
  }

  const sections = cards.flatMap((card) => (Array.isArray(card?.content) ? card.content : []));
  const source = sections.flatMap((section) =>
    Array.isArray(section?.content) ? section.content : [],
  );
  const result = [];
  const seen = new Set();

  for (const item of source) {
    if (item?.isTop) {
      continue;
    }

    const title = toTitle(item?.word);
    if (!title || seen.has(title)) {
      continue;
    }

    seen.add(title);
    result.push({
      platform: 'baidu',
      rank: typeof item.index === 'number' ? item.index : result.length + 1,
      title,
      heat: null,
      url: typeof item.url === 'string' ? item.url : null,
    });

    if (result.length >= MAX_ITEMS) {
      break;
    }
  }

  if (result.length === 0) {
    throw new Error('百度热榜没有返回可用条目');
  }

  return result;
}

function parseDouyinPayload(payload) {
  if (typeof payload?.status_code === 'number' && payload.status_code !== 0) {
    throw new Error('抖音热榜返回异常状态');
  }

  const source = payload?.data?.word_list;
  if (!Array.isArray(source)) {
    throw new Error('抖音热榜返回了无法识别的数据');
  }

  const result = [];
  const seen = new Set();

  for (const item of source) {
    const title = toTitle(item?.word);
    if (!title || seen.has(title)) {
      continue;
    }

    seen.add(title);
    result.push({
      platform: 'douyin',
      rank: typeof item.position === 'number' ? item.position : result.length + 1,
      title,
      heat: typeof item.hot_value === 'number' ? item.hot_value : null,
      url: `https://www.douyin.com/search/${encodeURIComponent(title)}`,
    });

    if (result.length >= MAX_ITEMS) {
      break;
    }
  }

  if (result.length === 0) {
    throw new Error('抖音热榜没有返回可用条目');
  }

  return result;
}

function chinaDateKey(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

async function listHistoryFiles() {
  try {
    const files = await readdir(HISTORY_DIR);
    return files
      .filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

async function readLastSnapshotAt() {
  const files = await listHistoryFiles();

  for (const name of files) {
    let raw;
    try {
      raw = await readFile(join(HISTORY_DIR, name), 'utf8');
    } catch {
      continue;
    }

    const lines = raw.split('\n').filter(Boolean).reverse();
    for (const line of lines) {
      try {
        const value = JSON.parse(line);
        if (typeof value?.fetchedAt === 'string') {
          const date = new Date(value.fetchedAt);
          if (Number.isFinite(date.getTime())) {
            return date;
          }
        }
      } catch {
        continue;
      }
    }
  }

  return null;
}

async function pruneHistory(retentionDays) {
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1_000;
  const files = await listHistoryFiles();
  let removed = 0;

  for (const name of files) {
    const date = new Date(`${name.slice(0, 10)}T00:00:00+08:00`);
    if (!Number.isFinite(date.getTime()) || date.getTime() >= cutoff) {
      continue;
    }

    await rm(join(HISTORY_DIR, name), { force: true });
    removed += 1;
  }

  return removed;
}

async function main() {
  const intervalMinutes = positiveInt(process.env.COLLECT_INTERVAL_MINUTES, 60);
  const retentionDays = positiveInt(process.env.RETENTION_DAYS, 30);
  const force = process.env.FORCE === '1' || process.argv.includes('--force');

  await mkdir(HISTORY_DIR, { recursive: true });

  if (!force) {
    const last = await readLastSnapshotAt();
    if (last) {
      const elapsedMs = Date.now() - last.getTime();
      // 留 3 分钟宽限，避免外部触发或队列延迟让 30 分钟档被误判为未到间隔。
      const thresholdMs = intervalMinutes * 60_000 - 3 * 60_000;

      if (elapsedMs < thresholdMs) {
        log('未到采集间隔，跳过', {
          last: last.toISOString(),
          intervalMinutes,
          elapsedMinutes: Math.round(elapsedMs / 60_000),
        });
        return;
      }
    }
  }

  const items = await withRetry('微博热搜', async () => {
    const payload = await fetchJson(WEIBO_URL, 'https://weibo.com/');
    return parseWeiboPayload(payload);
  }, 3);

  const platformResults = await Promise.allSettled([
    withRetry('百度热榜', async () => parseBaiduPayload(await fetchJson(BAIDU_URL, 'https://top.baidu.com/')), 2),
    withRetry('抖音热榜', async () => parseDouyinPayload(await fetchJson(DOUYIN_URL, 'https://www.douyin.com/')), 2),
  ]);

  const platforms = [];
  for (const [index, result] of platformResults.entries()) {
    if (result.status === 'fulfilled') {
      platforms.push(...result.value);
    } else {
      warn(`${index === 0 ? '百度' : '抖音'}热榜抓取失败，本轮跳过`, {
        reason: errorMessage(result.reason),
      });
    }
  }

  const snapshot = {
    fetchedAt: new Date().toISOString(),
    items,
    platforms,
  };

  const file = join(HISTORY_DIR, `${chinaDateKey(new Date(snapshot.fetchedAt))}.jsonl`);
  await appendFile(file, `${JSON.stringify(snapshot)}\n`, 'utf8');

  const removed = await pruneHistory(retentionDays);

  log('采集完成', {
    file: file.slice(ROOT.length + 1),
    items: items.length,
    baidu: platforms.filter((item) => item.platform === 'baidu').length,
    douyin: platforms.filter((item) => item.platform === 'douyin').length,
    removed,
  });
}

main().catch((error) => {
  console.error(`[${new Date().toISOString()}] 采集失败：${errorMessage(error)}`);
  process.exitCode = 1;
});
