# Messaging (RabbitMQ)

The asynchronous half of the sighting flow: two durable queues between the
backend (MassTransit) and python-ai (pika), with two different message formats.
This guide is about the broker side: topology, acks, failure modes and how to
inspect or change it. MassTransit basics (Send, consumers, raw JSON) are in
[backend.md → MassTransit](backend.md#masstransit-on-top-of-rabbitmq); the
worker's logic is in [face-recognition.md](face-recognition.md).

## 1. What it does and where it sits

- Decouples "a sighting was reported" (fast HTTP request) from "the face was
  analysed" (seconds of TensorFlow). The HTTP request returns before the analysis.
- Buffers work while python-ai is down, restarting, or busy (one message at a time).
- Carries the result notification back so the backend can push `ReportProcessed`
  over SignalR.
- Runs as the `rabbitmq` compose service: image `rabbitmq:3.13.7-management-alpine`,
  fixed `hostname: rabbitmq`, data on the `rabbitmq_data` volume, vhost `/`.

| Queue (env var) | Default name | Producer | Consumer | Format |
|---|---|---|---|---|
| `RABBITMQ_QUEUE_ANALYSIS` | `face-analysis-queue` | backend, MassTransit `Send` in `WantedPersonsService.reportLocation` | python-ai, pika (`start_rabbitmq_consumer`) | MassTransit envelope with `AnalyzeFaceCommand` |
| `RABBITMQ_QUEUE_FINISHED` | `analysis-finished-queue` | python-ai, pika `basic_publish` in `process_rabbitmq_message` | backend, `AnalysisFinishedConsumer` | Raw JSON `{reportId, success}` (`UseRawJsonSerializer`) |

| Talks to | Direction | How |
|---|---|---|
| backend | in/out | AMQP 0-9-1 on `rabbitmq:5672`, user `RABBITMQ_USER` (`RabbitMq__Host/Username/Password`) |
| python-ai | in/out | AMQP on `rabbitmq:5672` (`RABBIT_HOST/USER/PASS`), `heartbeat=600` |
| You (browser) | in | Management UI: dev `http://localhost:15673`, prod `127.0.0.1:15673` on the VPS via SSH tunnel |
| `scripts/healthcheck.sh` | in | `rabbitmqctl list_queues name messages consumers` inside the container |
| Docker | in | healthcheck `rabbitmq-diagnostics -q ping` |

```mermaid
flowchart LR
    be[backend<br/>MassTransit] -- "Send AnalyzeFaceCommand<br/>(envelope)" --> ex1{{exchange<br/>face-analysis-queue}}
    ex1 --> q1[[face-analysis-queue]]
    q1 -- "prefetch 1, manual ack" --> ai[python-ai<br/>pika]
    ai -- "default exchange,<br/>routing key = queue" --> q2[[analysis-finished-queue]]
    q2 -- "raw JSON" --> be
    be -. "consumer throws" .-> err[[analysis-finished-queue_error]]
```

## 2. File map

| Path | What it is |
|---|---|
| `docker-compose.yaml` → `rabbitmq` | Image, `RABBITMQ_DEFAULT_USER/PASS`, volume, healthcheck; queue names passed to `backend` (`RabbitMq__Queue`, `RabbitMq__ReceiveQueue`) and `python-ai` (`RABBIT_QUEUE`, `RABBIT_QUEUE_PUBLISH`). |
| `docker-compose.dev.yml` → `rabbitmq` | `127.0.0.1:${DEV_RABBITMQ_AMQP_PORT:-15674}:5672`, `127.0.0.1:${DEV_RABBITMQ_MGMT_PORT:-15673}:15672`. |
| `docker-compose.prod.yml` → `rabbitmq` | Only the UI: `127.0.0.1:${RABBITMQ_MGMT_TUNNEL_PORT:-15673}:15672`; AMQP not published. |
| `.env.example`, `.env.prod.example` | `RABBITMQ_USER`, `RABBITMQ_PASSWORD`, `RABBITMQ_QUEUE_ANALYSIS`, `RABBITMQ_QUEUE_FINISHED`, dev/tunnel ports. |
| `fbi-backend/Program.cs` | `AddMassTransit` → `AddConsumer<AnalysisFinishedConsumer>`, `UsingRabbitMq` → `cfg.Host(...)`, `cfg.ReceiveEndpoint(ReceiveQueue, e => { e.UseRawJsonSerializer(); ... })`. |
| `fbi-backend/services/WantedPersonsService.cs` | `reportLocation`: builds `queue:<name>` URI, `GetSendEndpoint`, `Send(new AnalyzeFaceCommand {...})`, only when the report has a photo. |
| `fbi-backend/Consumers/AnalysisFinishedConsumer.cs` | `Consume`: SignalR `ReportProcessed` to all clients (ignores `Success`). |
| `fbi-backend/Contracts/AnalyzeFaceMessage.cs` | `record AnalyzeFaceCommand { ReportId, ImageUrl }`. |
| `fbi-backend/Contracts/AnalysisFinishedEvent.cs` | `record AnalysisFinishedEvent { ReportId, Success }`. |
| `fbi-backend/appsettings.json` → `RabbitMq` | Non-Docker defaults (`guest`, and `queue:` prefixes, see section 6). |
| `face-recog-microservice/main.py` | `start_rabbitmq_consumer` (connect, declare, qos, consume, reconnect loop), `process_rabbitmq_message` (parse, work, publish, ack). |
| `scripts/healthcheck.sh` | `check_queue`: fails on missing queue or 0 consumers, warns on > 20 waiting messages. |

Where each concept lives:

| Concept | File | Symbol |
|---|---|---|
| Broker connection (backend) | `Program.cs` | `cfg.Host(rabbitMqConfig["Host"] ?? "localhost", "/", ...)` |
| Send command | `WantedPersonsService.cs` | `_sendEndpointProvider.GetSendEndpoint(uri)` → `endpoint.Send(...)` |
| `queue:` prefix handling | `WantedPersonsService.cs` | `queueName.StartsWith("queue:") ? ... : new Uri($"queue:{queueName}")` |
| Receive endpoint + raw JSON | `Program.cs` | `cfg.ReceiveEndpoint(...)`, `e.UseRawJsonSerializer()` |
| Broker connection (python) | `main.py` | `pika.BlockingConnection(pika.ConnectionParameters(...))` |
| Queue declaration (python) | `main.py` | `channel.queue_declare(queue=QUEUE_NAME, durable=True)`, `ch.queue_declare(queue=publish_queue, durable=True)` |
| Prefetch | `main.py` | `channel.basic_qos(prefetch_count=1)` |
| Acks | `main.py` | `ch.basic_ack(...)` (4 call sites, never `nack`) |
| Persistent publish | `main.py` | `pika.BasicProperties(delivery_mode=2, content_type='application/json')` |
| Reconnect | `main.py` | `while True: try ... except: time.sleep(5)` in `start_rabbitmq_consumer` |

## 3. Concepts to know

### AMQP in five terms (with Node analogies)

| Term | Meaning | Analogy |
|---|---|---|
| **Queue** | Durable FIFO buffer that consumers read from | A Redis list / BullMQ queue |
| **Exchange** | Router that receives published messages and copies them into bound queues | An event emitter that forwards to subscribers |
| **Binding** | Rule "exchange X → queue Y" (fanout, direct by routing key, topic) | `emitter.on(...)` registration |
| **Default exchange** (`""`) | Built-in direct exchange: routing key = queue name | Writing straight into a named queue |
| **Ack** | Consumer tells the broker "done, delete it". Unacked messages go back to the queue if the consumer's connection dies | Like committing an offset; without it the job is retried |

pika ≈ `amqplib` (low level: you declare, consume, ack yourself).
MassTransit ≈ a framework on top (it declares topology, wraps messages, handles
errors). Docs: [RabbitMQ tutorials](https://www.rabbitmq.com/tutorials),
[Consumer acknowledgements and publisher confirms](https://www.rabbitmq.com/docs/confirms),
[pika documentation](https://pika.readthedocs.io/en/stable/).

### Topology actually created

Both sides declare what they use, so the queues exist as soon as either side connects.

| Object | Declared by | Notes |
|---|---|---|
| Queue `face-analysis-queue` (durable) | python-ai (`queue_declare`) and MassTransit's send topology | Same name, both durable, no arguments: compatible |
| Exchange `face-analysis-queue` (fanout) → queue of the same name | MassTransit (for `queue:` send addresses) | The backend publishes to this exchange, not to the default exchange |
| Queue `analysis-finished-queue` (durable) | MassTransit receive endpoint and python-ai | python-ai publishes via the default exchange (`exchange=''`) |
| Exchange `analysis-finished-queue` → queue | MassTransit receive endpoint | Unused by python-ai, used if a .NET producer ever sends to it |
| Exchange `FbiApi.Contracts:AnalysisFinishedEvent` → exchange `analysis-finished-queue` | MassTransit (message-type exchange for the consumer) | Would deliver `Publish<AnalysisFinishedEvent>` from .NET |
| `analysis-finished-queue_error`, `analysis-finished-queue_skipped` | MassTransit, created on first use | Faulted / unconsumable messages (see below) |
| Auto-delete queue + exchange with a generated name containing `bus` | MassTransit, one per backend process | Bus endpoint for responses; disappears when the backend stops |

The MassTransit rows follow its documented default RabbitMQ topology; the
exact exchange names and types are **unverified** here (no running broker when
this was written). Check them in the console → Exchanges, or with
`rabbitmqctl list_exchanges name type` and `rabbitmqctl list_bindings`.

### The two message formats

**Backend → python** (MassTransit envelope, content type
`application/vnd.masstransit+json`; abbreviated):

```json
{
  "messageId": "…",
  "conversationId": "…",
  "sourceAddress": "rabbitmq://rabbitmq/…bus…",
  "destinationAddress": "rabbitmq://rabbitmq/face-analysis-queue",
  "messageType": ["urn:message:FbiApi.Contracts:AnalyzeFaceCommand"],
  "message": { "reportId": 42, "imageUrl": "http://localhost:8088/files/fbi-evidence/<guid>.jpg" },
  "sentTime": "…",
  "headers": {}
}
```

Python reads only `json.loads(body)["message"]` and accepts both `reportId`
and `ReportId` (same for `imageUrl`). A message without the `message` key raises
`KeyError` → `Worker Error` → acked and lost.

**Python → backend** (plain JSON, content type `application/json`, persistent):

```json
{"reportId": 42, "success": true}
```

There is no envelope and no `messageType` header, which is why the receive
endpoint has `UseRawJsonSerializer()`: MassTransit deserializes the body directly
into `AnalysisFinishedEvent`. Property matching is case-insensitive in practice
(`reportId` → `ReportId`); that relies on MassTransit's JSON options
(**unverified** in code, but it is what happens today).

### Durability and acks, end to end

| Step | Guarantee |
|---|---|
| Backend `Send` | Persistent message to a durable queue (MassTransit default). No outbox: the DB row is saved first, then the message is sent; if `Send` throws, the report stays without a command. |
| Broker | Durable queues + persistent messages survive a broker restart (on the `rabbitmq_data` volume). |
| python-ai receive | Manual ack (pika `basic_consume` default `auto_ack=False`), `prefetch_count=1`: one unacked message at a time. |
| python-ai finishes | Writes DB → declares + publishes result (persistent) → `basic_ack`. |
| python-ai fails | **Acks anyway**: invalid format, failed download, any exception. Nothing is requeued or dead-lettered. |
| python-ai process dies mid-job | Message unacked → back to Ready → redelivered after reconnect (results may be inserted twice if it died after the DB commit). |
| Backend consumer | MassTransit acks after `Consume` returns. No retry policy is configured, so an exception moves the message to `analysis-finished-queue_error`. |

### What happens when...

| Situation | Effect |
|---|---|
| python-ai is down | Commands accumulate in `face-analysis-queue` (Ready). Processed in order when it comes back. Reports stay `Pending` meanwhile. |
| Backend is down | Results accumulate in `analysis-finished-queue`; `ReportProcessed` fires when it comes back (DB status is already `1`, written by python). |
| RabbitMQ is down | python-ai retries the connection every 5 s. MassTransit reconnects by itself. `reportLocation` saves the report, then `Send` fails or waits (timing **unverified**); the `catch` returns HTTP 200 with `isSuccess: false` and no command is ever sent. |
| A message is malformed for python | `Worker Error` or `Invalid message format` → acked → gone. |
| A message is malformed for the backend | MassTransit moves it to `_error` (deserialization failure) or `_skipped` (no consumer for the type); exact queue **unverified**. |
| A sync is running in python-ai | Messages are still consumed (consumer thread starts before the sync; see [face-recognition.md](face-recognition.md#pitfalls)). |

### Users, vhost and the management plugin

- `RABBITMQ_DEFAULT_USER` / `RABBITMQ_DEFAULT_PASS` create the user (with
  administrator tag and full permissions on `/`) **only when `rabbitmq_data` is
  empty**. Later changes to `.env` do nothing to the broker. `guest` is not
  created when a default user is set.
- All three containers share that single user; there are no per-service users.
- The `-management` image includes the web UI (port 15672 inside the container)
  and its HTTP API (`/api/...` on the same port).
- `hostname: rabbitmq` is fixed because the node name (`rabbit@rabbitmq`) is tied
  to the data directory; a random hostname would "lose" the data on recreate.

Docs: [Management plugin](https://www.rabbitmq.com/docs/management),
[CLI tools](https://www.rabbitmq.com/docs/cli),
[Access control](https://www.rabbitmq.com/docs/access-control).

## 4. Run and debug it yourself

### Start and open the console

```bash
scripts/dev-up.sh rabbitmq            # alone, or as part of the whole stack
scripts/dev-logs.sh rabbitmq          # "accepting AMQP connection", "closing AMQP connection"
```

- Dev UI: http://localhost:15673, login `RABBITMQ_USER` / `RABBITMQ_PASSWORD`
  (`fbi` / `dev_rabbit_password` in `.env.example`).
- Prod UI: SSH tunnel, see [Admin consoles → RabbitMQ management](../prod/admin-consoles.md#rabbitmq-management).
- There is no "without Docker" variant for the broker in this project; run the
  *clients* natively instead. Both clients always use port 5672 (no port
  setting), so set `DEV_RABBITMQ_AMQP_PORT=5672` in `.env` first
  ([Local setup](../dev/local-setup.md#running-a-service-without-docker)), and stop
  the container of the client you run natively (otherwise two consumers compete).

### CLI inside the container

Define a shortcut (dev):

```bash
alias dc='docker compose -f docker-compose.yaml -f docker-compose.dev.yml --env-file .env'
# prod (on the VPS): docker compose -f docker-compose.yaml -f docker-compose.prod.yml --env-file .env.prod --env-file .env.release
```

| Command | Shows / does |
|---|---|
| `dc exec rabbitmq rabbitmqctl list_queues name messages_ready messages_unacknowledged consumers` | Backlog and consumers per queue (what `healthcheck.sh` checks) |
| `dc exec rabbitmq rabbitmqctl list_consumers` | Which channel consumes which queue, prefetch |
| `dc exec rabbitmq rabbitmqctl list_connections user peer_host state` | Who is connected (backend, python-ai) |
| `dc exec rabbitmq rabbitmqctl list_exchanges name type` / `list_bindings` | Topology from section 3 |
| `dc exec rabbitmq rabbitmqctl purge_queue face-analysis-queue` | Deletes all Ready messages (irreversible) |
| `dc exec rabbitmq rabbitmqctl list_users` / `list_permissions` | Users and rights on `/` |
| `dc exec rabbitmq rabbitmq-diagnostics status` | Node health, memory, disk alarms |

`rabbitmqadmin` (CLI over the HTTP API) is usually shipped in the management
image, but that is **unverified** for this tag. The HTTP API works with plain
`curl` either way (examples in recipe 5.3).

### Debugging a message flow

1. Stop the consumer you want to inspect (`dc stop python-ai` or `dc stop backend`).
2. Trigger the producer (report a sighting, or publish by hand, recipe 5.3).
3. Console → Queues → the queue → **Get messages**, Ack mode
   "Nack message requeue true": you see headers and body without losing it.
4. Start the consumer again and watch it drain.

Breakpoints: `AnalysisFinishedConsumer.Consume` (backend, see
[backend.md → Attach a debugger](backend.md#attach-a-debugger)),
`process_rabbitmq_message` (python, see
[face-recognition.md → Attach a debugger](face-recognition.md#attach-a-debugger)).

### Check that it works

```bash
scripts/healthcheck.sh --dev
#   coada face-analysis-queue      1 consumator(i), 0 mesaje in asteptare
#   coada analysis-finished-queue  1 consumator(i), 0 mesaje in asteptare
```

Missing queue = that side never connected; 0 consumers = it isn't listening;
more than 20 waiting = slow processing. End-to-end:
[Testing face recognition](../dev/testing-face-recognition.md#where-to-look-at-each-step).

## 5. Recipes

### 5.1 Add a new queue and message

Example: python-ai announces `{"count": N}` on `face-index-updated` after a sync,
and the backend forwards it to admins.

1. **Env**: add `RABBITMQ_QUEUE_INDEX=face-index-updated` to `.env.example` and
   `.env.prod.example`; pass it in `docker-compose.yaml` to `backend`
   (`RabbitMq__IndexQueue: ${RABBITMQ_QUEUE_INDEX:?}`) and `python-ai`
   (`RABBIT_QUEUE_INDEX: ${RABBITMQ_QUEUE_INDEX:?}`); document it in
   [Environment → RabbitMQ](../dev/environment.md#rabbitmq).
2. **Python producer** (`main.py`): open a short-lived `pika.BlockingConnection`
   at the end of `run_sync_job` (the consumer's channel lives in another thread
   and pika isn't thread-safe), `queue_declare(durable=True)`, `basic_publish`
   with `exchange=''`, `routing_key=<queue>`, `delivery_mode=2`,
   `content_type='application/json'`, then close.
3. **Backend consumer**: contract + consumer + `ReceiveEndpoint` with
   `UseRawJsonSerializer()`, exactly as [backend.md → recipe 5.6](backend.md#56-new-masstransit-consumer).
4. Add `check_queue "$(env_get RABBITMQ_QUEUE_INDEX)" "backend"` to
   `scripts/healthcheck.sh` if the queue must always have a consumer.
5. `scripts/dev-up.sh backend python-ai`, verify the queue and its consumer in
   the console, publish a test message by hand (5.3).

For the other direction (a new **command** backend → python): MassTransit
`Send` to `queue:<name>` as in `reportLocation`; in python add a second
`channel.basic_consume(queue=..., on_message_callback=...)` in
`start_rabbitmq_consumer` before `start_consuming()` (callbacks run one after
another in the same thread) and read `json.loads(body)["message"]`.

### 5.2 Rename a queue safely

1. Pick a quiet moment; check both queues show 0 Ready / 0 Unacked.
2. Change the value in `.env` / `.env.prod` (`RABBITMQ_QUEUE_ANALYSIS` or
   `RABBITMQ_QUEUE_FINISHED`). Both services read the same variable, so they
   switch together.
3. Recreate **both** clients: `scripts/dev-up.sh backend python-ai`
   (prod: `scripts/prod-deploy.sh` on the VPS recreates containers whose env changed).
4. Verify with `healthcheck.sh` (it reads the new names from the env file).
5. The old queue and its MassTransit exchange still exist. If anything is left
   in the old queue, move it (console → "Move messages" requires the
   `rabbitmq_shovel_management` plugin, not enabled here; otherwise "Get
   messages" and republish by hand), then delete the old queue and exchange in
   the console.
6. Native runs: update `fbi-backend/appsettings.json` and any exported `RABBIT_QUEUE*`.

### 5.3 Inspect, publish, requeue and purge messages

Inspect without consuming (consumer stopped, or messages stuck): console →
Queues → queue → Get messages (requeue). With the HTTP API:

```bash
curl -s -u fbi:dev_rabbit_password -H 'content-type: application/json' \
  -X POST http://localhost:15673/api/queues/%2F/face-analysis-queue/get \
  -d '{"count":5,"ackmode":"ack_requeue_true","encoding":"auto"}'
```

Publish by hand (simulate python-ai's reply for an existing report id):

```bash
curl -s -u fbi:dev_rabbit_password -H 'content-type: application/json' \
  -X POST http://localhost:15673/api/exchanges/%2F/amq.default/publish \
  -d '{"properties":{"content_type":"application/json","delivery_mode":2},
       "routing_key":"analysis-finished-queue",
       "payload":"{\"reportId\":1,\"success\":true}","payload_encoding":"string"}'
```

To simulate the backend's command, publish to `face-analysis-queue` with payload
`{"message":{"reportId":1,"imageUrl":"http://localhost:8088/files/..."}}`
(python only needs the `message` key).

Requeue messages from `analysis-finished-queue_error`: Get messages (ack mode
"Ack message requeue false" removes them) and republish each body to the
original queue, or enable the shovel plugin and use "Move messages".

Purge: console → queue → **Purge Messages**, or
`dc exec rabbitmq rabbitmqctl purge_queue <queue>`. Purging
`face-analysis-queue` leaves those reports `Pending` forever.

### 5.4 Add a dead-letter queue for python-ai failures

Goal: failed jobs go to `face-analysis-queue.dead` instead of disappearing.
Use a **policy**, not queue arguments: both sides already declare
`face-analysis-queue` without arguments, and redeclaring with
`x-dead-letter-exchange` would fail with `PRECONDITION_FAILED`.

1. Create the dead queue and the policy (persisted in `rabbitmq_data`):
   ```bash
   # dead queue: console → Queues → "Add a new queue" (durable), or, if rabbitmqadmin exists in the image:
   dc exec rabbitmq rabbitmqadmin -u fbi -p dev_rabbit_password declare queue name=face-analysis-queue.dead durable=true
   dc exec rabbitmq rabbitmqctl set_policy face-dlx '^face-analysis-queue$' \
     '{"dead-letter-exchange":"","dead-letter-routing-key":"face-analysis-queue.dead"}' --apply-to queues
   ```
   (Or declare the dead queue from python with `queue_declare(durable=True)` so
   it exists on a fresh volume.)
2. In `process_rabbitmq_message`, replace the final `ch.basic_ack(...)` in the
   `except` block with `ch.basic_nack(delivery_tag=method.delivery_tag, requeue=False)`
   (the commented line is already there). Decide whether download failures should
   also be nacked or handled as "Failed" ([face-recognition.md recipe 5.5](face-recognition.md#55-mark-failed-reports-status--2-and-tell-the-backend)).
3. Policies are lost on `dev-reset` and on a new VPS: put the `set_policy` call in
   a script, or move to a definitions file (roadmap item 6).
4. Check: console → queue `face-analysis-queue` → Features shows the policy;
   publish `{"foo":1}` (5.3) and see it land in `.dead`.
Docs: [Dead letter exchanges](https://www.rabbitmq.com/docs/dlx),
[Policies](https://www.rabbitmq.com/docs/parameters).

Backend side: `_error` already acts as its dead-letter queue. To retry before
giving up, add `e.UseMessageRetry(r => r.Interval(3, TimeSpan.FromSeconds(5)));`
inside the `ReceiveEndpoint` lambda in `Program.cs`.

### 5.5 Change the credentials

1. On the running broker (the volume keeps the old user):
   ```bash
   dc exec rabbitmq rabbitmqctl change_password fbi '<new password>'
   # or a new user:
   dc exec rabbitmq rabbitmqctl add_user fbi2 '<password>'
   dc exec rabbitmq rabbitmqctl set_user_tags fbi2 administrator
   dc exec rabbitmq rabbitmqctl set_permissions -p / fbi2 '.*' '.*' '.*'
   ```
2. Update `RABBITMQ_USER` / `RABBITMQ_PASSWORD` in `.env` (prod: `.env.prod`
   on the VPS **and** on the PC, they must stay identical).
3. Recreate the clients: `scripts/dev-up.sh backend python-ai` (prod:
   `scripts/prod-deploy.sh`). Images contain no credentials, so no rebuild.
4. Delete the old user only after `healthcheck.sh` passes:
   `rabbitmqctl delete_user <old>`.
5. Dev shortcut: `scripts/dev-reset.sh` recreates everything from `.env`
   (deletes all dev data).

### 5.6 Simulate consumer failures

| Scenario | How | Expected |
|---|---|---|
| python-ai down | `dc stop python-ai`, report a sighting | `face-analysis-queue` Ready = 1, report `Pending`; `healthcheck.sh` fails (0 consumers). `dc start python-ai` → processed. |
| Backend down | `dc stop backend` after python-ai picked up the job | Result waits in `analysis-finished-queue`; on start the backend logs `[SignalR] Notifying clients about Report #N`. |
| Crash mid-job | Report with a slow URL (python retries 5× with 5 s timeout), then `dc kill python-ai` during `load_image_from_url` | Message returns to Ready (Unacked → 0), redelivered after restart. |
| Poison for python | Publish `{"foo":1}` to `face-analysis-queue` (5.3) | Log `Worker Error: 'message'`, message gone (acked). |
| Poison for backend | Publish `{"reportId":"abc"}` to `analysis-finished-queue` | Backend log shows a deserialization fault; message in `analysis-finished-queue_error` or `_skipped` (**unverified** which). |
| Broker down | `dc stop rabbitmq`, report a sighting | python-ai logs `RabbitMQ Connection Failed` every 5 s; the report is saved but its command is never sent. |

## 6. Pitfalls and couplings

### Couplings

| Coupling | Between | If it drifts |
|---|---|---|
| Queue names | `.env` → backend `RabbitMq__Queue`/`ReceiveQueue` and python `RABBIT_QUEUE`/`RABBIT_QUEUE_PUBLISH` | Messages pile up in a queue nobody consumes; `healthcheck.sh` shows 0 consumers |
| Envelope format | MassTransit `Send` ↔ `json.loads(body)["message"]` | Switching the backend to raw JSON (or python to another producer) breaks parsing |
| Raw JSON reply | pika publish ↔ `UseRawJsonSerializer` | Removing the raw serializer makes the backend reject python's messages |
| Field names | `AnalyzeFaceCommand` / `AnalysisFinishedEvent` properties ↔ python dict keys | Renaming `ReportId` in C# changes the JSON key; python accepts `reportId`/`ReportId` only |
| Queue arguments | both sides declare the same queues | Adding arguments on one side → `PRECONDITION_FAILED` (406), channel closed, consumer reconnect loop |
| Credentials | `.env` ↔ user stored in `rabbitmq_data` | Clients can't connect after changing `.env` alone |

### Pitfalls

- **python-ai acks every failure.** No retry, no dead-letter queue; the report
  stays `Pending` (known: TODO "Reports stuck in Pending"). Recipe 5.4.
- **No outbox in `reportLocation`.** `SaveChangesAsync` runs first, then
  SignalR, then `Send`. If the broker is unreachable, the row exists with
  `Status = 0` but no command is ever queued, and there's no job that re-sends
  pending reports. The HTTP response is still 200 (`isSuccess: false`).
- **Redelivery creates duplicate matches.** If python-ai dies after
  `conn.commit()` but before `basic_ack`, the message is redelivered and the
  `INSERT INTO "PersonMatchResults"` runs again: duplicate rows for the report.
- **`queue:` prefix asymmetry.** `reportLocation` adds `queue:` to
  `RabbitMq:Queue` only if missing, but `ReceiveEndpoint` takes
  `RabbitMq:ReceiveQueue` literally. `appsettings.json` has
  `queue:analysis-finished-queue`, so a native backend without the env override
  listens on a queue literally named `queue:analysis-finished-queue`.
- **Port 5672 is hard-wired** in both clients (no port setting); dev publishes
  AMQP on 15674.
- **The user is created once.** See 5.5 and
  [Troubleshooting](../dev/troubleshooting.md#rabbitmq-connection-failed-retrying-in-5s).
- **`ReportProcessed` ignores `Success`** and always says `COMPLETED`
  ([backend.md](backend.md#6-pitfalls-and-couplings)); python always sends
  `success: true` anyway, even when its DB write failed
  ([face-recognition.md](face-recognition.md#pitfalls)).
- **Heartbeats vs long jobs.** pika's `BlockingConnection` only services
  heartbeats between callbacks. With `heartbeat=600` a job can run up to ~10
  minutes before the broker drops the connection (today jobs take seconds).
  RabbitMQ's delivery-ack timeout (`consumer_timeout`, 30 minutes by default)
  is the other upper bound.
- **Single shared admin user** for both apps and the console: a leaked app
  password gives full broker control. Only reachable on the internal network /
  127.0.0.1, so the risk is limited.
- **Queue contents are not backed up** (`scripts/backup.sh` covers the DBs, the
  bucket, the realm and the face index). Messages in flight during a restore are lost.
- **Scaling python-ai to 2 replicas** would give competing consumers (each
  with prefetch 1), which is fine for analysis; but never run a sync on both,
  as they write the same index file.

### Already fixed (from git history)

| Problem | Fix |
|---|---|
| python-ai published to a hard-coded queue instead of `RABBIT_QUEUE_PUBLISH` | `9d93100` |
| Double `basic_ack` on the success path (second ack on the same tag closes the channel) | `9d93100` |
| One shared `env_file: .env` gave every container every secret | `e244451` (compose split): explicit `environment:` per service |

## 7. Troubleshooting

| Symptom | Likely causes | How to check | Fix |
|---|---|---|---|
| `healthcheck.sh`: queue "nu exista" | That client never connected (crash at startup, wrong credentials, wrong host) | Client logs (`RabbitMQ Connection Failed`, MassTransit connection errors) | Fix credentials/host; start the client |
| 0 consumers on `face-analysis-queue` | python-ai down, still loading TensorFlow, or reconnect loop | `scripts/dev-logs.sh python-ai` | Wait for `Consumer started`; fix the error |
| 0 consumers on `analysis-finished-queue` | Backend down, or native backend listening on `queue:analysis-finished-queue` | Console → Queues (look for a queue with the `queue:` prefix) | `RabbitMq__ReceiveQueue=analysis-finished-queue` |
| Messages pile up, consumer present | Slow processing (TensorFlow on a small VPS), or a sync running | `list_queues ... messages_unacknowledged`; python-ai logs | Wait; scale resources |
| Report `Pending`, queue empty, no python log | Command never sent: report without photo (by design) or broker error during `Send` | Backend log around the report; `SELECT "FileUrl" ...` | Re-send by hand (5.3) with the report id and URL |
| Report `Pending`, python log `Failed to download image` / `Worker Error` | Acked failure | python-ai logs | [face-recognition.md → Troubleshooting](face-recognition.md#7-troubleshooting) |
| Messages in `analysis-finished-queue_error` | Exception in `AnalysisFinishedConsumer` or bad JSON | Get messages on `_error`: MassTransit adds fault headers (exception message) | Fix the cause, republish (5.3) |
| `ACCESS_REFUSED - Login was refused` in broker log | Password changed in `.env` only | `rabbitmqctl list_users` | Recipe 5.5 |
| `PRECONDITION_FAILED - inequivalent arg` | Code redeclares a queue with different durability/arguments | Client log, broker log | Use the same declaration everywhere, or a policy (5.4) |
| Broker unhealthy / blocks publishers | Disk or memory alarm | `rabbitmq-diagnostics status` (alarms) | Free disk, check `rabbitmq_data` size |
| Data "gone" after recreating the container | Hostname changed (node name) | `docker inspect` hostname | Keep `hostname: rabbitmq` |
| Console unreachable in prod | No SSH tunnel / wrong port | `ss -ltn` on the VPS for 15673 | [Admin consoles](../prod/admin-consoles.md#rabbitmq-management) |

## 8. Improvement roadmap

Effort: S = hours, M = a day or two, L = several days.

| # | Item | Why | Effort | Where to start |
|---|---|---|---|---|
| 1 | Dead-letter queue for python-ai | Failed jobs vanish | S | Recipe 5.4; `process_rabbitmq_message` `except` |
| 2 | Report failures (`success: false`, `Status = 2`) | Stuck `Pending`, UI says "completed" | M | [face-recognition.md recipe 5.5](face-recognition.md#55-mark-failed-reports-status--2-and-tell-the-backend), `AnalysisFinishedConsumer` |
| 3 | Transactional outbox in the backend | Lost command when the broker is down | M | MassTransit EF Core outbox (`AddEntityFrameworkOutbox<AppDbContext>`, `UseBusOutbox()`), needs a migration; or a periodic job that re-sends `Pending` reports older than N minutes |
| 4 | Retry on the backend receive endpoint | Transient SignalR/DB hiccups go straight to `_error` | S | `e.UseMessageRetry(...)` in `Program.cs` |
| 5 | Idempotent result writes | Duplicates after redelivery | S | Delete existing matches for the report in the same transaction (face-recognition roadmap 10) |
| 6 | Definitions file (users, queues, policies) | Topology/policies are lost on a fresh volume; documented in code instead of clicks | M | `rabbitmq.conf` `load_definitions` + mounted JSON exported from the console (Overview → Export definitions) |
| 7 | One user per service, limited permissions | Shared admin user | S–M | `add_user` + `set_permissions` per app; non-admin users for apps; update compose env |
| 8 | Configurable port on both clients | Native runs need 5672 | S | Backend `cfg.Host(host, port, "/", ...)` overload; python `pika.ConnectionParameters(port=int(os.getenv("RABBIT_PORT", "5672")))` |
| 9 | Fix `appsettings.json` `ReceiveQueue` | Wrong queue for native runs | S | Drop the `queue:` prefix (backend roadmap 18) |
| 10 | Queue-depth alerting | Backlog noticed only by hand | S | `healthcheck.sh` already warns at > 20; run it from cron with `install-cron.sh --with-healthcheck` and alert on exit 1 |
| 11 | Document the message contract | Two formats, field names in two languages | S | A JSON schema or a table next to `Contracts/`; consider making python send a MassTransit envelope to drop `UseRawJsonSerializer` |

## 9. Exercises

1. **Map the topology.** With the dev stack running, list every exchange,
   queue and binding and draw the path of one `AnalyzeFaceCommand`.
   *Hints:* `rabbitmqctl list_bindings source_name destination_name routing_key`;
   compare with the table in section 3 and fix it if it's wrong.
2. **See the envelope.** Stop python-ai, report a sighting with a photo, read
   the message with "Get messages" (requeue), then start python-ai.
   *Hints:* which headers does MassTransit add? Which field does python use?
3. **Crash and redelivery.** Reproduce the "crash mid-job" row of recipe 5.6 and
   observe the `Redelivered` flag. Then make the result write idempotent.
   *Hints:* `messages_unacknowledged` while the job runs; `method.redelivered` in pika.
4. **Add the DLQ.** Implement recipe 5.4 and prove it with a poison message.
   *Hints:* the policy must match the exact queue name (anchor the regex);
   check the queue's "Policy" field in the console.
5. **Survive a broker outage.** Stop RabbitMQ, report a sighting, start it
   again, and find a way to get that report analysed without touching the DB.
   *Hints:* the HTTP API publish in 5.3, with the id and `FileUrl` from
   `"LocationWantedPersons"`; then think about how an outbox would avoid this.
