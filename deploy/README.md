# 部署說明 — 天災員工安全確認系統 Demo

雙軌部署：
1. **Cloud Run**（公開網址，給 mentor 點開看）
2. **本地 Minikube**（現場展示 K8s HPA 自動擴縮）

---

## 一、Cloud Run 部署（5 分鐘）

> Cloud Run 每月 200 萬請求免費，底層就是 Knative on K8s。

```bash
# 0. 先安裝 gcloud CLI 並登入
gcloud auth login
gcloud config set project <你的-project-id>

# 1. 把 demo.html 複製進 deploy 資料夾（讓 Docker build context 看得到）
cp demo.html deploy/demo.html

# 2. 從 deploy 目錄部署（會自動 build image 推到 Artifact Registry）
cd deploy
gcloud run deploy safety-demo \
  --source . \
  --region asia-east1 \
  --allow-unauthenticated \
  --port 8080
```

部署完會吐一個 `https://safety-demo-xxx.a.run.app` 網址，直接打開就是 demo。

---

## 二、本地 Minikube 部署（現場展示 K8s）

### 前置安裝
- Docker Desktop
- Minikube：`choco install minikube` 或從官網下載
- kubectl：`choco install kubernetes-cli`

### 步驟

```bash
# 1. 啟動 minikube
minikube start --driver=docker

# 2. 切換到 minikube 的 docker daemon（這樣 build 出來的 image 它看得到）
eval $(minikube docker-env)

# 3. 把 demo.html 複製進 deploy 後 build image
cp demo.html deploy/demo.html
cd deploy
docker build -t safety-demo:latest .

# 4. 套用所有 K8s 設定
kubectl apply -f k8s/

# 5. 開啟 metrics server（HPA 需要）
minikube addons enable metrics-server

# 6. 看 pod 起來沒
kubectl get pods -w

# 7. 開啟 service（會自動開瀏覽器）
minikube service safety-demo
```

### 現場展示 HPA 自動擴縮

```bash
# 開兩個 terminal

# Terminal A：監看 pod 數量
kubectl get hpa safety-demo -w
kubectl get pods -l app=safety-demo -w

# Terminal B：壓測（用 hey 或 ab）
hey -z 2m -c 50 http://$(minikube ip):30080/

# 30 秒內可以看到 pod 從 2 → 5 → 10
# 停止壓測 2 分鐘後 pod 會慢慢縮回 2
```

這就是課堂上講的 **HPA（Horizontal Pod Autoscaler）水平自動擴縮**。

---

## 三、檔案說明

| 檔案 | 用途 |
|------|------|
| `Dockerfile` | 把 demo.html 包成 nginx 容器 |
| `nginx.conf` | nginx 設定，提供 `/healthz` 健康檢查端點 |
| `k8s/deployment.yaml` | 定義 pod 怎麼跑（image、資源限制、健康檢查） |
| `k8s/service.yaml` | 定義對外連線埠（NodePort 30080） |
| `k8s/hpa.yaml` | 自動擴縮規則（CPU > 50% 就擴，2~10 個 pod） |

---

## 四、為什麼這樣設計（給報告寫）

| 階段 | 方案 | 原因 |
|------|------|------|
| MVP 公開展示 | Cloud Run | Serverless、自動擴縮到 0、零運維、免費額度大 |
| K8s 概念演示 | Minikube + HPA | 對應 12-Factor 的 Concurrency、Disposability、Stateless |
| Phase 2 正式環境（未來） | GKE Autopilot | 流量穩定後轉真實 K8s 叢集 |

這就是 **雲原生成熟度演進**：從 Serverless → Managed K8s → 自管 K8s。
