# Production Readiness Notes

這份文件對應簡報裡不能只靠畫面 demo 的維運項目:log、trace、備份、還原、單點故障。

## Logging

目前 API 與 Worker 都用 Pino 輸出 JSON structured logs:

- `timestamp`
- `level`
- `service`
- Fastify request log 內建 `reqId`
- error object / message

Demo 環境直接查 Docker logs:

```bash
docker compose -f docker-compose.prod.yml logs -f nc-api nc-worker
```

正式環境建議接:

- Oracle Logging / CloudWatch / GCP Cloud Logging,或
- Loki + Promtail + Grafana

## Distributed Tracing

目前已把 API request logs、BullMQ job id、worker logs、audit logs 分開保留,而且 report job 會帶 `traceId` 從 API 進 BullMQ 到 Worker,可以追查:

1. 使用者送出 request
2. API enqueue report job
3. Worker process job
4. DB report / notification / audit log 更新

正式 production 建議下一步導入 OpenTelemetry,把 span 輸出到 Tempo 或 Jaeger。

## Database Backup / Recovery

Demo 環境是 PostgreSQL container volume。正式環境應改為 managed PostgreSQL 或固定排程 dump。

建議備份策略:

- Daily full backup:保留 7-14 天
- Pre-demo / pre-release manual backup
- Recovery drill:定期還原到 staging DB 驗證 dump 可用

Container demo 可手動備份:

```bash
docker exec nc-postgres pg_dump -U nc native_cloud > backup-$(date +%Y%m%d-%H%M%S).sql
```

還原:

```bash
cat backup.sql | docker exec -i nc-postgres psql -U nc native_cloud
```

## Single Point Of Failure Plan

目前 demo 已有:

- Oracle Load Balancer + 兩台 API VM
- BullMQ queue 削峰
- Worker 非同步寫入 DB
- Redis queue persistence volume
- PostgreSQL persistent volume

Production 強化:

- API:多 instance + health check + rolling deploy
- Worker:至少 2 個 worker instance,並以 queue depth 擴容
- Redis:開 AOF/RDB persistence,production 用 managed Redis 或 Redis Sentinel
- PostgreSQL:managed DB,自動備份,跨區 replica 或 point-in-time recovery
- Observability:Prometheus alerts + centralized logging + on-call channel

## Demo Wording

可以說:「我們有實作 API metrics、queue metrics、worker heartbeat、Prometheus/Grafana dashboard 與告警規則。集中式 logging、full tracing、DB 備援是 production rollout plan,不會在 finals demo 假裝已經完整上線。」
