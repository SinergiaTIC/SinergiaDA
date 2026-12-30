import fs from 'fs';
import path from 'path';

const OVERWRITE_PATH = path.join(__dirname, '../../../config/config.overwrite.js');

export type SsoConfigSyncStatus = 'skipped' | 'incomplete' | 'written' | 'error';

interface ConfigRow {
  key: string;
  value: string;
}

/**
 * Copies the SSO settings published by the SinergiaCRM rebuild (sda_def_config) into
 * config.overwrite.js when the local SSO secret is missing. Never replaces an existing secret.
 */
export function syncSsoConfigFromCrm(rows: ConfigRow[]): { status: SsoConfigSyncStatus; detail?: string } {
  if (process.env.SDA_SSO_SECRET) {
    return { status: 'skipped' };
  }

  const ssoEnabled = rows.find((r) => r.key === 'sda_sso_enabled');
  if (ssoEnabled && ssoEnabled.value !== '1') {
    return { status: 'skipped' };
  }

  const secret = rows.find((r) => r.key === 'sda_sso_secret')?.value ?? '';
  const crmUrl = rows.find((r) => r.key === 'sso_crm_url')?.value ?? '';
  if (!secret || !crmUrl) {
    return { status: 'incomplete', detail: 'sda_sso_secret or sso_crm_url missing in sda_def_config' };
  }

  const current = fs.existsSync(OVERWRITE_PATH) ? require(OVERWRITE_PATH) : {};
  if (current?.sso_config?.SECRET === secret && current?.sso_config?.CRM_URL === crmUrl) {
    return { status: 'skipped' };
  }
  if (/['"\\\r\n]/.test(secret + crmUrl)) {
    return { status: 'error', detail: 'SSO values contain unsupported characters' };
  }

  const block = `    sso_config: {\n        SECRET: '${secret}',\n        CRM_URL: '${crmUrl}',\n    },`;

  try {
    let content = fs.readFileSync(OVERWRITE_PATH, 'utf8');
    const existing = /^\s*sso_config:\s*\{[^}]*\},?/m;
    if (existing.test(content)) {
      content = content.replace(existing, block);
    } else {
      const end = content.lastIndexOf('};');
      if (end === -1) {
        return { status: 'error', detail: 'config.overwrite.js has no module.exports block' };
      }
      content = content.slice(0, end) + block + '\n' + content.slice(end);
    }

    const tmpPath = `${OVERWRITE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, OVERWRITE_PATH);
    return { status: 'written' };
  } catch (err) {
    return { status: 'error', detail: (err as Error).message };
  }
}
