# Observability(本地 Prometheus + Grafana)

對應 PDF 評分項「**穩定性監控、告警、監控指標定義收集分析**(10%)」。

## 啟動

```bash
# 起 postgres + redis + prometheus + grafana
docker compose --profile observability up -d

# 跑 API(它本身曝露 /metrics)
npm run dev:api
```

## 開瀏覽器

| 服務 | 網址 | 帳號 |
|---|---|---|
| Prometheus | http://localhost:9090 | — |
| Grafana | http://localhost:3000 | admin / admin(或匿名 Viewer)|
| API `/metrics` 原始輸出 | http://localhost:4100/metrics | — |

Grafana 啟動後會自動載入 `nc-safety API` Dashboard,有 8 個面板:

1. HTTP request rate per route(req/s)
2. p95 latency per route(seconds)
3. Error rate(4xx + 5xx)
4. Process resident memory
5. BullMQ queue backlog(waiting / active / delayed / failed)
6. Worker heartbeat age(seconds)
7. Worker last job duration(milliseconds)
8. Worker observed job outcomes

## 採集的指標來源

API 用 `fastify-metrics` 套件,在 `app.register(metricsPlugin, { endpoint: "/metrics", routeMetrics: { enabled: true } })` 處掛載。會曝露:

- 全部 Node `process_*` / `nodejs_*` runtime 指標(via `prom-client` 預設 collector)
- `http_request_duration_seconds_*`(histogram with route + status_code labels)— 給 RPS / latency / error rate 用
- `nc_queue_jobs{queue,state}`— BullMQ queue depth / failed jobs / repeatable jobs
- `nc_worker_up{worker,queue}` 與 `nc_worker_heartbeat_age_seconds{worker,queue}`— Worker heartbeat 健康狀態
- `nc_worker_last_job_duration_ms{queue}`— Worker 最近一次 job 處理時間
- `nc_worker_jobs_observed{queue,status}`— Worker 實際處理 job 結果

## 告警規則

`prometheus.yml` 已載入 `alerts.yml`,目前定義:

- API target down
- API 5xx error rate > 5%
- API p95 latency > 500 ms
- Queue backlog > 1000 in-flight jobs
- Queue failed jobs > 0
- Worker heartbeat missing / stale

本作業範圍提供 Prometheus alert rules;正式 production 會再接 Alertmanager 或雲端通知通道。

## Prod / Oracle 部署

`prometheus.yml` 的 target `host.docker.internal:4100` 是「Prometheus 容器去打 Host 上的 API」。

到 Oracle Cloud 那種 docker compose 同網路裡跑時,改成 `nc-api:4100` 即可(同網路內 service 名稱就是 hostname)。
