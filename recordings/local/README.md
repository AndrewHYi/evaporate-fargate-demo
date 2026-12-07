# Stock Evaporate with a local HTTP fixture

| Local Chromium recording | Observed result |
| --- | --- |
| [Load balancer switches tasks](./cross.webm) | The fixture accepts parts 1–5 from task A. Part 6 identifies task A’s credentials and carries task B’s signature. The fixture returns HTTP 403 with `SignatureDoesNotMatch`. The app cancels to stop Evaporate's retries, and the upload promise rejects. |
| [Single-task control](./control.webm) | Task A supplies the credentials and signs all six parts. The fixture accepts every PUT and completes the upload. |

The browser runs stock `evaporate@2.1.4` and uploads the generated 36 MiB file. Two local signers use invented credentials. Playwright intercepts the S3 requests, compares each signature with its issuing task and checks the part bytes. The fixture explicitly returns the rejection for a B-signed PUT. AWS S3 does not participate.

From the demo root, use Node 22 or newer.

```sh
npm ci
npx playwright install chromium
npm run record:local
```

The recording command runs the browser assertions and replaces each WebM after its scenario passes.
