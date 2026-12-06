# MeshMonitor Helm Chart

This Helm chart deploys MeshMonitor, a web application for monitoring Meshtastic mesh networks over IP, to a Kubernetes cluster.

## Prerequisites

- Kubernetes 1.19+
- Helm 3.0+
- A Meshtastic device with WiFi/Ethernet connectivity
- Network access to your Meshtastic node from the Kubernetes cluster

## Installation

### From the Helm repository (recommended)

MeshMonitor publishes a Helm repository at `https://meshmonitor.org/charts`, so you can install without cloning this repo:

```bash
helm repo add meshmonitor https://meshmonitor.org/charts
helm repo update

# See available chart versions
helm search repo meshmonitor

# Install (create custom-values.yaml first — see Quick Start below)
helm install meshmonitor meshmonitor/meshmonitor -f custom-values.yaml
```

Pin a specific version with `--version <x.y.z>`. The repository tracks the latest released chart; for older versions, install from a checkout (below) at the matching tag.

### Quick Start

1. **Update the required configuration values**

   Optionally create a `custom-values.yaml` file with your Meshtastic node IP
   to seed the first source on first boot. Leave it out to add sources from
   the UI after install:

   ```yaml
   env:
     meshtasticNodeIp: "192.168.1.100"  # Optional: your Meshtastic node IP
   ```

2. **Install the chart**

   From the Helm repository:

   ```bash
   helm install meshmonitor meshmonitor/meshmonitor -f custom-values.yaml
   ```

   Or from a local checkout of this repository:

   ```bash
   helm install meshmonitor ./helm/meshmonitor -f custom-values.yaml
   ```

3. **Access the application**

   The default installation creates a ClusterIP service. To access it:

   ```bash
   # Port forward to access locally
   kubectl port-forward svc/meshmonitor 8080:80
   ```

   Then open http://localhost:8080 in your browser.

### Installing with Ingress

To expose MeshMonitor via an Ingress:

```yaml
# custom-values.yaml
env:
  meshtasticNodeIp: "192.168.1.100"

ingress:
  enabled: true
  className: "nginx"
  hosts:
    - host: meshmonitor.example.com
      paths:
        - path: /
          pathType: Prefix
  tls:
    - secretName: meshmonitor-tls
      hosts:
        - meshmonitor.example.com
```

Then install:

```bash
helm install meshmonitor ./helm/meshmonitor -f custom-values.yaml
```

### Installing with a Gateway API HTTPRoute

