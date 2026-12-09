# content-hotsearch-collector

每 30 分钟采集微博、百度、抖音热榜快照，按天写入 `history/YYYY-MM-DD.jsonl`，并由 GitHub Actions 自动提交。

采集的是公开榜单数据，不包含登录态与用户信息。

## 数据格式

每行一个快照：

```json
{
  "fetchedAt": "2026-12-09T02:00:00.000Z",
  "items": [
    {
      "rank": 1,
      "title": "热搜词条",
      "query": "#热搜词条#",
      "url": "https://s.weibo.com/weibo?q=%23%E7%83%AD%E6%90%9C%E8%AF%8D%E6%9D%A1%23",
      "heat": 1234567,
      "label": "热",
      "category": ""
    }
  ],
  "platforms": [
    {
      "platform": "baidu",
      "rank": 1,
      "title": "百度热榜词条",
      "heat": null,
      "url": "https://www.baidu.com/s?wd=..."
    }
  ]
}
```

- `items`：微博热搜，最多 50 条，与桌面端快照格式兼容。
- `platforms`：百度、抖音热榜，最多各 50 条；任一平台失败时该字段只包含成功的数据。
- 日期文件名按 `Asia/Shanghai` 时区切分。

## 采集频率

默认每 30 分钟一次，由 `.github/workflows/collect.yml` 的 cron 控制：

```yaml
- cron: '*/30 * * * *'
```

采集间隔可以通过仓库变量调整，不需要改代码：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `COLLECT_INTERVAL_MINUTES` | `30` | 距上一条快照不足该值时直接跳过；支持 30、60、120、360、1440 等 |
| `RETENTION_DAYS` | `30` | 自动删除超过该天数的历史文件 |

设置位置：仓库 **Settings → Secrets and variables → Actions → Variables**。

注意：变量只能让采集**变稀**，不能超过 cron 的频率。要把间隔降到 30 分钟以下，必须同时修改 cron，例如每 10 分钟：

```yaml
- cron: '*/10 * * * *'
```

按 30 分钟运行，私有仓库每月约 1440 次任务；按每次 30–60 秒估算约 720–1440 分钟，通常仍在 2000 分钟免费额度内。

## 失败与并发

- 每次定时任务是独立运行，某一次失败**不会阻塞**后续任务。
- 微博热搜是必需数据源，失败会重试 3 次；仍失败则本次任务标记为失败。
- 百度、抖音是可选数据源，失败只记录警告，不影响微博快照落盘。
- 单次任务最长 5 分钟，超时会自动结束。
- 同一时间只保留一个采集任务：新任务会取消正在运行的旧任务，避免排队堆积。
- GitHub 的定时任务可能延迟数分钟，甚至在高负载时跳过；脚本会按实际时间判断是否需要采集。

## 手动触发

在 **Actions → collect → Run workflow** 中执行，默认勾选 `force`，会忽略间隔立即采集一次。

本地运行：

```bash
node collect.mjs
node collect.mjs --force
```

本地调试可指定输出目录，避免污染仓库：

```bash
DATA_DIR=.tmp/history node collect.mjs --force
```

## 数据保留与仓库体积

- 默认保留 30 天，超期文件会被删除。
- 每 30 分钟一条快照，单条约 35–40 KB；30 天约 50–60 MB。
- 删除旧文件不会清理 Git 历史；如果长期运行后仓库过大，可以定期重新初始化仓库或改用 Release/对象存储归档。

## 导入桌面端

仓库里的 `history/*.jsonl` 可以直接复制到桌面端数据目录的 `history/` 下用于回测：

```text
E:\工具包\TARE\Spark\weibo-hot-search\history
```

回测模块直接回放快照，不依赖 `index.json`。如果要让桌面端实时页面使用这些历史数据，需要另外生成 `index.json`。

## 注意事项

- GitHub 定时任务在 UTC 时区；当前每 30 分钟执行不受影响。如果改成每天固定时间，记得换算成北京时间。
- 仓库连续 60 天没有任何提交时，GitHub 可能自动停用定时工作流；本仓库每次采集都会提交，正常运行时不会触发。
- 请控制采集频率，避免对目标站点造成压力。
