#!/usr/bin/env bash
# kagent on this machine: a kind cluster, kagent and Agent Substrate, the hub's Harness and a narrow service account.
# Idempotent. Your kubectl and docker contexts are left alone: the kubeconfigs go in .local/.
set -euo pipefail
cd "$(dirname "$0")/../.."
VERSION=1.1.1
CLUSTER=landhub
HELM_VERSION=v3.22.2
CLI=${KAGENT_CLI:-$PWD/.tools/kagent}
mkdir -p .local .tools/bin
export PATH=$PWD/.tools/bin:$PATH
ADMIN=$PWD/.local/admin.kubeconfig
k() { kubectl --kubeconfig "$ADMIN" "$@"; }
step() { printf '\n== %s\n' "$*"; }

if [ ! -x "$CLI" ]; then
  step "kagent CLI $VERSION"
  os=$(uname -s | tr '[:upper:]' '[:lower:]'); arch=$(uname -m); case "$arch" in x86_64) arch=amd64 ;; aarch64) arch=arm64 ;; esac
  base=https://github.com/kagent-dev/kagent/releases/download/v$VERSION/kagent-$os-$arch
  curl -fsSL "$base" -o .tools/kagent.new; want=$(curl -fsSL "$base.sha256" | cut -d' ' -f1)
  got=$(shasum -a 256 .tools/kagent.new | cut -d' ' -f1)
  [ "$want" = "$got" ] || { echo "kagent CLI checksum mismatch" >&2; exit 1; }
  chmod +x .tools/kagent.new && mv .tools/kagent.new "$CLI"
fi

# kagent 1.1.1's installer fails with Helm 4 (kagent-dev/kagent#3508), so this project keeps its own Helm 3.
if [ ! -x .tools/bin/helm ]; then
  step "Helm $HELM_VERSION"
  os=$(uname -s | tr '[:upper:]' '[:lower:]'); arch=$(uname -m); case "$arch" in x86_64) arch=amd64 ;; aarch64) arch=arm64 ;; esac
  url=https://get.helm.sh/helm-$HELM_VERSION-$os-$arch.tar.gz; tmp=$(mktemp -d)
  curl -fsSL "$url" -o "$tmp/helm.tgz"; want=$(curl -fsSL "$url.sha256sum" | cut -d' ' -f1)
  [ "$want" = "$(shasum -a 256 "$tmp/helm.tgz" | cut -d' ' -f1)" ] || { echo "Helm checksum mismatch" >&2; exit 1; }
  tar -xzf "$tmp/helm.tgz" -C "$tmp" && mv "$tmp/$os-$arch/helm" .tools/bin/helm && rm -rf "$tmp"
fi

step "kind cluster $CLUSTER"
if kind get clusters 2>/dev/null | grep -qx "$CLUSTER"; then
  kind get kubeconfig --name "$CLUSTER" >"$ADMIN"; echo exists
else
  KIND_EXPERIMENTAL_DOCKER_NETWORK=landhub-kind kind create cluster --config deploy/kind/cluster.yaml --kubeconfig "$ADMIN"
fi
chmod 600 "$ADMIN"
docker exec "$CLUSTER-control-plane" sysctl -qw net.ipv4.conf.all.proxy_arp=1

step "kagent $VERSION"
if helm --kubeconfig "$ADMIN" status kagent -n kagent >/dev/null 2>&1; then echo installed; else
  # The CLI wants a key for every provider, even a keyless one.
  KUBECONFIG="$ADMIN" OLLAMA_API_KEY=unused "$CLI" --config deploy/kind/kagent-config.yaml --timeout 15m install --namespace kagent
fi
k rollout status deployment/kagent-controller -n kagent --timeout=300s

step "the agents' way to the hub"
HOST_IP=$(docker exec "$CLUSTER-control-plane" getent ahostsv4 host.docker.internal | awk 'NR==1{print $1}')
[ -n "$HOST_IP" ] || { echo "the cluster can't find this machine (host.docker.internal)" >&2; exit 1; }
sed "s/HOST_IP/$HOST_IP/" deploy/kind/bridge.yaml | k apply -f - -f deploy/kind/tools.yaml