If your cluster uses the [Gateway API](https://gateway-api.sigs.k8s.io/) instead of Ingress, enable an `HTTPRoute` (disabled by default). This requires the Gateway API CRDs installed and a `Gateway` already provisioned. Use this **or** Ingress, not both.

```yaml
# custom-values.yaml
env:
  meshtasticNodeIp: "192.168.1.100"

httpRoute:
  enabled: true
  parentRefs:
    - name: my-gateway          # the Gateway to attach to
      namespace: gateway-system
      sectionName: https        # optional: a specific listener
  hostnames:
    - meshmonitor.example.com
```

The chart routes the matched traffic to the MeshMonitor service automatically. Customize `matches`, add `filters` (e.g. `URLRewrite` for subfolder hosting), or append fully-specified `additionalRules` as needed — see the values reference below. On clusters with older Gateway API CRDs, set `httpRoute.apiVersion: gateway.networking.k8s.io/v1beta1`.

### Installing in a Subfolder

To deploy MeshMonitor at a subfolder path (e.g., `https://example.com/meshmonitor/`):

```yaml
# custom-values.yaml
env:
  meshtasticNodeIp: "192.168.1.100"
  baseUrl: "/meshmonitor"

ingress:
  enabled: true
  className: "nginx"
  hosts:
    - host: example.com
      paths:
        - path: /meshmonitor
          pathType: Prefix
```

## Configuration

### Bootstrap Source

`env.meshtasticNodeIp` is optional and empty by default. When set, it seeds the
first Meshtastic source on a fresh install. When empty, the chart does not set
`MESHTASTIC_NODE_IP` and you add sources from the UI. Changing it after the
first boot does not change an existing source.

```yaml
env:
  meshtasticNodeIp: "192.168.1.100"
```

### Complete Values.yaml Structure

Below is the complete tree of configurable values:

```yaml
env:
  meshtasticNodeIp: ""                 # Optional - seeds the first source on first boot
  nodeEnv: "production"                # Environment mode
  port: "3001"                         # Server port (should match service.targetPort)
  baseUrl: ""                          # Runtime base URL path for subfolder deployment (e.g., "/meshmonitor")

# Image configuration
image:
  repository: "ghcr.io/yeraze/meshmonitor"
  pullPolicy: "IfNotPresent"
  tag: "latest"

# Number of replicas
replicaCount: 1

# Service configuration
service:
  type: "ClusterIP"
  port: 80
  targetPort: 3001
  extraPorts: []                        # additional container/Service ports, e.g. Virtual Node
    # - name: virtual-node
    #   port: 4404
    #   targetPort: 4404
    #   nodePort: 30404                 # type NodePort/LoadBalancer only
  annotations: {}                       # e.g. metallb.io/loadBalancerIPs: 192.168.1.240
  nodePort: null                        # fixed nodePort for the web UI port
  loadBalancerIP: ""                    # LoadBalancer only; deprecated upstream, prefer annotations
  loadBalancerClass: ""                 # LoadBalancer only
  loadBalancerSourceRanges: []          # LoadBalancer only
  externalTrafficPolicy: ""             # LoadBalancer/NodePort only, e.g. Local

# Optional separate Service for Virtual Node port(s) (disabled by default)
virtualNodeService:
  enabled: false
  type: LoadBalancer
  annotations: {}
  loadBalancerIP: ""
  loadBalancerClass: ""
  loadBalancerSourceRanges: []
  externalTrafficPolicy: ""
  ports:
    - name: virtual-node
      port: 4404
      targetPort: 4404

# Ingress configuration
ingress:
  enabled: false
  className: ""
  annotations: {}
    # kubernetes.io/ingress.class: nginx
    # cert-manager.io/cluster-issuer: letsencrypt-prod
  hosts:
    - host: "meshmonitor.local"
      paths:
        - path: /
          pathType: Prefix
  tls: []
    # - secretName: meshmonitor-tls
    #   hosts:
    #     - meshmonitor.local

# Gateway API HTTPRoute (alternative to ingress; disabled by default)
httpRoute:
  enabled: false
  apiVersion: gateway.networking.k8s.io/v1   # v1beta1 on older Gateway API CRDs
  annotations: {}
  labels: {}
  parentRefs: []                              # required when enabled
    # - name: my-gateway
    #   namespace: gateway-system
    #   sectionName: https
  hostnames: []
    # - meshmonitor.example.com
  matches:                                    # default rule path match(es)
    - path:
        type: PathPrefix
        value: /
  filters: []                                 # optional HTTPRouteFilters for the default rule
  additionalRules: []                         # extra fully-specified rules (own matches/backendRefs)

# Persistent storage for SQLite database
persistence:
  enabled: true
  # storageClass: ""
  accessMode: "ReadWriteOnce"
  size: "1Gi"
  # existingClaim: ""

# Resource limits and requests
resources: {}
  # limits:
  #   cpu: 500m
  #   memory: 512Mi
  # requests:
  #   cpu: 250m
  #   memory: 256Mi

# Node selector for pod assignment
nodeSelector: {}

# Tolerations for pod assignment
tolerations: []

# Affinity for pod assignment
affinity: {}

# Run the pod on the node's network, for Virtual Node discovery over mDNS
# (see "Letting the Meshtastic app find the Virtual Node" below)
hostNetwork: false

# Security context
podSecurityContext:
  fsGroup: 1000
  fsGroupChangePolicy: OnRootMismatch
  # supplementalGroups: [20]   # serial device group (dialout), see below

securityContext:
  runAsUser: 1000
  runAsGroup: 1000
  runAsNonRoot: true
  readOnlyRootFilesystem: false
  allowPrivilegeEscalation: false
  capabilities:
    drop:
      - ALL
  seccompProfile:
    type: RuntimeDefault
```

### Non-root user and existing volumes

The MeshMonitor container runs as uid/gid 1000 (the image's `node` user) and
never as root. The entrypoint detects the non-root uid and skips the steps that
need root (PUID/PGID, serial-device groups, `/data` chown); `fsGroup` gives the
process access to the PVC instead.

- **PVCs created by this chart** were always written by uid 1000 — nothing to do.
- **A PVC first written by a root-run container** (for example data migrated
  from a Docker install) is re-grouped to 1000 and made group-writable by the
  kubelet through `fsGroup` when it mounts. `fsGroupChangePolicy: OnRootMismatch`
  makes that walk happen once, not on every pod start.
- **Volumes without fsGroup support** (`hostPath`, some NFS exports) must be
  chowned once by hand: `chown -R 1000:1000 <path>`.
- **Serial devices** passed into the pod are opened by uid 1000. Add the
  device's owning group on the node to `podSecurityContext.supplementalGroups`
  (check it with `stat -c %g /dev/ttyUSB0` on the node; `dialout` is 20 on
  Debian/Ubuntu).

## Common Configuration Examples

### Minimal Production Setup

```yaml
env:
  meshtasticNodeIp: "192.168.1.100"

persistence:
  enabled: true
  size: "2Gi"

resources:
  limits:
    cpu: 500m
    memory: 512Mi
  requests:
    cpu: 250m
    memory: 256Mi
```

### Using Existing PersistentVolumeClaim

```yaml
persistence:
  enabled: true
  existingClaim: "my-existing-pvc"
```

### Exposing via LoadBalancer

```yaml
service:
  type: LoadBalancer
  port: 80
```

### Exposing a Virtual Node Server port

Virtual Node is enabled per source from the Dashboard, not via chart values (see
[Virtual Node Server](https://meshmonitor.org/configuration/virtual-node)), so the
chart doesn't know which port(s) you'll pick. Add an entry to `service.extraPorts`
for each Virtual Node port you enable — this opens it on both the container and
the Service, matching the port you configure in the Dashboard:

```yaml
service:
  extraPorts:
    - name: virtual-node
      port: 4404
      targetPort: 4404
```

### Pinning the LoadBalancer IP

Most bare-metal load balancers pick a Service's IP from an annotation. Set it
with `service.annotations` (or `virtualNodeService.annotations`, below):

| Load balancer | Annotation |
|---------------|------------|
| MetalLB 0.13+ | `metallb.io/loadBalancerIPs` (older: `metallb.universe.tf/loadBalancerIPs`) |
| kube-vip | `kube-vip.io/loadbalancerIPs` |
| Cilium LB-IPAM | `lbipam.cilium.io/ips` |

```yaml
service:
  type: LoadBalancer
  annotations:
    metallb.io/loadBalancerIPs: 192.168.1.240
  extraPorts:
    - name: virtual-node
      port: 4404
      targetPort: 4404
```

`service.loadBalancerIP`, `loadBalancerClass` and `loadBalancerSourceRanges`
render only when `type: LoadBalancer`; `externalTrafficPolicy` and each port's
`nodePort` render for `LoadBalancer` or `NodePort`. Kubernetes deprecated
`loadBalancerIP` in favour of the annotations above, but some load balancers
still honour it.

**k3s:** the built-in ServiceLB (klipper-lb) can't pin an IP; it answers on the
node IPs. Install MetalLB, kube-vip or Cilium LB-IPAM (with k3s started with
`--disable servicelb`) to choose the address, or use `type: NodePort`.

### Web UI behind an Ingress, Virtual Node on a LoadBalancer

An Ingress or HTTPRoute can't carry Virtual Node traffic: it proxies HTTP, and
the Virtual Node speaks the raw Meshtastic TCP protocol. Enable
`virtualNodeService` to get a second Service with its own type, annotations and
load-balancer fields that exposes only the Virtual Node port(s). It selects the
same pod and adds a container port for each entry; a port already in
`service.extraPorts` (same name, or same port and protocol) is not added twice.

```yaml
service:
  type: ClusterIP             # web UI stays internal, behind the Ingress

ingress:
  enabled: true
  # ...hosts/tls as usual

virtualNodeService:
  enabled: true
  type: LoadBalancer
  annotations:
    metallb.io/loadBalancerIPs: 192.168.1.241
  externalTrafficPolicy: Local  # keep the client's source IP
  ports:
    - name: virtual-node
      port: 4404
      targetPort: 4404
```

The Service takes the main Service's name plus `-virtual-node`.

### Letting the Meshtastic app find the Virtual Node

MeshMonitor can announce each Virtual Node over mDNS, so the Meshtastic app
lists it under network devices. mDNS only reaches the LAN from the node's own
network, and inside Kubernetes the server does not announce unless told to.
Set both:

```yaml
hostNetwork: true
extraEnv:
  - name: MDNS_ANNOUNCE
    value: "true"
```

`hostNetwork: true` also sets `dnsPolicy: ClusterFirstWithHostNet`, so
in-cluster names still resolve. It opens every port the pod listens on (web
UI, Virtual Node ports) on the node's own address, not only through the
Service. Two pods with host networking on one node can't share a port. Reticulum
attach mode turns host networking on by itself. Without host networking, enter
the Virtual Node's LoadBalancer or NodePort address in the app by hand. See
[Network discovery](https://meshmonitor.org/configuration/virtual-node#network-discovery).

### Reticulum Bridge Sidecar

To attach MeshMonitor to a [Reticulum Network Stack](https://reticulum.network/) deployment,
enable the `reticulum` block (disabled by default; a default install renders identically
whether this section is set):

```yaml
reticulum:
  enabled: true
  image: "ghcr.io/yeraze/meshmonitor-rns-bridge:latest"
  mode: "attach"                  # attach | tcp_peer
  configDir: "/root/.reticulum"   # host path to the RNS config dir (attach mode)
  token: "changeme"               # REQUIRED when enabled — shared secret (BRIDGE_TOKEN)
  bind: "127.0.0.1:8765"          # bridge's own WebSocket listen address
```

This adds a second container (`meshmonitor-rns-bridge`, its own image, kept separate from
the main image because RNS/LXMF carry the non-OSI Reticulum License) to the pod. In `attach`
mode the chart sets `hostNetwork: true` on the whole pod (the shared-instance RPC socket the
bridge attaches to only listens on `127.0.0.1`) and hostPath-mounts `configDir` read-only
pin the pod to the node that path exists on with `nodeSelector`/`affinity` if your cluster has
more than one node. See the [Reticulum Bridge deployment guide](https://meshmonitor.org/deployment/RETICULUM_BRIDGE_GUIDE)
for the full walkthrough, the `tcp_peer` alternative, and `rpc_key` troubleshooting.

## Upgrading

To upgrade an existing release:

```bash
helm upgrade meshmonitor ./helm/meshmonitor -f custom-values.yaml
```

## Uninstalling

To uninstall the release:

```bash
helm uninstall meshmonitor
```

**Note:** This will not delete the PersistentVolumeClaim by default. To delete it:

```bash
kubectl delete pvc meshmonitor
```

## Troubleshooting

### Cannot connect to Meshtastic node

1. Verify the `meshtasticNodeIp` is correct
2. Ensure the Kubernetes cluster can reach the Meshtastic node:
   ```bash
   kubectl run -it --rm debug --image=busybox --restart=Never -- wget -O- http://YOUR_NODE_IP
   ```
3. Check the logs:
   ```bash
   kubectl logs -l app.kubernetes.io/name=meshmonitor
   ```

### Database errors

1. Check if the PVC is bound:
   ```bash
   kubectl get pvc
   ```
2. Verify pod has write access to `/data`:
   ```bash
   kubectl exec -it deployment/meshmonitor -- ls -la /data
   ```

### Pod not starting

Check pod events and logs:
```bash
kubectl describe pod -l app.kubernetes.io/name=meshmonitor
kubectl logs -l app.kubernetes.io/name=meshmonitor
```

## Architecture

The Helm chart creates the following Kubernetes resources:

- **Deployment**: Manages the MeshMonitor pod(s)
- **Service**: Exposes the application within the cluster
- **PersistentVolumeClaim**: Stores the SQLite database
- **Ingress** (optional): Exposes the application externally

```
┌─────────────────────┐
│     Ingress         │ (optional)
│  meshmonitor.local  │
└──────────┬──────────┘
           │
┌──────────▼──────────┐
│      Service        │
│   ClusterIP:80      │
└──────────┬──────────┘
           │
┌──────────▼──────────┐
│     Deployment      │
│   meshmonitor       │
└──────────┬──────────┘
           │
┌──────────▼──────────┐
│       Pod           │
│  Container:3001     │
│  Volume: /data      │
└──────────┬──────────┘
           │
┌──────────▼──────────┐
│        PVC          │
│   meshmonitor-data  │
└─────────────────────┘
```

## Values Reference

See the [values.yaml](meshmonitor/values.yaml) file for all available configuration options.

## Support

For issues and questions:
- [GitHub Issues](https://github.com/Yeraze/meshmonitor/issues)
- [Project Documentation](https://github.com/Yeraze/meshmonitor)

## License

This chart is part of the MeshMonitor project and is licensed under the BSD-3-Clause License.
