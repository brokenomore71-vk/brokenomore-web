import { BigQuery } from '@google-cloud/bigquery';

// Read-only BigQuery access for the analytics endpoints (ANALYTICS_LOG_PIPELINE.md, Step 8).
// On Cloud Run the service runs AS `admin-api-analytics` (BigQuery Data Viewer on the analytics
// datasets + Job User on the project), so no key exists: the client uses the runtime identity
// (Application Default Credentials). The org policy blocks SA keys (2026-12-08).
// In Cloud Shell, ADC is your own login, which is how `npm run check:analytics` runs there.
// GCP_SA_KEY (raw or base64 JSON) is still honoured if a key is ever allowed, e.g. for local dev.
// If no credentials are found, the rest of admin-api still works and /admin/analytics/* answers 503.

const PROJECT_ID = process.env.GCP_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || undefined;
const LOCATION = process.env.BIGQUERY_LOCATION || 'asia-south1';
// Hard cap per query: a query that would scan more than this fails instead of billing.
const MAX_BYTES_BILLED = process.env.BIGQUERY_MAX_BYTES_BILLED || '1000000000'; // 1 GB

/** env query value → dataset. Only these two names are ever put into SQL text. */
export const DATASETS = {
  prod: process.env.ANALYTICS_DATASET_PROD || 'analytics',
  staging: process.env.ANALYTICS_DATASET_STAGING || 'analytics_staging',
};

export class AnalyticsUnavailable extends Error {}

function readKey() {
  const raw = (process.env.GCP_SA_KEY || '').trim();
  if (!raw) return null;
  const json = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
  return JSON.parse(json);
}

let client = null;
try {
  const key = readKey();
  if (key) {
    client = new BigQuery({
      projectId: key.project_id,
      credentials: { client_email: key.client_email, private_key: key.private_key },
      location: LOCATION,
    });
  } else {
    client = new BigQuery({ projectId: PROJECT_ID, location: LOCATION }); // ADC
  }
} catch {
  console.warn('analytics disabled: GCP_SA_KEY is not valid JSON (raw or base64)');
}

/** Runs a parameterised standard-SQL query and returns its rows. */
export async function runQuery(query, params) {
  if (!client) throw new AnalyticsUnavailable('Analytics is not configured on this server');
  try {
    const [rows] = await client.query({
      query,
      params,
      location: LOCATION,
      useLegacySql: false,
      maximumBytesBilled: MAX_BYTES_BILLED,
      jobTimeoutMs: 30000,
    });
    return rows;
  } catch (err) {
    // The prod dataset does not exist until Step 11 → a clear 503 instead of a 500.
    if (/default credentials|Unable to detect a Project Id/i.test(err?.message || '')) {
      throw new AnalyticsUnavailable('Analytics is not configured on this server (no GCP credentials)');
    }
    if (err?.code === 404 || /Not found: (Dataset|Table)/.test(err?.message || '')) {
      throw new AnalyticsUnavailable('Analytics data for this environment is not set up yet');
    }
    throw err;
  }
}