step "the model"
# From the environment, or .env. The key goes straight into the cluster: the hub never has it.
setting() { local v="${!1:-}"; [ -n "$v" ] || v=$(sed -n "s/^$1=//p" .env 2>/dev/null | tail -1); printf '%s' "${v:-${2:-}}"; }
PROVIDER=$(setting MODEL_PROVIDER stub); MODEL=$(setting MODEL_NAME); KEY=$(setting MODEL_API_KEY); BASE=$(setting MODEL_BASE_URL)
HERE=http://landhub-host.kagent.svc.cluster.local
case "$PROVIDER" in
  stub) PROVIDER=OpenAI MODEL=scripted KEY=dev-stub EXTRA="openAI: { baseUrl: \"$HERE:4310/v1\", apiFormat: chatCompletions }"; echo "a scripted stand-in, not a real model: set MODEL_PROVIDER for one" ;;
  LiteLLM)
    KEY=$(setting LITELLM_MASTER_KEY); [ -n "$KEY" ] || { echo "no LITELLM_MASTER_KEY: run pnpm setup:env" >&2; exit 1; }
    docker compose --env-file .env -f deploy/dev/compose.yaml --profile models up -d --wait litellm
    PROVIDER=OpenAI MODEL=${MODEL:-hub} EXTRA="openAI: { baseUrl: \"${BASE:-$HERE:44000/v1}\", apiFormat: chatCompletions }"; echo "through LiteLLM: $(setting LITELLM_MODEL "the default in deploy/dev/compose.yaml")" ;;
  Anthropic) MODEL=${MODEL:-claude-opus-5-6}; EXTRA=${BASE:+"anthropic: { baseUrl: \"$BASE\" }"} ;;
  OpenAI) [ -n "$MODEL" ] || { echo "set MODEL_NAME" >&2; exit 1; }; EXTRA=${BASE:+"openAI: { baseUrl: \"$BASE\" }"} ;;
  Ollama) echo "Ollama is reached through LiteLLM: set MODEL_PROVIDER=LiteLLM and LITELLM_MODEL=ollama_chat/<model>" >&2; exit 1 ;;
  *) echo "MODEL_PROVIDER must be stub, LiteLLM, Anthropic or OpenAI" >&2; exit 1 ;;
esac
[ -n "$KEY" ] || { echo "set MODEL_API_KEY" >&2; exit 1; }
k apply -f - <<M
apiVersion: v1
kind: Secret
metadata: { name: landhub-model, namespace: kagent }
data: { api-key: "$(printf '%s' "$KEY" | base64 | tr -d '\n')" }
---
apiVersion: api.kagent.dev/v1alpha3
kind: ModelConfig
metadata: { name: landhub-model, namespace: kagent }
spec:
  provider: $PROVIDER
  model: "$MODEL"
  apiKeySecret: landhub-model
  apiKeySecretKey: api-key
  ${EXTRA:-}
M
echo "$PROVIDER $MODEL"

step "the hub's access"
k apply -f deploy/kind/nodeports.yaml -f deploy/kind/harness.yaml -f deploy/kind/access.yaml
for _ in $(seq 1 30); do TOKEN=$(k -n kagent get secret landhub-token -o jsonpath='{.data.token}' | base64 -d); [ -n "$TOKEN" ] && break; sleep 1; done
[ -n "$TOKEN" ] || { echo "the service account token wasn't issued" >&2; exit 1; }
SERVER=$(k config view --raw --minify -o jsonpath='{.clusters[0].cluster.server}')
CA=$(k config view --raw --minify -o jsonpath='{.clusters[0].cluster.certificate-authority-data}')
umask 077
cat >.local/hub.kubeconfig <<K
apiVersion: v1
kind: Config
current-context: landhub
clusters: [{ name: landhub, cluster: { server: "$SERVER", certificate-authority-data: "$CA" } }]
users: [{ name: landhub, user: { token: "$TOKEN" } }]
contexts: [{ name: landhub, context: { cluster: landhub, user: landhub, namespace: kagent } }]
K
if [ -n "$(k get agents -n kagent -l app.kubernetes.io/managed-by=landhub -o name)" ]; then
  step "running agents take over the settings"
  # Until an agent is rebuilt, kagent goes on answering with the old model.
  sleep 3
  k wait agents -n kagent -l app.kubernetes.io/managed-by=landhub --for=condition=Ready --timeout=600s
fi
echo "ready: controller http://127.0.0.1:48083, UI http://127.0.0.1:48082"
