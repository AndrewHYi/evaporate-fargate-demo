import { S3Client } from '@aws-sdk/client-s3';
import { settings, proofServer } from './http.js';
import { sessions } from './sessions.js';
import { signerRoutes } from './signer.js';

const config = settings('evaporate', 3000);
const s3 = new S3Client({ region: config.region });
const route = signerRoutes({ s3, config, sessions: sessions(s3, config), credentials: s3.config.credentials });
proofServer({ ...config, scenarios: ['control', 'cross'], route }).listen(config.port, '0.0.0.0');
