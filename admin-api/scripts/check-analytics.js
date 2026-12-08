// Runs every /admin/analytics query once against BigQuery and prints a short summary.
// No Supabase or admin login involved. Credentials: your own Google login (ADC) in Cloud Shell:
//   bash admin-api/deploy.sh check                  # staging, last 30 days
//   bash admin-api/deploy.sh check prod 7
import {
  getOverview,
  getHeatmap,
  getFeatures,
  getUnusedFeatures,
  getUserActivity,
  getActiveUsers,
} from '../src/analytics.js';

const env = process.argv[2] || 'staging';
const days = Number(process.argv[3] || 30);

const overview = await getOverview(env, days);
const { daily, ...summary } = overview;
console.log('overview:', summary);
console.log('  last 3 days:', daily.slice(-3));

const heatmap = await getHeatmap(env, days);
const total = heatmap.sessions.flat().reduce((a, b) => a + b, 0);
console.log('heatmap: sessions in grid =', total);

const features = await getFeatures(env, days);
console.log('features (top 5):', features.features.slice(0, 5));

const unused = await getUnusedFeatures(env, days, 0);
console.log(`unused features: ${unused.features.length}`, unused.features.slice(0, 5).map((f) => f.feature));

// A random UUID: expect 0 uses, proves the per-user query runs.
const user = await getUserActivity(env, days, crypto.randomUUID());
console.log('user activity (random id): total_uses =', user.total_uses);

const active = await getActiveUsers(env, days, 5);
console.log('active users (top 5 ids, no profiles):', active.users.map((u) => [u.user_id, u.uses]));

console.log('OK');
