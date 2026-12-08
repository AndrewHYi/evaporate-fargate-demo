# EvaporateJS on two Fargate tasks

**[Open the live Fargate session](https://github.com/AndrewHYi/nr-fargate-lb-sign-research/blob/live-fargate/README.md)**, choose **Before · EvaporateJS** and click **Upload fixture**. Amazon S3 rejected the sixth part with HTTP 403 `SignatureDoesNotMatch` after the load balancer switched signers. [Commercial AWS videos and receipts](./recordings/README.md)

This Vue app runs stock `evaporate@2.1.4` against the same 36 MiB synthetic file in two configurations. It tests the credential mismatch described in [EvaporateJS issue 468](https://github.com/TTLabs/EvaporateJS/issues/468).

| Scenario | Browser configuration | Signer | Expected result |
| --- | --- | --- | --- |
| `control` | Task A | A for every request | S3 completes the upload. |
| `cross` (default) | Task A | A for parts 1–5, B for part 6 | The signer returns a signature. S3 is expected to reject part 6. |

Stock Evaporate constructs the S3 Authorization header from the access key ID received during setup. The demo deliberately routes signing requests to specific tasks so the load balancer switch is repeatable. On part 6 of the cross-task run, the header still identifies task A’s temporary credentials while the signature comes from task B’s secret. Both deployed tasks share the same IAM role and obtain separate sessions.

The page compares the task headers on the configuration and signing responses. It counts accepted PUTs and displays the HTTP status and XML error code on rejection. After a cross-task rejection it cancels Evaporate’s retry loop and aborts the multipart upload. The test runner independently matches each PUT signature with its signer response. [Local HTTP fixture videos](./recordings/local/README.md) · [Commercial AWS recordings and results](./recordings/README.md)

## Inspect an upload

Select a tile under **Fixture bytes** to inspect the start of that part. The 32 × 8 image uses one grayscale pixel per byte from the first 256 bytes. The hex row shows the first 16 bytes and their starting offset. The preview and uploader read the same browser File.

Click **Upload fixture** to start a fresh **Developer trace**. Elapsed times begin at the click. Follow the task that returned each signature, the S3 PUT status for each part, and the upload promise outcome. In the cross-task scenario, look for the part 6 signature from B, S3’s rejection and the subsequent multipart abort.

Filter the browser console for `[upload trace]` to see the same events with the demo, scenario and page-local run number. Inspect `window.proof.trace` for the current run. Each API response row with a `requestId` can be matched to the Fargate task’s `upload-api` event in CloudWatch Logs. Direct S3 PUT rows identify the signer, part, HTTP status and recognized S3 error code.

## Run the local tests

Use Node 22 or newer. The browser test starts both HTTP signers, runs the bundled stock library in Chromium and uses a local S3 fixture. It checks all six part bodies, completion, the mixed-task rejection and abort. It uses invented credentials and runs offline after installation.

```sh
npm ci
npm test
npx playwright install chromium
npm run test:browser
```

## Run in the proof stack

Build with `npm run build` and start with `npm start`. Each task needs `TASK_ID` (`A` or `B`), `S3_BUCKET`, `AWS_REGION` and `RUN_ID`. The default port is 3000 and `GET /healthz` is the load balancer health check. Both tasks use a private bucket, temporary task-role credentials and the deployment’s internal ALB. Open `/a/evaporate/` and click **Upload fixture** for the mixed-task run. Select **Stay on task A** for the control. [Deployment and teardown](https://github.com/AndrewHYi/nr-fargate-lb-sign-research)

Each config response grants a temporary proof session for a server-generated object key under `runs/<run>/<scenario>/<uuid>/fixture.bin`. The signer reconstructs the canonical request for that key, the regional S3 host, a fresh timestamp, the configured session token and an allowed multipart operation. It checks each part’s expected Content-MD5 and verifies completion against S3’s part list. The browser needs the temporary access key ID and session token for stock Evaporate. Secret access keys stay on the tasks. Request bodies, signatures and credentials are excluded from application logs and recordings.
