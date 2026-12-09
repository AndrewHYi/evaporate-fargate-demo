# EvaporateJS on two Fargate tasks

**[Open the live Fargate session](https://github.com/AndrewHYi/nr-fargate-lb-sign-research/blob/live-fargate/README.md)**, choose **Before · EvaporateJS** and click **Upload test image**. Amazon S3 rejected the sixth part with HTTP 403 `SignatureDoesNotMatch` after the load balancer switched signers. [Commercial AWS videos and receipts](./recordings/README.md)

The **After** links open uploaders that use a complete URL from each signing task. Choose **After · Sublimate** for the reference implementation or a registered alternative such as **After · Ferrumist** to upload the same test image.

The two servers are copies of the same app. Each has its own temporary ID and can give the browser permission to upload. In the logs the first server is task A and the second is task B.

This Vue app runs stock `evaporate@2.1.4` against a 36 MiB BMP test card in two configurations. The preview displays the browser File before any upload. Its six numbered color bands correspond to the six parts. It tests the credential mismatch described in [EvaporateJS issue 468](https://github.com/TTLabs/EvaporateJS/issues/468).

| Scenario | Browser configuration | Signer | Expected result |
| --- | --- | --- | --- |
| `control` | Task A | A for every request | S3 completes the upload. |
| `cross` (default) | Task A | A for parts 1–5, B for part 6 | The signer returns a signature. S3 is expected to reject part 6. |

Stock Evaporate constructs the S3 Authorization header from the access key ID received during setup. The demo deliberately routes signing requests to specific tasks so the load balancer switch is repeatable. On part 6 of the cross-task run, the header still identifies task A’s temporary credentials while the signature comes from task B’s secret. Both deployed tasks share the same IAM role and obtain separate sessions.

The page compares the task headers on the configuration and signing responses. It counts accepted PUTs and displays the HTTP status and XML error code on rejection. After a cross-task rejection it cancels Evaporate’s retry loop and aborts the multipart upload. The test runner independently matches each PUT signature with its signer response. [Local HTTP fixture videos](./recordings/local/README.md) · [Commercial AWS recordings and results](./recordings/README.md)

## Inspect an upload

The source file, `vapor-test-card.bmp`, is a 4096 × 3071 image. Select a tile under **File parts** to inspect the start of that part. The 32 × 8 image uses one grayscale pixel per byte from the first 256 bytes. The hex row shows the first 16 bytes and their starting offset. The preview, byte inspector and uploader read the same browser File. The first two bytes, `42 4d`, identify a BMP.

Click **Upload test image** to start a fresh **Request log**. Elapsed times begin at the click. Follow the task that returned each signature, the S3 PUT status for each part, and the upload promise outcome. In the cross-task scenario, look for the part 6 signature from B, S3’s rejection and the subsequent multipart abort.

After a successful control upload, select **Open uploaded image in S3** to view the stored image in a new tab. The private object keeps its run-scoped `fixture.bin` key. The session-bound endpoint verifies its completed size with S3 and issues a direct read link valid for up to 15 minutes. S3 serves the file inline as `image/bmp` with its original filename. The SHA-256 of this test card is `0efe12a4597c32a36b44e2492a93da121a4bf23c70ea9d8269341334d785636b`. Earlier recordings retain the fixture bytes captured in their respective revisions.

Filter the browser console for `[upload trace]` to see the same events with the demo, scenario and page-local run number. Inspect `window.proof.trace` for the current run. Each API response row with a `requestId` can be matched to the Fargate task’s `upload-api` event in CloudWatch Logs. Direct S3 PUT rows identify the signer, part, HTTP status and recognized S3 error code.

## Run the local tests

Use Node 22 or newer. The browser test starts both HTTP signers, runs the bundled stock library in Chromium and uses a local S3 fixture. It decodes the preview and the image opened through the signed link, checks all six part bodies and the completed SHA-256, and verifies cleanup after a mixed-task rejection. It uses invented credentials and runs offline after installation.

```sh
npm ci
npm test
npx playwright install chromium
npm run test:browser
```

## Run in the proof stack

Build with `npm run build` and start with `npm start`. Each task needs `TASK_ID` (`A` or `B`), `S3_BUCKET`, `AWS_REGION` and `RUN_ID`. The default port is 3000 and `GET /healthz` is the load balancer health check. Both tasks use a private bucket, temporary task-role credentials and the deployment’s internal ALB. Open `/a/evaporate/` and click **Upload test image** for the mixed-task run. Select **One server signs every part** for the control. [Deployment and teardown](https://github.com/AndrewHYi/nr-fargate-lb-sign-research)

Each config response grants a temporary proof session for a server-generated object key under `runs/<run>/<scenario>/<uuid>/fixture.bin`. The signer reconstructs the canonical request for that key, the regional S3 host, a fresh timestamp, the configured session token and an allowed multipart operation. It checks each part’s expected Content-MD5 and verifies completion against S3’s part list. The browser needs the temporary access key ID and session token for stock Evaporate. Secret access keys stay on the tasks. Request bodies, signatures and credentials are excluded from application logs and recordings.
