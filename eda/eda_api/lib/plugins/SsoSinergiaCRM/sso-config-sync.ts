import fs from 'fs';
import path from 'path';

const OVERWRITE_PATH = path.join(__dirname, '../../../config/config.overwrite.js');

export type SsoConfigSyncStatus = 'skipped' | 'incomplete' | 'written' | 'error';

interface ConfigRow {
  key: string;
  value: string;
}

/**
 * Locates the whole `sso_config: { ... }` block in the file text, with brace matching, because
 * the block may contain nested arrays (e.g. ALLOWED_ORIGINS). Returns the start of the block's
 * line, the position just after the block (trailing comma consumed) and the block body.
 */
function findSsoConfigSpan(content: string): { lineStart: number; afterEnd: number; body: string } | null {
  const lineMatch = content.match(/\n[ \t]*sso_config\s*:\s*\{/);
  if (!lineMatch) {
    return null;
  }
  const lineStart = lineMatch.index + 1;
  const braceStart = lineMatch.index + lineMatch[0].length - 1;
  let depth = 0;
  for (let i = braceStart; i < content.length; i++) {
    if (content[i] === '{') {
      depth++;
    } else if (content[i] === '}') {
      depth--;
      if (depth === 0) {
        let afterEnd = i + 1;
        if (content[afterEnd] === ',') {
          afterEnd++;
        }
        // When the block is the last key, the following line is the module.exports close: the
        // newline before it is consumed too, so the file does not gain a blank line.
        let j = afterEnd;
        while (content[j] === ' ' || content[j] === '\t' || content[j] === '\n' || content[j] === '\r') {
          j++;
        }
        if (content.startsWith('};', j)) {
          afterEnd = j;
        }
        return { lineStart, afterEnd, body: content.slice(braceStart + 1, i) };
      }
    }
  }
  return null;
}

function quotedValue(body: string, key: string): string {
  const match = new RegExp(`${key}\\s*:\\s*(['"])([^'"]*)\\1`).exec(body);
  return match ? match[2] : '';
}

/**
 * Copies the SSO settings published by the SinergiaCRM rebuild (sda_def_config) into
 * config.overwrite.js. Follows the CRM: writes the secret when it differs and removes the
 * whole sso_config block when SSO is disabled in the CRM. An SDA_SSO_SECRET environment
 * variable always wins and blocks any file change.
 */
export function syncSsoConfigFromCrm(rows: ConfigRow[]): { status: SsoConfigSyncStatus; detail?: string } {
  if (process.env.SDA_SSO_SECRET) {
    return { status: 'skipped', detail: 'env_var_set' };
  }

  let content = '';
  try {
    content = fs.readFileSync(OVERWRITE_PATH, 'utf8');
  } catch (err) {
    return { status: 'error', detail: `cannot read config.overwrite.js: ${(err as Error).message}` };
  }
  const span = findSsoConfigSpan(content);
  const hasBlock = span !== null;
  const oldSecret = span ? quotedValue(span.body, 'SECRET') : '';
  const oldUrl = span ? quotedValue(span.body, 'CRM_URL') : '';

  const ssoEnabled = rows.find((r) => r.key === 'sda_sso_enabled');
  const secret = rows.find((r) => r.key === 'sda_sso_secret')?.value ?? '';
  const crmUrl = rows.find((r) => r.key === 'sso_crm_url')?.value ?? '';

  // SSO disabled in the CRM: the local sso_config must not survive
  if (ssoEnabled && ssoEnabled.value !== '1') {
    if (!hasBlock) {
      return { status: 'skipped', detail: 'disabled_in_crm' };
    }
    try {
      const tmpPath = `${OVERWRITE_PATH}.tmp`;
      fs.writeFileSync(tmpPath, content.slice(0, span.lineStart) + content.slice(span.afterEnd), 'utf8');
      fs.renameSync(tmpPath, OVERWRITE_PATH);
      return { status: 'written', detail: 'removed_sso_disabled_restart_required' };
    } catch (err) {
      return { status: 'error', detail: (err as Error).message };
    }
  }

  if (!secret || !crmUrl) {
    return { status: 'incomplete', detail: 'missing_in_crm' };
  }
  if (hasBlock && oldSecret === secret && oldUrl === crmUrl) {
    return { status: 'skipped', detail: 'secret_up_to_date' };
  }
  if (/['"\\\r\n]/.test(secret + crmUrl)) {
    return { status: 'error', detail: 'SSO values contain unsupported characters' };
  }

  // Keep a locally configured ALLOWED_ORIGINS when refreshing the block
  const allowed = span ? /ALLOWED_ORIGINS\s*:\s*\[[^\]]*\]/.exec(span.body)?.[0] : undefined;
  const block = `    sso_config: {\n        SECRET: '${secret}',\n        CRM_URL: '${crmUrl}',${allowed ? `\n        ${allowed},` : ''}\n    },`;

  try {
    let newContent: string;
    if (hasBlock) {
      const needsNewline = content[span.afterEnd] !== '\n';
      newContent = content.slice(0, span.lineStart) + block + (needsNewline ? '\n' : '') + content.slice(span.afterEnd);
    } else {
      const end = content.lastIndexOf('};');
      if (end === -1) {
        return { status: 'error', detail: 'config.overwrite.js has no module.exports block' };
      }
      newContent = content.slice(0, end) + block + '\n' + content.slice(end);
    }
    const tmpPath = `${OVERWRITE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, newContent, 'utf8');
    fs.renameSync(tmpPath, OVERWRITE_PATH);
    return { status: 'written', detail: 'copied_from_crm_restart_required' };
  } catch (err) {
    return { status: 'error', detail: (err as Error).message };
  }
}
