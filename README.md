# EvaporateJS on two Fargate tasks

This Vue app runs stock `evaporate@2.1.4` against the same 36 MiB synthetic file in two configurations. It tests the credential mismatch described in [EvaporateJS issue 468](https://github.com/TTLabs/EvaporateJS/issues/468).

| Scenario | Browser configuration | Signer | Expected result |
| --- | --- | --- | --- |
| `control` | Task A | A for every request | S3 completes the upload. |
| `cross` | Task A | B for part 1, A for other requests | The signer returns a signature. S3 rejects part 1. |

Stock Evaporate constructs the S3 Authorization header from the access key ID received during setup. Its custom authorization callback sends the canonical request to the chosen task. In the cross-task case, the header identifies task A’s temporary credentials while the part signature comes from task B’s secret. Both tasks share the same IAM role and obtain separate sessions.

The page shows the task that signed each part and displays the error code returned by S3. After observing the first rejected cross-task PUT, it calls Evaporate’s public cancellation method to stop its retry loop and abort the multipart upload. The test runner independently matches the signer response to the signature on the S3 PUT. [Commercial AWS recordings and results](./recordings/README.md)

## Run the local tests

Use Node 22 or newer. The browser test starts both HTTP signers, runs the bundled stock library in Chromium and uses a local S3 fixture. It checks all six part bodies, completion, the mixed-task rejection and abort. It uses invented credentials and runs offline after installation.

```sh
npm ci
npm test
npx playwright install chromium
npm run test:browser
```

## Run in the proof stack

Build with `npm run build` and start with `npm start`. Each task needs `TASK_ID` (`A` or `B`), `S3_BUCKET`, `AWS_REGION` and `RUN_ID`. The default port is 3000 and `GET /healthz` is the load balancer health check. Both tasks use a private bucket, temporary task-role credentials and the deployment’s internal ALB. Open `/a/evaporate/?scenario=control` or `/a/evaporate/?scenario=cross` and click **Upload fixture**. [Deployment and teardown](https://github.com/AndrewHYi/nr-fargate-lb-sign-research)

Each config response grants a temporary proof session for a server-generated object key under `runs/<run>/<scenario>/<uuid>/fixture.bin`. The signer reconstructs the canonical request for that key, the regional S3 host, a fresh timestamp, the configured session token and an allowed multipart operation. It checks each part’s expected Content-MD5 and verifies completion against S3’s part list. The browser needs the temporary access key ID and session token for stock Evaporate. Secret access keys stay on the tasks. Request bodies, signatures and credentials are excluded from application logs and recordings.
