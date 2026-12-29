import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { removeSessionArtifacts } from './pairing-reset.mjs';
import { BAILEYS_AUTH_DIR } from './volume-auth.mjs';

// O fingerprint depende so do que muda a compatibilidade da sessao:
// engine, versao do @whiskeysockets/baileys e formato/pasta de auth.
// Codigo de aplicacao (worker/index.mjs, menu financeiro, baileys-client etc.) nao entra:
// deploy de feature nao pode apagar o pareamento nem pedir QR novo.
export const SESSION_ENGINE = 'baileys';

// Suba este numero somente se o formato gravado em baileys-auth mudar de forma incompativel.
export const AUTH_FORMAT_VERSION = 1;

// Marcador gravado pelo formato antigo (hash do codigo) no deploy 597d397.
// Aceito uma unica vez como compativel para a troca de formato nao pedir QR de novo.
export const LEGACY_CODE_FINGERPRINTS = [
  '2f7a729950b0cd226e64826cf39dfef2ca06e001351c4d96148c575fd81620c0',
  'd9d3cc492a39047725f3237c299c6915e02e3462c1ac05374b965a2bd24d4816'
];

export function baileysMajor(version) {
  const match = String(version ?? '').trim().match(/^[^0-9]*([0-9]+)/);
  if (!match) throw new Error('invalid_baileys_version');
  return match[1];
}

export function buildFingerprint(version, entries) {
  const hash = createHash('sha256');
  hash.update('version\0');
  hash.update(String(version));
  hash.update('\0');
  for (const [name, content] of entries) {
    hash.update(name);
    hash.update('\0');
    hash.update(content);
    hash.update('\0');
  }
  return hash.digest('hex');
}

export function compatibilityFingerprint({ engine = SESSION_ENGINE, baileysVersion, authDir = BAILEYS_AUTH_DIR, authFormat = AUTH_FORMAT_VERSION }) {
  if (!baileysVersion) throw new Error('missing_baileys_version');
  return buildFingerprint(engine, [
    ['baileysMajor', baileysMajor(baileysVersion)],
    ['authDir', String(authDir)],
    ['authFormat', String(authFormat)]
  ]);
}

export async function sessionFingerprint() {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  let baileysVersion = pkg.dependencies?.['@whiskeysockets/baileys'];
  try {
    const installed = JSON.parse(await readFile(new URL('../node_modules/@whiskeysockets/baileys/package.json', import.meta.url), 'utf8'));
    if (installed.version) baileysVersion = installed.version;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return compatibilityFingerprint({ baileysVersion });
}

// Fingerprint ausente nao apaga. Diferente apaga so o pareamento Baileys e grava o novo.
// Marcador legado do formato antigo e regravado no formato novo sem apagar a sessao.
export async function applySessionFingerprint(dataPath, fingerprint, io = {}) {
  if (!/^[a-f0-9]{64}$/i.test(fingerprint || '')) throw new Error('invalid_session_fingerprint');
  const read = io.readFile || readFile;
  const write = io.writeFile || writeFile;
  const remove = io.remove;
  const legacy = io.legacyFingerprints || LEGACY_CODE_FINGERPRINTS;
  const root = path.resolve(dataPath);
  const file = path.join(root, 'session-fingerprint');
  let previous = null;
  try { previous = String(await read(file, 'utf8')).trim(); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const migrated = previous !== null && previous !== fingerprint && legacy.includes(previous.toLowerCase());
  const changed = previous !== null && previous !== fingerprint && !migrated;
  if (changed) await removeSessionArtifacts(root, remove);
  if (previous !== fingerprint) await write(file, `${fingerprint}\n`, { mode: 0o600 });
  return changed;
}
