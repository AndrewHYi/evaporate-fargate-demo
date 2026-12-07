# Recorded on MinIO

The same reverse proxy routes signing for parts 1–5 to task A and part 6 to task B in both mixed-task demos. The control keeps A throughout. Each receipt contains the tested source revisions, HTTP results and storage checks.

| Scenario | Files | Observed result |
| --- | --- | --- |
| A signs all six parts | [Video](control.webm) · [Receipt](control.json) | Uploaded and downloaded 36 MiB with the expected SHA-256. |
| B signs part 6 | [Video](cross.webm) · [Receipt](cross.json) | B returned a signature. MinIO rejected the PUT with HTTP 403 `SignatureDoesNotMatch`. |

The storage service validates each signature. The local adapter mirrors the signed checksum query parameter into the header this MinIO release expects. [Watch the comparison](https://andrewyi.xyz/nr-fargate-lb-sign-research/#before) · [Reproduce this run](https://github.com/AndrewHYi/nr-fargate-lb-sign-research/tree/02ec8027b7419de733258ac9b755b13f7d176082/proof/compatible)

## Independent replay

A reviewer rebuilt both demos from [the recorded source revision](https://github.com/AndrewHYi/nr-fargate-lb-sign-research/tree/dcbfca6b3120005a94d4cabc152aff2a5a85b88e) and repeated the four cases against fresh local MinIO storage.

- Control · [Video](./local-ad3c225864b1b4eb/control.webm) · [Receipt](./local-ad3c225864b1b4eb/control.json)
- Cross-task rejection · [Video](./local-ad3c225864b1b4eb/cross.webm) · [Receipt](./local-ad3c225864b1b4eb/cross.json)
