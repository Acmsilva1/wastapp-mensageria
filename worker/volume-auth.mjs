import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

export const SESSION_CLIENT_ID = 'mensageria';
export const BAILEYS_AUTH_DIR = 'baileys-auth';

export class VolumeAuth {
  constructor(options = {}) {
    this.clientId = options.clientId || SESSION_CLIENT_ID;
    this.dataPath = path.resolve(options.dataPath || '.runtime/whatsapp');
    this.authDir = path.join(this.dataPath, BAILEYS_AUTH_DIR);
  }

  async prepare() {
    await mkdir(this.authDir, { recursive: true, mode: 0o700 });
    return this.authDir;
  }

  // Queda transitoria nao remove o volume.
  async disconnect() {}

  // Fechar o socket nao apaga o perfil.
  async destroy() {}

  async logout() {
    if (!this.authDir) return;
    const root = path.resolve(this.dataPath);
    const target = path.resolve(this.authDir);
    const relative = path.relative(root, target);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('invalid_session_path');
    await rm(target, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
  }
}

