# API architecture

The API implementations are maintained and deployed in their own repositories.
This directory no longer contains copies of either service.

| Service | Source of truth | Runtime |
|---|---|---|
| KitaWatch / Kuhi API | the separate Kuhi API repository | Hosted |
| Anivexa API | the separate Anivexa repository | Hosted |
| Playback proxy | `KitaWatch/proxy/` | Local; bundled with desktop releases |

## Development

From the KitaWatch repository:

```bash
npm install
npm run setup:proxy
npm run tauri dev
```

The setup command creates the isolated Python environment for the playback
proxy only. The desktop client uses the hosted Kuhi and Anivexa services for
catalogue, metadata, episode discovery, and provider resolution.

There is no longer an in-repository API checkout to clone, patch, or launch.
Do not add service source code back under `api/`; make service changes in the
corresponding API repository.

## Legacy compatibility

New releases do not build or bundle Kuhi or Anivexa sidecars. The runtime
retains detection of legacy `kitawatch-kuhi-api` and
`kitawatch-anivexa` executables for users upgrading from older releases.
That compatibility does not require either service's source code in this
repository.

The local playback proxy remains necessary for HLS playlist and segment
rewriting and referer-sensitive media delivery. It is built as
`kitawatch-proxy` by `npm run build:sidecars`.
