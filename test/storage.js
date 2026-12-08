import { createHash } from 'node:crypto';

export function storage() {
  const sessions = new Map();
  const uploads = new Map();
  const objects = new Map();
  return { uploads, objects, async send(command) {
    const input = command.input;
    switch (command.constructor.name) {
      case 'PutObjectCommand': {
        const ETag = createHash('md5').update(input.Body).digest('hex');
        sessions.set(input.Key, { ETag, body: input.Body }); return { ETag };
      }
      case 'GetObjectCommand': {
        const session = sessions.get(input.Key);
        if (!session) throw Object.assign(Error(), { $metadata: { httpStatusCode: 404 } });
        return { ETag: session.ETag, Body: { transformToString: async () => session.body } };
      }
      case 'HeadObjectCommand': {
        const object = objects.get(input.Key);
        if (!object) throw Object.assign(Error(), { $metadata: { httpStatusCode: 404 } });
        return { ContentLength: object.length };
      }
      case 'ListPartsCommand': {
        const upload = uploads.get(input.Key);
        if (!upload || upload.id !== input.UploadId) throw Object.assign(Error(), { name: 'NoSuchUpload' });
        return { Parts: upload.parts };
      }
      default: throw Error('Unexpected fixture operation');
    }
  } };
}
