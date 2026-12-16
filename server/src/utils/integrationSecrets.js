import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { AppError } from './AppError.js';

function encryptionKey() {
  const configured = process.env.CHATWOOT_CREDENTIAL_ENCRYPTION_KEY || '';
  if (!/^[a-f0-9]{64}$/i.test(configured)) {
    throw new AppError('Chatwoot credential encryption key is not configured', 503);
  }
  return Buffer.from(configured, 'hex');
}

export function encryptIntegrationSecret(value) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError('Integration secret is required', 400);
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [
    'v1',
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    ciphertext.toString('base64url'),
  ].join('.');
}

export function decryptIntegrationSecret(value) {
  if (typeof value !== 'string') throw new AppError('Integration secret is unavailable', 503);
  const [version, encodedIv, encodedTag, encodedCiphertext] = value.split('.');
  if (version !== 'v1' || !encodedIv || !encodedTag || !encodedCiphertext) {
    throw new AppError('Stored integration secret is invalid', 503);
  }
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      encryptionKey(),
      Buffer.from(encodedIv, 'base64url')
    );
    decipher.setAuthTag(Buffer.from(encodedTag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(encodedCiphertext, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new AppError('Stored integration secret cannot be decrypted', 503);
  }
}
