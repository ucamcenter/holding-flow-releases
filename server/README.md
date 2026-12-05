# Holding Flow server

An optional server for [Holding Flow](../README.md). It keeps your map and sends the Telegram reminders and the weekly summary — even when your computer is off — and lets you open the same map from several computers.

One file, no other packages. Your data stays on your server and goes nowhere else (only the messages to Telegram, if you turned them on).

## Requirements

- A computer that is always on: a VPS or any hosting that keeps a Node.js process running.
- Node.js 18 or newer.
- An HTTPS address for it (a reverse proxy with a certificate in front of the port).

## Start

```bash
# a secret key of 16+ characters; keep it, you will paste it into the app
export HF_KEY=$(openssl rand -hex 24)
node server.js
```

| Setting | Default | |
|---|---|---|
| `HF_KEY` | — | **Required.** The access key; every request must carry it. |
| `PORT` | `8787` | The port to listen on. |
| `HF_DATA` | `./data` next to `server.js` | Where the map, the notification settings and the daily copies are kept. |

To keep it running after a restart, run it as a service, for example with systemd:

```ini
# /etc/systemd/system/holding-flow.service
[Unit]
Description=Holding Flow server
After=network.target

[Service]
WorkingDirectory=/opt/holding-flow
ExecStart=/usr/bin/node server.js
Environment=HF_KEY=your-secret-key
Environment=PORT=8787
Restart=always
User=holdingflow

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now holding-flow
```

## Connect the app

Holding Flow → Settings → Data → **Your own server**: paste the address (`https://…`) and the same key, press **Check connection**, then turn on **Keep the map on my server**.

- Every change is uploaded a few seconds later; at start the app takes the newer copy. If the map changed both on this computer and on the server, the app asks which one to keep, and saves the other one to its map history first.
- With the server connected, the Telegram reminders and the weekly summary are sent by the server (Settings → Notifications → **Send automatically**), from 9 a.m. in your time zone.

## Data

`HF_DATA` holds:

- `structure.json` — the latest map;
- `notify.json` — the notification settings, including the bot token (readable only by the server's user);
- `notify-state.json` — which reminders were already sent;
- `backups/` — one copy of the map for every day, the last 60.

To move the server, copy this folder. To restore an older map, download it from `backups/` and load it in the app (Settings → Data → Load JSON — the file holds the map under `data`).

## API

Every request needs the header `Authorization: Bearer <HF_KEY>`.

| | |
|---|---|
| `GET /api/health` | `{ ok, version, savedAt, notify: { enabled, lastSent } }` |
| `GET /api/structure` | `{ data, savedAt }` — the latest map |
| `PUT /api/structure` | `{ data, notify }` — save the map (and the notification settings) |

## Updating

Replace `server.js` with the new one and restart the service. The data folder stays as it is.

---

## Коротко по-русски

Необязательный сервер для Holding Flow: хранит карту и сам отправляет напоминания и недельную сводку в Telegram, даже когда компьютер выключен; одну карту можно открывать с нескольких компьютеров.

1. Нужен VPS или хостинг с Node.js 18+ и адрес с HTTPS.
2. Запуск: `HF_KEY=ваш-секретный-ключ node server.js` (ключ от 16 символов; порт — `PORT`, папка данных — `HF_DATA`).
3. В программе: Настройки → Данные → «Свой сервер» — адрес и тот же ключ, «Проверить связь», затем «Хранить карту на моём сервере».

Сервер хранит копию карты за каждый день (последние 60) в папке `backups`.

<sub>Powered by **UCAM CENTER**</sub>
